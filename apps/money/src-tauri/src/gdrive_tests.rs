//! gdrive.rs against a small stand-in for Google Drive on this computer.

use super::*;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex as StdMutex};

#[derive(Clone, Default)]
struct Item {
    about: Value,
    content: Vec<u8>,
    gone: bool,
}

#[derive(Default)]
struct Cloud {
    items: Vec<Item>,
    /// Ids in the order they changed; a page token is a place in it.
    log: Vec<String>,
    given: usize,
    clock: usize,
    /// Answers given instead of the real ones, to requests that start like this.
    faults: VecDeque<(&'static str, u16, &'static str)>,
    requests: Vec<String>,
    old_token_expired: bool,
    /// A resumable upload: where it goes, what has come so far, and how much of the next part is kept.
    session: Option<(Option<String>, Value, Vec<u8>)>,
    keep_only: Option<usize>,
}

impl Cloud {
    fn at(&mut self, id: &str) -> Option<&mut Item> {
        self.items.iter_mut().find(|i| !i.gone && i.about["id"] == id)
    }

    fn save(&mut self, id: Option<&str>, about: &Value, content: Vec<u8>) -> (u16, Value) {
        self.clock += 1;
        let id = match id {
            Some(id) => {
                let Some(item) = self.at(id) else { return (404, not_found()) };
                item.content = content;
                id.to_string()
            }
            None => {
                let id = about["id"].as_str().map_or_else(|| format!("made{}", self.clock), str::to_string);
                if self.at(&id).is_some() {
                    return (409, json!({ "error": { "errors": [{ "reason": "fileIdInUse" }], "message": "exists" } }));
                }
                let mut about = about.clone();
                about["id"] = json!(id);
                about["createdTime"] = json!(format!("2026-01-01T00:00:00.{:03}Z", self.clock));
                about["trashed"] = json!(false);
                self.items.push(Item { about, content, gone: false });
                id
            }
        };
        self.log.push(id.clone());
        (200, self.at(&id).unwrap().about.clone())
    }

    fn titles(&self) -> Vec<&str> {
        self.items.iter().filter(|i| !i.gone).filter_map(|i| i.about["name"].as_str()).collect()
    }

    fn count(&self, start: &str) -> usize {
        self.requests.iter().filter(|r| r.starts_with(start)).count()
    }

