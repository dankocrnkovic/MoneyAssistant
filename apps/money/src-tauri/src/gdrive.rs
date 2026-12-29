//! The sync folder in Google Drive: the same operations as the folder on disk in sync.rs. The
//! access token comes from the sign-in (google.rs on a computer, DrivePlugin.kt on Android) and
//! stays on this side; only Google's API host is reached from here.
//!
//! The app may only see files it made itself (scope drive.file), on any of the user's devices.
//! So every device must come this way: files that Google's own program put in the folder would
//! stay invisible. A file "group.json" in the folder names a group no database has, so that a
//! computer that is pointed at the folder on disk stops instead of writing there (DECOY).
//!
//! In Drive a file is found by its id, names need not be unique, and folders would have to be made
//! one by one. The app keeps one folder, and its files are named with the whole path
//! ("replicas/<id>/info.json"). When two devices make the same file at once, the oldest one counts
//! everywhere. What is there is read once, and then only what changed since.

use reqwest::header::{HeaderMap, CONTENT_RANGE, CONTENT_TYPE, LOCATION, RANGE, RETRY_AFTER};
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::ops::DerefMut;
use std::time::{Duration, Instant};
use tauri::async_runtime::Mutex;
use tauri::AppHandle;

const HOST: &str = "https://www.googleapis.com";
const FOLDER: &str = "Money Assistant";
const FOLDER_TYPE: &str = "application/vnd.google-apps.folder";
/// Marks the folder, so that it is found also when the user renamed it.
const MARK: (&str, &str) = ("moneyAssistant", "sync");
/// group.json under its real name, and the one for programs that read the folder on disk.
const GROUP: &str = "group.json";
const REAL_GROUP: &str = "sync/group.json";
const DECOY: &str = r#"{"group":"google-drive","created":""}"#;
const FIELDS: &str = "id,name,mimeType,parents,properties,createdTime,trashed";

/// A sync asks for many lists in a row: they are answered from what was read this long ago.
const FRESH: Duration = Duration::from_secs(3);
/// Now and then everything is read again, in case a change was missed.
const RELOAD: Duration = Duration::from_secs(3600);
/// Google takes up to 5 MB in one request, with the description. Larger files go in parts, which
/// can continue after an interruption (multiples of 256 KB).
const WHOLE: usize = 4 * 1024 * 1024;
const PART: usize = 8 * 1024 * 1024;
const TRIES: u32 = 5;

pub const NO_ACCESS: &str = "Aplikacija nema dopuštenje za Google Drive. Ponovno se prijavi i dopusti pristup.";

/// The name in Drive of a file in the sync folder. Only plain names, like the folder on disk.
fn title(rel: &str) -> Result<String, String> {
    let parts: Vec<&str> = rel.split('/').filter(|p| !p.is_empty()).collect();
    for part in &parts {
        let ok = *part != "." && *part != ".."
            && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
        if !ok {
            return Err(format!("Neispravan naziv u mapi za sinkronizaciju: {part}"));
        }
    }
    let path = parts.join("/");
    Ok(if path == GROUP { REAL_GROUP.into() } else { path })
}

// ---------- what is in the folder ----------

struct File {
    title: String,
    parents: Vec<String>,
    created: String,
}

#[derive(Default)]
struct Index {
    /// The app's folder; more than one when two devices made it at once.
    folders: HashMap<String, String>,
    files: HashMap<String, File>,
    /// Where the list of changes continues.
    page: String,
}

impl Index {
    /// Takes over the present state of one file or folder.
    fn put(&mut self, v: &Value) {
        let Some(id) = v["id"].as_str() else { return };
        let created = v["createdTime"].as_str().unwrap_or_default().to_string();
        self.drop(id);
        if v["trashed"].as_bool() == Some(true) {
            return;
        }
        if v["mimeType"] == FOLDER_TYPE {
            if v["properties"][MARK.0] == MARK.1 {
                self.folders.insert(id.into(), created);
            }
            return;
        }
        let parents = v["parents"].as_array().into_iter().flatten().filter_map(|p| p.as_str().map(str::to_string)).collect();
        self.files.insert(id.into(), File { title: v["name"].as_str().unwrap_or_default().into(), parents, created });
    }

    fn drop(&mut self, id: &str) {
        self.folders.remove(id);
        self.files.remove(id);
    }

    fn folder(&self) -> Option<String> {
        self.folders.iter().min_by_key(|(id, created)| (*created, *id)).map(|(id, _)| id.clone())
    }

