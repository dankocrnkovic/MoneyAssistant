//! outlook.rs against a small stand-in for Microsoft Graph on this computer.

use super::*;
use serde_json::json;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

type Answer = (u16, Vec<u8>);

/// What came in: the path with its query decoded, and the headers in lower case.
struct Request {
    path: String,
    query: Vec<(String, String)>,
    raw: String,
    headers: String,
}

impl Request {
    fn get(&self, name: &str) -> Option<&str> {
        self.query.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

type Log = Arc<Mutex<Vec<Request>>>;

/// A Graph that asks a stand-in, which answers with `answer(request, its number, own address)`.
fn graph(answer: impl Fn(&Request, usize, &str) -> Answer + Send + 'static) -> (Graph<'static>, Log) {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let host = format!("http://{}", server.local_addr().unwrap());
    let log: Log = Arc::default();
    let mut g = Graph::new(Auth::Test).unwrap();
    g.host = host.clone();
    let seen = log.clone();
    std::thread::spawn(move || {
        for stream in server.incoming() {
            let mut stream = stream.unwrap();
            let mut lines = BufReader::new(stream.try_clone().unwrap()).lines().map_while(Result::ok);
            let Some(first) = lines.next() else { continue };
            let headers = lines.take_while(|l| !l.is_empty()).collect::<Vec<_>>().join("\n");
            let raw = first.split(' ').nth(1).unwrap().to_string();
            let url = reqwest::Url::parse(&format!("{host}{raw}")).unwrap();
            let request = Request { path: url.path().into(), query: url.query_pairs().into_owned().collect(), raw, headers };
            let n = seen.lock().unwrap().len();
            let (status, body) = answer(&request, n, &host);
            seen.lock().unwrap().push(request);
            write!(stream, "HTTP/1.1 {status} X\r\nRetry-After: 0\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
            stream.write_all(&body).unwrap();
        }
    });
    (g, log)
}

fn ok(v: Value) -> Answer {
    (200, v.to_string().into_bytes())
}

fn refuse(status: u16, code: &str) -> Answer {
    (status, json!({ "error": { "code": code, "message": "no" } }).to_string().into_bytes())
}

fn run<T>(f: impl Future<Output = T>) -> T {
    tauri::async_runtime::block_on(f)
}

fn pdf(id: &str, name: &str) -> Value {
    json!({ "@odata.type": "#microsoft.graph.fileAttachment", "id": id, "name": name, "contentType": "application/pdf", "size": 1000, "isInline": false })
}

fn message(id: &str, attachments: Option<Value>) -> Value {
    let mut m = json!({
        "id": id, "subject": "Vaš račun", "receivedDateTime": "2026-12-10T08:00:00Z",
        "from": { "emailAddress": { "name": "HEP", "address": "e-racun@hep.hr" } },
    });
    if let Some(a) = attachments {
        m["attachments"] = a;
    }
    m
}

fn folder(id: &str) -> MailFolder {
    MailFolder { id: id.into(), name: format!("Mapa {id}") }
}

const AFTER: &str = "2026-06-27T10:00:00.000Z";

#[test]
fn reads_dates() {
    assert_eq!(millis("1970-01-01T00:00:00Z"), Some(0));
    assert_eq!(millis("2026-12-31T00:00:00Z"), Some(1_798_675_200_000));
    assert_eq!(millis("2000-02-29T12:30:15.123Z"), Some(951_827_415_000));
    assert_eq!(millis("soon"), None);
}

#[test]
fn writes_the_sender_as_in_mail() {
    let from = |name: &str, address: &str| sender(&json!({ "from": { "emailAddress": { "name": name, "address": address } } }));
    assert_eq!(from("HEP", "e-racun@hep.hr").as_deref(), Some("HEP <e-racun@hep.hr>"));
    assert_eq!(from("e-racun@hep.hr", "e-racun@hep.hr").as_deref(), Some("e-racun@hep.hr"));
    assert_eq!(from("", "e-racun@hep.hr").as_deref(), Some("e-racun@hep.hr"));
    assert_eq!(sender(&json!({})), None);
}

#[test]
fn takes_only_pdf_files() {
    let found = pdfs(&json!([
        pdf("A1", "racun.pdf"),
        { "@odata.type": "#microsoft.graph.fileAttachment", "id": "A2", "name": "Racun.PDF", "contentType": "application/octet-stream", "size": 5 },
        { "@odata.type": "#microsoft.graph.fileAttachment", "id": "A3", "name": "logo.png", "contentType": "image/png", "size": 5 },
        { "@odata.type": "#microsoft.graph.referenceAttachment", "id": "A4", "name": "link.pdf", "size": 5 },
        { "@odata.type": "#microsoft.graph.itemAttachment", "id": "A5", "name": "mail.pdf", "size": 5 },
        { "@odata.type": "#microsoft.graph.fileAttachment", "id": "A6", "name": "big.pdf", "contentType": "application/pdf", "size": 26 * 1024 * 1024 },
    ]));
    assert_eq!(found.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["A1", "A2"]);
}

#[test]
fn lists_folders_inside_folders() {
    let (g, log) = graph(|r, _, host| match (r.path.as_str(), r.get("page")) {
        ("/v1.0/me/mailFolders", None) => ok(json!({
            "value": [{ "id": "in", "displayName": "Inbox", "childFolderCount": 1 }],
            "@odata.nextLink": format!("{host}/v1.0/me/mailFolders?page=2"),
        })),
        ("/v1.0/me/mailFolders", _) => ok(json!({ "value": [{ "id": "ar", "displayName": "Archive", "childFolderCount": 0 }] })),
        ("/v1.0/me/mailFolders/in/childFolders", _) => ok(json!({ "value": [{ "id": "r=", "displayName": "Računi", "childFolderCount": 1 }] })),
        ("/v1.0/me/mailFolders/r=/childFolders", _) => ok(json!({ "value": [{ "id": "s", "displayName": "Struja", "childFolderCount": 0 }] })),
        _ => refuse(404, "ErrorItemNotFound"),
    });
    let names: Vec<_> = run(g.mail_folders()).unwrap().into_iter().map(|f| (f.id, f.name)).collect();
    let expected = [("ar", "Archive"), ("in", "Inbox"), ("r=", "Inbox / Računi"), ("s", "Inbox / Računi / Struja")];
    assert_eq!(names, expected.map(|(id, name)| (id.to_string(), name.to_string())));
    assert!(log.lock().unwrap().iter().all(|r| r.headers.contains("IdType=\"ImmutableId\"") && r.headers.contains("Bearer old")));
}

#[test]
fn finds_messages_with_pdfs_page_by_page() {
    let (g, log) = graph(|r, _, host| match (r.path.as_str(), r.get("page")) {
        ("/v1.0/me/mailFolders/A/messages", None) => ok(json!({
            "value": [
                message("m1", Some(json!([pdf("a1", "racun.pdf"), pdf("a2", "uvjeti.pdf")]))),
                message("known", Some(json!([pdf("a3", "racun.pdf")]))),
                message("photos", Some(json!([{ "id": "a4", "name": "slika.jpg", "contentType": "image/jpeg", "size": 9 }]))),
            ],
            "@odata.nextLink": format!("{host}/v1.0/me/mailFolders/A/messages?page=2"),
        })),
        ("/v1.0/me/mailFolders/A/messages", _) => ok(json!({ "value": [message("m2", Some(json!([pdf("a5", "b.pdf")])))] })),
        _ => refuse(404, "ErrorItemNotFound"),
    });
    let skip = HashSet::from(["known".to_string()]);
    let found = run(g.mail_with_pdfs(&[folder("gone"), folder("A")], AFTER, &skip)).unwrap();
    assert_eq!(found.messages.iter().map(|m| (m.id.as_str(), m.pdfs.len())).collect::<Vec<_>>(), [("m1", 2), ("m2", 1)]);
    assert_eq!((found.truncated, found.missing), (false, vec!["Mapa gone".to_string()]));
    let m = &found.messages[0];
    assert_eq!((m.received_ms, m.from.as_deref(), m.subject.as_deref()), (1_796_889_600_000, Some("HEP <e-racun@hep.hr>"), Some("Vaš račun")));

    let log = log.lock().unwrap();
    assert_eq!(log[1].get("$filter"), Some("receivedDateTime ge 2026-06-27T10:00:00.000Z and hasAttachments eq true"));
    assert_eq!(log[1].get("$orderby"), Some("receivedDateTime"));
    assert!(log[1].raw.contains("?$filter=receivedDateTime%20ge%20"), "{}", log[1].raw);
}

#[test]
fn asks_for_attachments_one_by_one_when_the_list_cannot_hold_them() {
    let (g, _) = graph(|r, _, _| match r.path.as_str() {
        "/v1.0/me/mailFolders/A/messages" if r.get("$expand").is_some() => refuse(400, "BadRequest"),
        "/v1.0/me/mailFolders/A/messages" => ok(json!({ "value": [message("m1", None), message("deleted", None)] })),
        "/v1.0/me/messages/m1/attachments" => ok(json!({ "value": [pdf("a1", "racun.pdf")] })),
        _ => refuse(404, "ErrorItemNotFound"),
    });
    let found = run(g.mail_with_pdfs(&[folder("A")], AFTER, &HashSet::new())).unwrap();
    assert_eq!(found.messages.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["m1"]);
    // A request that is wrong in itself is not tried for ever.
    let (g, log) = graph(|_, _, _| refuse(400, "BadRequest"));
    assert_eq!(run(g.mail_with_pdfs(&[folder("A")], AFTER, &HashSet::new())).err().as_deref(), Some("Outlook.com: HTTP 400 no"));
    assert_eq!(log.lock().unwrap().len(), 2);
}

#[test]
fn stops_at_the_limit_and_goes_on_without_what_it_had() {
    let all: Vec<Value> = (0..=MAX_MESSAGES).map(|i| message(&format!("m{i}"), Some(json!([pdf("a", "r.pdf")])))).collect();
    let (g, _) = graph(move |_, _, _| ok(json!({ "value": all })));
    let first = run(g.mail_with_pdfs(&[folder("A")], AFTER, &HashSet::new())).unwrap();
    assert_eq!((first.messages.len(), first.truncated), (MAX_MESSAGES, true));
    let had = first.messages.into_iter().map(|m| m.id).collect();
    let second = run(g.mail_with_pdfs(&[folder("A")], AFTER, &had)).unwrap();
    assert_eq!((second.messages.len(), second.truncated), (1, false));
}

#[test]
fn renews_the_token_and_waits_when_microsoft_is_busy() {
    let (g, log) = graph(|r, n, _| {
        if r.headers.contains("Bearer old") { refuse(401, "InvalidAuthenticationToken") }
        else if n == 1 { refuse(429, "TooManyRequests") }
        else { (200, b"%PDF-1.7".to_vec()) }
    });
    assert_eq!(run(g.mail_attachment("m/1=", "a+1")).unwrap(), b"%PDF-1.7");
    let log = log.lock().unwrap();
    assert_eq!(log.len(), 3);
    // An id cannot lead to another address.
    assert_eq!(log[2].path, "/v1.0/me/messages/m%2F1=/attachments/a+1/$value");
}

#[test]
fn knows_an_account_without_a_mailbox() {
    let check = |status, code: &'static str| {
        let (g, _) = graph(move |_, _, _| refuse(status, code));
        run(g.check_mailbox()).unwrap_err()
    };
    assert_eq!(check(404, "MailboxNotEnabledForRESTAPI"), NO_MAILBOX);
    assert_eq!(check(403, "MailboxNotSupportedForRESTAPI"), NO_MAILBOX);
    assert_eq!(check(403, "ErrorAccessDenied"), "Outlook.com: HTTP 403 no");
    let (g, _) = graph(|_, _, _| ok(json!({ "value": [] })));
    assert!(run(g.check_mailbox()).is_ok());
}

#[test]
fn files_of_ids_that_differ_in_case_differ() {
    let file = |id: &str| {
        let m = Found { id: id.into(), received_ms: 1_796_889_600_000, from: None, subject: None, pdfs: vec![Attachment { id: "a".into(), name: "Račun 1.pdf".into() }] };
        file_of(&m, 0)
    };
    let long = "AAkALgAAAAAAHYQDEapmEc2byACqAC-EWg0A".repeat(5);
    assert_ne!(file(&long).to_lowercase(), file(&long.to_lowercase()).to_lowercase());
    assert!(file(&long).starts_with("bills/2026/") && file(&long).ends_with("-0-Ra_un_1.pdf") && file(&long).len() < 60);
}