    fn answer(&mut self, method: &str, url: &reqwest::Url, head: &HashMap<String, String>, body: &[u8], host: &str) -> (u16, Vec<(&'static str, String)>, Vec<u8>) {
        let path = url.path();
        let line = format!("{method} {path}");
        self.requests.push(line.clone());
        let plain = |(status, v): (u16, Value)| (status, vec![], v.to_string().into_bytes());
        if self.old_token_expired && head.get("authorization").is_some_and(|a| a == "Bearer old") {
            return plain((401, json!({})));
        }
        if self.faults.front().is_some_and(|(start, ..)| line.starts_with(start)) {
            let (_, status, reason) = self.faults.pop_front().unwrap();
            return plain((status, json!({ "error": { "errors": [{ "reason": reason }], "message": "fault" } })));
        }
        let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
        let id = path.rsplit_once("/files/").map(|(_, id)| id.to_string());
        match (method, path) {
            ("GET", "/drive/v3/changes/startPageToken") => plain((200, json!({ "startPageToken": self.log.len().to_string() }))),
            ("GET", "/drive/v3/changes") => {
                let Some(from) = query["pageToken"].parse::<usize>().ok().filter(|n| *n <= self.log.len()) else { return plain((400, json!({}))) };
                let changes: Vec<Value> = self.log[from..].to_vec().iter().map(|id| match self.at(id) {
                    Some(i) => json!({ "fileId": id, "removed": false, "file": i.about }),
                    None => json!({ "fileId": id, "removed": true }),
                }).collect();
                plain((200, json!({ "changes": changes, "newStartPageToken": self.log.len().to_string() })))
            }
            ("GET", "/drive/v3/files") => {
                // Two to a page, so that reading page by page is tried too.
                let from: usize = query.get("pageToken").map_or(0, |t| t.parse().unwrap());
                let all: Vec<Value> = self.items.iter().filter(|i| !i.gone && i.about["trashed"] == false).map(|i| i.about.clone()).collect();
                let mut page = json!({ "files": all.iter().skip(from).take(2).collect::<Vec<_>>() });
                if from + 2 < all.len() {
                    page["nextPageToken"] = json!((from + 2).to_string());
                }
                plain((200, page))
            }
            ("GET", "/drive/v3/files/generateIds") => {
                self.given += 50;
                plain((200, json!({ "ids": (self.given - 50..self.given).map(|n| format!("id{n}")).collect::<Vec<_>>() })))
            }
            ("GET", _) => match self.at(&id.unwrap()) {
                Some(i) => (200, vec![], i.content.clone()),
                None => plain((404, not_found())),
            },
            ("DELETE", _) => {
                let id = id.unwrap();
                let Some(item) = self.at(&id) else { return plain((404, not_found())) };
                item.gone = true;
                self.log.push(id);
                (204, vec![], vec![])
            }
            ("PUT", _) => {
                let (id, about, mut have) = self.session.take().unwrap();
                let range = head["content-range"].clone();
                let total: usize = range.rsplit('/').next().unwrap().parse().unwrap();
                if !range.starts_with("bytes */") {
                    assert!(range.starts_with(&format!("bytes {}-", have.len())), "{range} after {}", have.len());
                    match self.keep_only.take() {
                        // The connection's end is lost on the way: a server error, part of it kept.
                        Some(n) => {
                            have.extend(&body[..n]);
                            self.session = Some((id, about, have));
                            return plain((503, json!({})));
                        }
                        None => have.extend(body),
                    }
                }
                if have.len() == total {
                    return plain(self.save(id.as_deref(), &about, have));
                }
                let range = if have.is_empty() { vec![] } else { vec![("Range", format!("bytes=0-{}", have.len() - 1))] };
                self.session = Some((id, about, have));
                (308, range, vec![])
            }
            ("POST", "/drive/v3/files") => {
                let about = serde_json::from_slice(body).unwrap();
                plain(self.save(None, &about, vec![]))
            }
            _ if query["uploadType"] == "resumable" => {
                self.session = Some((id, serde_json::from_slice(body).unwrap(), vec![]));
                (200, vec![("Location", format!("{host}/session"))], vec![])
            }
            _ => {
                let boundary = format!("--{}", head["content-type"].split("boundary=").nth(1).unwrap());
                let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
                let find = |from: usize, what: &str| from + body[from..].windows(what.len()).position(|w| w == what.as_bytes()).unwrap();
                let about_from = find(0, "\r\n\r\n") + 4;
                let about_to = find(about_from, &format!("\r\n{boundary}"));
                let from = find(about_to + 4, "\r\n\r\n") + 4;
                let to = body.len() - boundary.len() - 4;
                assert_eq!(text(&body[to..]), format!("\r\n{boundary}--"));
                plain(self.save(id.as_deref(), &serde_json::from_slice(&body[about_from..about_to]).unwrap(), body[from..to].to_vec()))
            }
        }
    }
}

fn not_found() -> Value {
    json!({ "error": { "errors": [{ "reason": "notFound" }], "message": "File not found" } })
}

/// Starts the stand-in; it ends with the test process.
fn cloud() -> (Arc<StdMutex<Cloud>>, String) {
    let cloud = Arc::new(StdMutex::new(Cloud::default()));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let host = format!("http://{}", listener.local_addr().unwrap());
    let (shared, address) = (cloud.clone(), host.clone());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut words = first.split(' ');
            let (Some(method), Some(target)) = (words.next(), words.next()) else { continue };
            let mut head = HashMap::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let Some((name, value)) = line.trim().split_once(": ") else { break };
                head.insert(name.to_lowercase(), value.to_string());
            }
            let mut body = vec![0; head.get("content-length").map_or(0, |l| l.parse().unwrap())];
            reader.read_exact(&mut body).unwrap();
            let url = reqwest::Url::parse(&format!("{address}{target}")).unwrap();
            let (status, headers, body) = shared.lock().unwrap().answer(method, &url, &head, &body, &address);
            let mut out = format!("HTTP/1.1 {status} x\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
            for (name, value) in headers {
                out += &format!("{name}: {value}\r\n");
            }
            let _ = stream.write_all(format!("{out}\r\n").as_bytes()).and_then(|_| stream.write_all(&body));
        }
    });
    (cloud, host)
}

/// One device: its own memory of the folder.
fn device(host: &str) -> Drive<'static> {
    Drive {
        http: client().unwrap(), host: host.into(), auth: Auth::Test,
        memory: Box::leak(Box::new(Mutex::new(None))), pause: Duration::from_millis(1),
    }
}

/// Lets the device look again at once.
async fn later(d: &Drive<'_>) {
    if let Some(k) = d.memory.lock().await.as_mut() {
        k.seen = None;
    }
}