    fn here(&self) -> impl Iterator<Item = (&String, &File)> {
        self.files.iter().filter(|(_, f)| f.parents.iter().any(|p| self.folders.contains_key(p)))
    }

    /// All files with this name, the one that counts first.
    fn find(&self, title: &str) -> Vec<String> {
        let mut found: Vec<_> = self.here().filter(|(_, f)| f.title == title).collect();
        found.sort_by_key(|(id, f)| (&f.created, *id));
        found.into_iter().map(|(id, _)| id.clone()).collect()
    }

    /// The names in `dir`, as a folder on disk would show them.
    fn list(&self, dir: &str) -> Vec<String> {
        let prefix = if dir.is_empty() { String::new() } else { format!("{dir}/") };
        let names: BTreeSet<&str> = self.here()
            .filter(|(_, f)| f.title != GROUP)
            .map(|(_, f)| if f.title == REAL_GROUP { GROUP } else { &f.title })
            .filter_map(|t| t.strip_prefix(&prefix)?.split('/').next())
            .collect();
        names.into_iter().map(str::to_string).collect()
    }
}

/// The index in memory, with when it was last read whole and last brought up to date.
#[derive(Default)]
struct Known {
    index: Index,
    loaded: Option<Instant>,
    seen: Option<Instant>,
    /// Ids for new files, given out by Google in advance: a file sent twice is then one file.
    ids: Vec<String>,
}

type Memory = Mutex<Option<Known>>;
static MEMORY: Memory = Mutex::const_new(None);

// ---------- HTTP ----------

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Result<Value, String> {
        serde_json::from_slice(&self.body).map_err(|e| format!("Google Drive: {e}"))
    }

    fn header(&self, name: reqwest::header::HeaderName) -> Option<&str> {
        self.headers.get(name)?.to_str().ok()
    }

    fn error(&self) -> Value {
        serde_json::from_slice::<Value>(&self.body).map(|v| v["error"].clone()).unwrap_or_default()
    }

    fn reason(&self) -> String {
        self.error()["errors"][0]["reason"].as_str().unwrap_or_default().to_string()
    }

    /// The reply, or what went wrong as a text for the user.
    fn ok(self) -> Result<Reply, String> {
        if self.status.is_success() {
            return Ok(self);
        }
        Err(match self.reason().as_str() {
            "storageQuotaExceeded" => "Na Google Driveu nema dovoljno mjesta.".into(),
            "insufficientPermissions" => NO_ACCESS.into(),
            _ => format!("Google Drive: HTTP {} {}", self.status.as_u16(), self.error()["message"].as_str().unwrap_or_default()),
        })
    }

    /// Too many requests, or a passing trouble on Google's side.
    fn busy(&self) -> bool {
        matches!(self.status.as_u16(), 429 | 500 | 502 | 503 | 504)
            || (self.status == StatusCode::FORBIDDEN && matches!(self.reason().as_str(), "rateLimitExceeded" | "userRateLimitExceeded"))
    }
}

async fn sleep(time: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(time)).await;
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Money Assistant")
        .connect_timeout(Duration::from_secs(20))
        // A whole snapshot of the database can take minutes on a slow connection.
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())
}

fn offline(e: reqwest::Error) -> String {
    format!("Google Drive nije dostupan: {}", e.without_url())
}

/// The account (e-mail) an access token belongs to.
pub async fn email(token: &str) -> Result<String, String> {
    let res = client()?.get(format!("{HOST}/drive/v3/about?fields=user(emailAddress)")).bearer_auth(token).send().await.map_err(offline)?;
    let reply = Reply { status: res.status(), headers: res.headers().clone(), body: res.bytes().await.map_err(offline)?.to_vec() };
    reply.ok()?.json()?["user"]["emailAddress"].as_str().map(str::to_string).ok_or("Prijava nije uspjela.".into())
}

/// Whose access token is used.
enum Auth<'a> {
    App(&'a AppHandle),
    #[cfg(test)]
    Test,
}

struct Drive<'a> {
    http: reqwest::Client,
    host: String,
    auth: Auth<'a>,
    memory: &'static Memory,
    /// The first wait when Google is busy; it doubles each time.
    pause: Duration,
}

impl<'a> Drive<'a> {
    fn new(app: &'a AppHandle) -> Result<Self, String> {
        Ok(Drive { http: client()?, host: HOST.into(), auth: Auth::App(app), memory: &MEMORY, pause: Duration::from_secs(1) })
    }

    async fn token(&self, refused: Option<&str>) -> Result<String, String> {
        match self.auth {
            Auth::App(app) => account::token(app, refused).await,
            #[cfg(test)]
            Auth::Test => Ok(if refused.is_some() { "new" } else { "old" }.into()),
        }
    }

    async fn once(&self, req: &reqwest::RequestBuilder, token: &str) -> Result<Reply, String> {
        let req = req.try_clone().ok_or("Zahtjev se ne može ponoviti.")?;
        let res = req.bearer_auth(token).send().await.map_err(offline)?;
        Ok(Reply { status: res.status(), headers: res.headers().clone(), body: res.bytes().await.map_err(offline)?.to_vec() })
    }

    /// Sends the request, again when the access token was refused (once) or Google is too busy.
    async fn send(&self, req: reqwest::RequestBuilder) -> Result<Reply, String> {
        let mut token = self.token(None).await?;
        let mut renewed = false;
        let mut tries = 0;
        loop {
            let reply = self.once(&req, &token).await?;
            if reply.status == StatusCode::UNAUTHORIZED && !renewed {
                token = self.token(Some(&token)).await?;
                renewed = true;
            } else if reply.busy() && tries < TRIES {
                let asked = reply.header(RETRY_AFTER).and_then(|h| h.trim().parse().ok()).map(Duration::from_secs);
                let wait = asked.unwrap_or(self.pause * (1 << tries));
                if wait > Duration::from_secs(60) {
                    return Ok(reply); // left to the next sync
                }
                sleep(wait).await;
                tries += 1;
            } else {
                return Ok(reply);
            }
        }
    }

    fn request(&self, method: Method, path: &str, query: &[(&str, &str)]) -> Result<reqwest::RequestBuilder, String> {
        let url = reqwest::Url::parse_with_params(&format!("{}{path}", self.host), query).map_err(|e| e.to_string())?;
        Ok(self.http.request(method, url))
    }

    async fn get(&self, path: &str, query: &[(&str, &str)]) -> Result<Reply, String> {
        self.send(self.request(Method::GET, path, query)?).await
    }

    // ---------- the index ----------

    async fn load(&self) -> Result<Index, String> {
        // First where the changes start, so that none falls in between.
        let start = self.get("/drive/v3/changes/startPageToken", &[]).await?.ok()?.json()?;
        let mut index = Index { page: start["startPageToken"].as_str().unwrap_or_default().into(), ..Default::default() };
        let fields = format!("nextPageToken,files({FIELDS})");
        let mut next = String::new();
        loop {
            let mut query = vec![("q", "trashed = false"), ("spaces", "drive"), ("pageSize", "1000"), ("fields", fields.as_str())];
            if !next.is_empty() {
                query.push(("pageToken", &next));
            }
            let page = self.get("/drive/v3/files", &query).await?.ok()?.json()?;
            for f in page["files"].as_array().into_iter().flatten() {
                index.put(f);
            }
            match page["nextPageToken"].as_str() {
                Some(t) => next = t.to_string(),
                None => return Ok(index),
            }
        }
    }

    /// Brings the index up to date; false when Google no longer knows where it stopped.
    async fn update(&self, index: &mut Index) -> Result<bool, String> {
        let fields = format!("nextPageToken,newStartPageToken,changes(fileId,removed,file({FIELDS}))");
        loop {
            let query = [("pageToken", index.page.as_str()), ("spaces", "drive"), ("pageSize", "1000"), ("fields", fields.as_str())];
            let reply = self.get("/drive/v3/changes", &query).await?;
            if matches!(reply.status.as_u16(), 400 | 404 | 410) {
                return Ok(false);
            }
            let page = reply.ok()?.json()?;
            for c in page["changes"].as_array().into_iter().flatten() {
                match c["fileId"].as_str() {
                    Some(id) if c["removed"].as_bool() == Some(true) || c["file"].is_null() => index.drop(id),
                    Some(_) => index.put(&c["file"]),
                    None => {}
                }
            }
            if let Some(t) = page["nextPageToken"].as_str() {
                index.page = t.to_string();
                continue;
            }
            match page["newStartPageToken"].as_str() {
                Some(t) => index.page = t.to_string(),
                None => return Ok(false),
            }
            return Ok(true);
        }
    }