async fn list(d: &Drive<'_>, dir: &str) -> Vec<String> {
    d.known().await.unwrap().as_ref().unwrap().index.list(dir)
}

async fn text(d: &Drive<'_>, rel: &str) -> Option<String> {
    d.read(rel).await.unwrap().map(|b| String::from_utf8(b).unwrap())
}

fn run(test: impl Future<Output = ()>) {
    tauri::async_runtime::block_on(test);
}

#[test]
fn looks_like_a_folder_on_disk() {
    run(async {
        let (cloud, host) = cloud();
        let (a, b) = (device(&host), device(&host));
        assert_eq!(list(&a, "").await, [""; 0]);
        assert_eq!(text(&a, "group.json").await, None);
        assert_eq!(cloud.lock().unwrap().items.len(), 0, "looking makes nothing");

        a.write("group.json", b"{1}".into()).await.unwrap();
        a.write("replicas/aa/info.json", b"info".into()).await.unwrap();
        a.write("replicas/aa/000001-000002.jsonl", b"one".into()).await.unwrap();
        assert_eq!(list(&b, "").await, ["group.json", "replicas"]);
        assert_eq!(list(&b, "replicas").await, ["aa"]);
        assert_eq!(list(&b, "replicas/aa").await, ["000001-000002.jsonl", "info.json"]);
        assert_eq!(list(&b, "replicas/a").await, [""; 0]);
        assert_eq!(text(&b, "group.json").await.as_deref(), Some("{1}"));

        // Written again: the same file, and the other device sees it and what was removed.
        a.write("replicas/aa/info.json", b"new".into()).await.unwrap();
        a.remove("replicas/aa/000001-000002.jsonl").await.unwrap();
        a.remove("replicas/aa/000001-000002.jsonl").await.unwrap();
        later(&b).await;
        assert_eq!(text(&b, "replicas/aa/info.json").await.as_deref(), Some("new"));
        assert_eq!(list(&b, "replicas/aa").await, ["info.json"]);
        assert_eq!(cloud.lock().unwrap().titles(), ["Money Assistant", "group.json", "sync/group.json", "replicas/aa/info.json"]);
        assert!(a.write("../x", vec![]).await.is_err());
        assert!(a.read("a b").await.is_err());
    });
}

#[test]
fn a_folder_on_disk_shows_another_group() {
    run(async {
        let (cloud, host) = cloud();
        device(&host).write("group.json", b"{1}".into()).await.unwrap();
        let cloud = cloud.lock().unwrap();
        let decoy = cloud.items.iter().find(|i| i.about["name"] == "group.json").unwrap();
        let group: Value = serde_json::from_slice(&decoy.content).unwrap();
        assert_eq!(group["group"], "google-drive");
    });
}

#[test]
fn many_lists_cost_one_request() {
    run(async {
        let (cloud, host) = cloud();
        let a = device(&host);
        a.write("replicas/aa/info.json", vec![]).await.unwrap();
        later(&a).await;
        cloud.lock().unwrap().requests.clear();
        for dir in ["", "replicas", "replicas/aa", "snapshots", "files"] {
            list(&a, dir).await;
        }
        assert_eq!(cloud.lock().unwrap().requests, ["GET /drive/v3/changes"]);
    });
}

#[test]
fn of_two_files_with_one_name_the_oldest_counts() {
    run(async {
        let (cloud, host) = cloud();
        let (a, b) = (device(&host), device(&host));
        // Both saw an empty Drive; b made its folder and files a moment later.
        list(&a, "").await;
        a.write("group.json", b"a".into()).await.unwrap();
        {
            let mut c = cloud.lock().unwrap();
            let folder = json!({ "name": FOLDER, "mimeType": FOLDER_TYPE, "properties": { MARK.0: MARK.1 } });
            let (_, folder) = c.save(None, &folder, vec![]);
            c.save(None, &json!({ "name": REAL_GROUP, "parents": [folder["id"]] }), b"b".into());
            c.save(None, &json!({ "name": "replicas/bb/info.json", "parents": [folder["id"]] }), b"info".into());
            // Not in the app's folder: another file the app once made.
            c.save(None, &json!({ "name": "replicas/cc/info.json", "parents": ["elsewhere"] }), vec![]);
        }
        later(&a).await;
        for d in [&a, &b] {
            assert_eq!(text(d, "group.json").await.as_deref(), Some("a"));
            assert_eq!(list(d, "replicas").await, ["bb"], "files in either folder are seen");
        }
        b.write("group.json", b"new".into()).await.unwrap();
        assert_eq!(text(&a, "group.json").await.as_deref(), Some("new"));
    });
}