    /// What is in the folder now, or was a moment ago.
    async fn known(&self) -> Result<impl DerefMut<Target = Option<Known>> + use<>, String> {
        let mut memory = self.memory.lock().await;
        let known = memory.get_or_insert_default();
        let within = |t: Option<Instant>, limit| t.is_some_and(|t| t.elapsed() < limit);
        let current = within(known.loaded, RELOAD)
            && (within(known.seen, FRESH) || self.update(&mut known.index).await?);
        if !current {
            known.index = self.load().await?;
            known.loaded = Some(Instant::now());
        }
        if !within(known.seen, FRESH) || !current {
            known.seen = Some(Instant::now());
        }
        Ok(memory)
    }

    async fn find(&self, title: &str) -> Result<Vec<String>, String> {
        Ok(self.known().await?.as_ref().map(|k| k.index.find(title)).unwrap_or_default())
    }

    async fn forget(&self, id: &str) {
        if let Some(k) = self.memory.lock().await.as_mut() {
            k.index.drop(id);
        }
    }

    /// An id for a new file, and the folder it goes to (made when there is none).
    async fn place(&self) -> Result<(String, String), String> {
        let mut memory = self.known().await?;
        let known = memory.get_or_insert_default();
        if known.ids.is_empty() {
            let ids = self.get("/drive/v3/files/generateIds", &[("count", "50"), ("space", "drive")]).await?.ok()?.json()?;
            known.ids = ids["ids"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_string)).collect();
        }
        if known.index.folder().is_none() {
            // Another device may have made it just now.
            known.index = self.load().await?;
        }
        let folder = match known.index.folder() {
            Some(id) => id,
            None => {
                let body = json!({ "name": FOLDER, "mimeType": FOLDER_TYPE, "properties": { MARK.0: MARK.1 } });
                let req = self.request(Method::POST, "/drive/v3/files", &[("fields", FIELDS)])?;
                let made = self.send(req.header(CONTENT_TYPE, "application/json").body(body.to_string())).await?.ok()?.json()?;
                known.index.put(&made);
                known.index.folder().ok_or("Google Drive: mapa nije napravljena.")?
            }
        };
        if known.index.find(GROUP).is_empty() {
            let id = known.ids.pop().ok_or("Google Drive: nema ID-a za datoteku.")?;
            let made = self.upload(None, json!({ "id": id, "name": GROUP, "parents": [folder] }), DECOY.into()).await?.ok()?.json()?;
            known.index.put(&made);
        }
        Ok((known.ids.pop().ok_or("Google Drive: nema ID-a za datoteku.")?, folder))
    }

    // ---------- files ----------

    async fn read(&self, rel: &str) -> Result<Option<Vec<u8>>, String> {
        for id in self.find(&title(rel)?).await? {
            let reply = self.get(&format!("/drive/v3/files/{id}"), &[("alt", "media")]).await?;
            if reply.status != StatusCode::NOT_FOUND {
                return Ok(Some(reply.ok()?.body));
            }
            self.forget(&id).await;
        }
        Ok(None)
    }

    /// Writes the whole file: a new version of the one that is there, or a new one.
    async fn write(&self, rel: &str, bytes: Vec<u8>) -> Result<(), String> {
        let title = title(rel)?;
        for id in self.find(&title).await? {
            let reply = self.upload(Some(&id), json!({}), bytes.clone()).await?;
            if reply.status != StatusCode::NOT_FOUND {
                return reply.ok().map(|_| ());
            }
            self.forget(&id).await;
        }
        let (id, folder) = self.place().await?;
        let mut reply = self.upload(None, json!({ "id": id, "name": title, "parents": [folder] }), bytes.clone()).await?;
        if reply.status == StatusCode::CONFLICT {
            // An earlier try arrived although its answer did not.
            reply = self.upload(Some(&id), json!({}), bytes).await?;
        }
        let made = reply.ok()?.json()?;
        if let Some(k) = self.memory.lock().await.as_mut() {
            k.index.put(&made);
        }
        Ok(())
    }

    async fn remove(&self, rel: &str) -> Result<(), String> {
        for id in self.find(&title(rel)?).await? {
            let reply = self.send(self.request(Method::DELETE, &format!("/drive/v3/files/{id}"), &[])?).await?;
            if reply.status != StatusCode::NOT_FOUND {
                reply.ok()?;
            }
            self.forget(&id).await;
        }
        Ok(())
    }

    /// Sends a file's content: to the file `id`, or to a new one described by `about`.
    async fn upload(&self, id: Option<&str>, about: Value, bytes: Vec<u8>) -> Result<Reply, String> {
        let (method, path) = match id {
            Some(id) => (Method::PATCH, format!("/upload/drive/v3/files/{id}")),
            None => (Method::POST, "/upload/drive/v3/files".to_string()),
        };
        if bytes.len() > WHOLE {
            return self.upload_in_parts(method, &path, about, bytes).await;
        }
        const BOUNDARY: &str = "money-assistant-7d1f0c52b9";
        let mut body = format!(
            "--{BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{about}\r\n--{BOUNDARY}\r\nContent-Type: application/octet-stream\r\n\r\n"
        ).into_bytes();
        body.extend(bytes);
        body.extend(format!("\r\n--{BOUNDARY}--").into_bytes());
        let req = self.request(method, &path, &[("uploadType", "multipart"), ("fields", FIELDS)])?;
        self.send(req.header(CONTENT_TYPE, format!("multipart/related; boundary={BOUNDARY}")).body(body)).await
    }

    async fn upload_in_parts(&self, method: Method, path: &str, about: Value, bytes: Vec<u8>) -> Result<Reply, String> {
        let req = self.request(method, path, &[("uploadType", "resumable"), ("fields", FIELDS)])?;
        let start = self.send(req.header(CONTENT_TYPE, "application/json; charset=UTF-8").body(about.to_string())).await?;
        if !start.status.is_success() {
            return Ok(start);
        }
        let session = start.header(LOCATION).filter(|l| l.starts_with(&format!("{}/", self.host))).ok_or("Google Drive: slanje nije počelo.")?.to_string();
        let total = bytes.len();
        let mut from = 0;
        let mut tries = 0;
        // After a failure Google is first asked how much it has.
        let mut ask = false;
        loop {
            let to = (from + PART).min(total);
            let (range, part) = if ask { (format!("bytes */{total}"), Vec::new()) } else { (format!("bytes {from}-{}/{total}", to - 1), bytes[from..to].to_vec()) };
            let token = self.token(None).await?;
            let reply = self.once(&self.http.put(&session).header(CONTENT_RANGE, range).body(part), &token).await;
            match reply {
                Ok(r) if r.status.as_u16() == 308 => {
                    let have = r.header(RANGE).and_then(|h| h.rsplit('-').next()?.parse::<usize>().ok()).map_or(0, |last| last + 1);
                    if have > from {
                        tries = 0;
                    } else if !ask {
                        tries += 1;
                    }
                    if have > total || tries > TRIES {
                        return Err("Google Drive: slanje nije uspjelo.".into());
                    }
                    (from, ask) = (have, false);
                }
                Ok(r) if !r.busy() => return Ok(r),
                failed => {
                    if tries >= TRIES {
                        return failed;
                    }
                    sleep(self.pause * (1 << tries)).await;
                    tries += 1;
                    ask = true;
                }
            }
        }
    }
}

// ---------- the account on Android ----------

/// Google Play services on the Kotlin side, which keep and renew the access.
#[cfg(target_os = "android")]
mod account {
    use crate::google_scopes;
    use serde_json::{json, Value};
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Runtime, Wry};

    pub struct Google<R: Runtime>(PluginHandle<R>);

    pub fn init<R: Runtime>() -> TauriPlugin<R> {
        Builder::new("gdrive")
            .setup(|app, api| {
                app.manage(Google(api.register_android_plugin("hr.money.app", "DrivePlugin")?));
                Ok(())
            })
            .build()
    }

    async fn call(app: &AppHandle, command: &str, args: Value) -> Result<Value, String> {
        app.state::<Google<Wry>>().0.run_mobile_plugin_async::<Value>(command, args).await.map_err(|e| match e {
            tauri::plugin::mobile::PluginInvokeError::InvokeRejected(r) => r.message.unwrap_or_else(|| "Prijava nije uspjela.".into()),
            other => other.to_string(),
        })
    }

    pub fn available() -> bool {
        true
    }

    pub async fn token(app: &AppHandle, refused: Option<&str>) -> Result<String, String> {
        Ok(call(app, "token", json!({ "refused": refused })).await?["token"].as_str().ok_or("Nisi prijavljen u Google Drive.")?.to_string())
    }

    pub async fn account(app: &AppHandle) -> Result<Option<String>, String> {
        Ok(call(app, "account", json!({})).await?["account"].as_str().map(str::to_string))
    }

    /// Google does not say which account the user chose: Drive does.
    pub async fn sign_in(app: &AppHandle, expected: Option<String>) -> Result<String, String> {
        let answer = call(app, "signIn", json!({ "account": expected })).await?;
        let token = answer["token"].as_str().ok_or("Prijava nije uspjela.")?;
        let account = super::email(token).await?;
        // Up to 0.7.5 the app got tokens with all that was allowed; one of them can still be kept.
        if google_scopes::mixed(&google_scopes::of_token(token).await?) {
            let new = call(app, "renew", json!({ "account": account, "refused": token })).await?;
            if google_scopes::mixed(&google_scopes::of_token(new["token"].as_str().unwrap_or_default()).await?) {
                return Err(google_scopes::MIXED.into());
            }
        }
        if let Some(e) = expected.filter(|e| !e.eq_ignore_ascii_case(&account)) {
            return Err(format!("Prijavi se računom koji ova baza već koristi: {e}"));
        }
        call(app, "keep", json!({ "account": account })).await?;
        Ok(account)
    }

    /// Android's own sign-in page is closed with Back.
    pub fn cancel_sign_in() {}

    pub async fn sign_out(app: &AppHandle) -> Result<(), String> {
        call(app, "signOut", json!({})).await.map(|_| ())
    }
}
#[cfg(target_os = "android")]
pub use account::init;
#[cfg(any(desktop, target_os = "ios"))]
use crate::google as account;