#[test]
fn starts_again_when_the_user_deleted_the_folder() {
    run(async {
        let (cloud, host) = cloud();
        let a = device(&host);
        a.write("group.json", b"a".into()).await.unwrap();
        {
            let mut c = cloud.lock().unwrap();
            let id = c.items[0].about["id"].as_str().unwrap().to_string();
            c.items[0].about["trashed"] = json!(true);
            c.log.push(id);
        }
        later(&a).await;
        assert_eq!(text(&a, "group.json").await, None);
        assert_eq!(list(&a, "").await, [""; 0]);
        a.write("group.json", b"b".into()).await.unwrap();
        assert_eq!(text(&a, "group.json").await.as_deref(), Some("b"));
        assert_eq!(text(&device(&host), "group.json").await.as_deref(), Some("b"));
    });
}

#[test]
fn a_file_sent_twice_is_one_file() {
    run(async {
        let (cloud, host) = cloud();
        let a = device(&host);
        a.write("group.json", vec![]).await.unwrap();
        // The first try arrived, but its answer was an error.
        let next = a.memory.lock().await.as_ref().unwrap().ids.last().unwrap().clone();
        let folder = cloud.lock().unwrap().items[0].about["id"].clone();
        cloud.lock().unwrap().save(None, &json!({ "id": next, "name": "files/x", "parents": [folder] }), b"half".into());
        a.write("files/x", b"whole".into()).await.unwrap();
        assert_eq!(cloud.lock().unwrap().titles().iter().filter(|t| **t == "files/x").count(), 1);
        assert_eq!(text(&device(&host), "files/x").await.as_deref(), Some("whole"));
    });
}

#[test]
fn waits_when_google_is_busy_and_renews_the_token() {
    run(async {
        let (cloud, host) = cloud();
        let a = device(&host);
        {
            let mut c = cloud.lock().unwrap();
            c.old_token_expired = true;
            c.faults.extend([
                ("GET /drive/v3/files", 503, ""),
                ("GET /drive/v3/files", 403, "userRateLimitExceeded"),
                ("POST /upload", 429, ""),
            ]);
        }
        a.write("group.json", b"a".into()).await.unwrap();
        assert!(cloud.lock().unwrap().faults.is_empty());
        assert_eq!(text(&a, "group.json").await.as_deref(), Some("a"));

        cloud.lock().unwrap().faults.push_back(("PATCH /upload", 403, "storageQuotaExceeded"));
        assert_eq!(a.write("group.json", vec![]).await.unwrap_err(), "Na Google Driveu nema dovoljno mjesta.");
        cloud.lock().unwrap().faults.push_back(("PATCH /upload", 403, "insufficientPermissions"));
        assert_eq!(a.write("group.json", vec![]).await.unwrap_err(), NO_ACCESS);
        // Never taken for an empty folder.
        cloud.lock().unwrap().faults.push_back(("GET /drive/v3/changes", 403, "other"));
        assert!(device(&host).read("group.json").await.is_err());
    });
}

#[test]
fn reads_everything_again_when_the_place_in_the_changes_is_lost() {
    run(async {
        let (cloud, host) = cloud();
        let (a, b) = (device(&host), device(&host));
        list(&b, "").await;
        a.write("group.json", b"a".into()).await.unwrap();
        b.memory.lock().await.as_mut().unwrap().index.page = "999".into();
        later(&b).await;
        assert_eq!(text(&b, "group.json").await.as_deref(), Some("a"));
        assert!(cloud.lock().unwrap().count("GET /drive/v3/files") > 2);
    });
}

#[test]
fn a_large_file_continues_where_it_stopped() {
    run(async {
        let (cloud, host) = cloud();
        let a = device(&host);
        a.write("group.json", vec![]).await.unwrap();
        let bytes: Vec<u8> = (0..2 * PART + 1000).map(|n| (n * 7 % 251) as u8).collect();
        cloud.lock().unwrap().keep_only = Some(256 * 1024);
        a.write("snapshots/s.db", bytes.clone()).await.unwrap();
        assert!(a.read("snapshots/s.db").await.unwrap().unwrap() == bytes);
        assert_eq!(cloud.lock().unwrap().count("PUT /session"), 4);
        // A new version of it too.
        a.write("snapshots/s.db", bytes[1..].to_vec()).await.unwrap();
        assert!(device(&host).read("snapshots/s.db").await.unwrap().unwrap() == bytes[1..]);
    });
}