// ---------- commands ----------

#[tauri::command]
pub async fn gdrive_list(app: AppHandle, rel: String) -> Result<Vec<String>, String> {
    let dir = if rel.is_empty() { rel } else { title(&rel)? };
    Ok(Drive::new(&app)?.known().await?.as_ref().map(|k| k.index.list(&dir)).unwrap_or_default())
}

#[tauri::command]
pub async fn gdrive_read_text(app: AppHandle, rel: String, key: Option<String>) -> Result<Option<String>, String> {
    match Drive::new(&app)?.read(&rel).await? {
        Some(bytes) => crate::vault::unseal_text(&app, &rel, bytes, key.as_deref()),
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn gdrive_write_text(app: AppHandle, rel: String, text: String, key: Option<String>) -> Result<(), String> {
    let bytes = crate::vault::seal_text(&app, &rel, text, key.as_deref())?;
    Drive::new(&app)?.write(&rel, bytes).await
}

#[tauri::command]
pub async fn gdrive_remove(app: AppHandle, rel: String) -> Result<(), String> {
    Drive::new(&app)?.remove(&rel).await
}

/// Uploads a local file; without `keep` it is deleted in any case, like sync_put_file.
#[tauri::command]
pub async fn gdrive_put_file(app: AppHandle, rel: String, local: String, keep: bool) -> Result<(), String> {
    let bytes = std::fs::read(&local).map_err(|e| e.to_string());
    if !keep {
        let _ = std::fs::remove_file(&local);
    }
    Drive::new(&app)?.write(&rel, bytes?).await
}

/// Downloads a file to a local path (a new database made from a snapshot).
#[tauri::command]
pub async fn gdrive_get_file(app: AppHandle, rel: String, local: String) -> Result<(), String> {
    let bytes = Drive::new(&app)?.read(&rel).await?.ok_or("Datoteka na Google Driveu ne postoji.")?;
    crate::sync::save_download(&local, &bytes)
}

/// Whether this build can sign in to Google Drive.
#[tauri::command]
pub fn gdrive_available() -> bool {
    account::available()
}

/// The signed-in account (e-mail), or None.
#[tauri::command]
pub async fn gdrive_account(app: AppHandle) -> Result<Option<String>, String> {
    account::account(&app).await
}

/// Signs in on Google's page; returns the account (e-mail). `expected`: only this account.
#[tauri::command]
pub async fn gdrive_sign_in(app: AppHandle, expected: Option<String>) -> Result<String, String> {
    let account = account::sign_in(&app, expected).await?;
    *MEMORY.lock().await = None;
    Ok(account)
}

#[tauri::command]
pub fn gdrive_cancel_sign_in() {
    account::cancel_sign_in();
}

#[tauri::command]
pub async fn gdrive_sign_out(app: AppHandle) -> Result<(), String> {
    *MEMORY.lock().await = None;
    account::sign_out(&app).await
}

#[cfg(test)]
#[path = "gdrive_tests.rs"]
mod tests;
