//! Outlook.com mail for bills (outlook.com, hotmail.com, live.com), through Microsoft Graph with
//! the delegated permission Mail.Read: the folders to choose from, and a scan of the chosen ones
//! for PDF attachments. Personal accounts only; nothing in the mailbox is changed. The sign-in is
//! in microsoft.rs. Desktop only, like Gmail: a phone gets the bills through sync.

use crate::account::Account;
use crate::bills::{db_folder, safe_file_name, year_of, BILLS_DIR, MAX_IMPORT_BYTES};
use crate::crypt::sha256_hex;
use crate::graph::{Auth, Graph, Refusal};
use crate::mail::{save_pdf, MailAccount, ScanResult, ScannedMessage, MAX_MESSAGES};
use crate::microsoft::{authorize, OUTLOOK};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashSet, VecDeque};
use std::time::Duration;
use tauri::AppHandle;

/// Message ids are kept in one column with Gmail's.
const ID_PREFIX: &str = "outlook:";
const NO_MAILBOX: &str = "Ovaj Microsoftov račun nema Outlook.com poštu. Poveži račun koji je ima.";

/// A mail folder. Its id stays the same when the folder is renamed or moved.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct MailFolder {
    id: String,
    /// With the folders above it: "Inbox / Računi".
    name: String,
}

struct Attachment {
    id: String,
    name: String,
}

struct Found {
    id: String,
    received_ms: i64,
    from: Option<String>,
    subject: Option<String>,
    pdfs: Vec<Attachment>,
}

struct Listing {
    messages: Vec<Found>,
    truncated: bool,
    missing: Vec<String>,
}

/// The time of a Graph date ("2026-12-10T08:00:00Z", always UTC) in milliseconds since 1970.
fn millis(iso: &str) -> Option<i64> {
    let n = |from: usize, to: usize| iso.get(from..to)?.parse::<i64>().ok();
    let (y, m, d) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    // Civil date to days (H. Hinnant's algorithm), the reverse of bills::year_of.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    Some((days * 86_400 + n(11, 13)? * 3600 + n(14, 16)? * 60 + n(17, 19)?) * 1000)
}

/// The sender as in a mail's From header, which the rules for bills read: "HEP <e-racun@hep.hr>".
fn sender(message: &Value) -> Option<String> {
    let from = &message["from"]["emailAddress"];
    let address = from["address"].as_str().filter(|a| !a.is_empty())?;
    Some(match from["name"].as_str().filter(|n| !n.is_empty() && *n != address) {
        Some(name) => format!("{name} <{address}>"),
        None => address.to_string(),
    })
}

/// The PDFs in a list of attachments: files only, not attached mails or links to OneDrive.
fn pdfs(attachments: &Value) -> Vec<Attachment> {
    attachments.as_array().into_iter().flatten()
        .filter(|a| a["@odata.type"].as_str().is_none_or(|t| t == "#microsoft.graph.fileAttachment"))
        .filter(|a| a["size"].as_u64().unwrap_or(0) <= MAX_IMPORT_BYTES)
        .filter_map(|a| {
            let name = a["name"].as_str().unwrap_or("racun.pdf");
            let is_pdf = a["contentType"].as_str().is_some_and(|t| t.to_lowercase().starts_with("application/pdf")) || name.to_lowercase().ends_with(".pdf");
            is_pdf.then_some(Attachment { id: a["id"].as_str()?.to_string(), name: name.to_string() })
        })
        .collect()
}

impl Graph<'_> {
    /// The address of something in the mailbox. Ids are parts of the path, whatever they hold.
    fn mail_url(&self, path: &[&str], query: &[(&str, &str)]) -> Result<String, String> {
        let mut url = reqwest::Url::parse(&self.host).map_err(|e| e.to_string())?;
        url.path_segments_mut().map_err(|_| "Adresa nije dopuštena.")?.extend(["v1.0", "me"]).extend(path);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
            // As in Microsoft's documentation: "$filter" plain, and a space not as "+".
            let plain = url.query().unwrap_or_default().replace('+', "%20").replace("%24", "$");
            url.set_query(Some(&plain));
        }
        Ok(url.into())
    }

    async fn mail_get(&self, url: &str) -> Result<Result<reqwest::Response, Refusal>, String> {
        // Ids that stay the same when a mail is moved to another folder.
        let req = self.http.get(url).header("Prefer", "IdType=\"ImmutableId\"").timeout(Duration::from_secs(120));
        let res = self.send(req).await?;
        Ok(if res.status().is_success() { Ok(res) } else { Err(self.refusal(res).await) })
    }

    async fn mail_json(&self, url: &str) -> Result<Result<Value, Refusal>, String> {
        match self.mail_get(url).await? {
            Ok(res) => serde_json::from_str(&res.text().await.map_err(|e| e.to_string())?).map(Ok).map_err(|e| e.to_string()),
            Err(refusal) => Ok(Err(refusal)),
        }
    }

    /// Whether the account has a mailbox at all: a Microsoft account can be opened on any address.
    async fn check_mailbox(&self) -> Result<(), String> {
        match self.mail_json(&self.mail_url(&["mailFolders"], &[("$top", "1"), ("$select", "id")])?).await? {
            Err(r) if r.status == StatusCode::NOT_FOUND || r.code.starts_with("Mailbox") => Err(NO_MAILBOX.into()),
            Err(r) => Err(r.text),
            Ok(_) => Ok(()),
        }
    }

    /// All mail folders, those inside others too, by name.
    async fn mail_folders(&self) -> Result<Vec<MailFolder>, String> {
        let query = [("$select", "id,displayName,childFolderCount"), ("$top", "100")];
        let mut todo = VecDeque::from([(String::new(), self.mail_url(&["mailFolders"], &query)?)]);
        let mut folders = Vec::new();
        while let Some((above, url)) = todo.pop_front() {
            let page = self.mail_json(&url).await?.map_err(|r| r.text)?;
            for f in page["value"].as_array().into_iter().flatten() {
                let (Some(id), Some(name)) = (f["id"].as_str(), f["displayName"].as_str()) else { continue };
                let name = format!("{above}{name}");
                if f["childFolderCount"].as_u64().unwrap_or(0) > 0 {
                    todo.push_back((format!("{name} / "), self.mail_url(&["mailFolders", id, "childFolders"], &query)?));
                }
                folders.push(MailFolder { id: id.to_string(), name });
            }
            if let Some(next) = self.next_page(&page) {
                todo.push_back((above, next));
            }
        }
        folders.sort_by_key(|f| f.name.to_lowercase());
        Ok(folders)
    }

    /// Messages with PDFs in any of `folders` received since `after` (ISO, UTC), without those in
    /// `skip`; in each folder the oldest first.
    async fn mail_with_pdfs(&self, folders: &[MailFolder], after: &str, skip: &HashSet<String>) -> Result<Listing, String> {
        let mut found = Listing { messages: Vec::new(), truncated: false, missing: Vec::new() };
        // What is ordered by must also come first in the filter.
        let filter = format!("receivedDateTime ge {after} and hasAttachments eq true");
        let query = [
            ("$filter", filter.as_str()), ("$orderby", "receivedDateTime"), ("$select", "id,subject,from,receivedDateTime"), ("$top", "50"),
            ("$expand", "attachments($select=id,name,contentType,size,isInline)"),
        ];
        for folder in folders {
            let path = ["mailFolders", folder.id.as_str(), "messages"];
            let mut url = self.mail_url(&path, &query)?;
            let mut expanded = true;
            loop {
                let page = match self.mail_json(&url).await? {
                    Ok(page) => page,
                    Err(r) if r.status == StatusCode::NOT_FOUND => {
                        found.missing.push(folder.name.clone());
                        break;
                    }
                    // Without the attachments in the list, they are asked for message by message.
                    Err(r) if r.status == StatusCode::BAD_REQUEST && expanded => {
                        expanded = false;
                        url = self.mail_url(&path, &query[..4])?;
                        continue;
                    }
                    Err(r) => return Err(r.text),
                };
                for m in page["value"].as_array().into_iter().flatten() {
                    let Some(id) = m["id"].as_str().filter(|id| !skip.contains(*id)) else { continue };
                    let pdfs = if m["attachments"].is_array() {
                        pdfs(&m["attachments"])
                    } else {
                        let list = self.mail_url(&["messages", id, "attachments"], &[("$select", "id,name,contentType,size,isInline")])?;
                        match self.mail_json(&list).await? {
                            Ok(list) => pdfs(&list["value"]),
                            // Deleted in the meantime.
                            Err(r) if r.status == StatusCode::NOT_FOUND => continue,
                            Err(r) => return Err(r.text),
                        }
                    };
                    if pdfs.is_empty() {
                        continue;
                    }
                    if found.messages.len() == MAX_MESSAGES {
                        found.truncated = true;
                        return Ok(found);
                    }
                    found.messages.push(Found {
                        id: id.to_string(),
                        received_ms: m["receivedDateTime"].as_str().and_then(millis).unwrap_or(0),
                        from: sender(m),
                        subject: m["subject"].as_str().map(str::to_string),
                        pdfs,
                    });
                }
                match self.next_page(&page) {
                    Some(next) => url = next,
                    None => break,
                }
            }
        }
        Ok(found)
    }

    async fn mail_attachment(&self, message: &str, attachment: &str) -> Result<Vec<u8>, String> {
        let res = self.mail_get(&self.mail_url(&["messages", message, "attachments", attachment, "$value"], &[])?).await?.map_err(|r| r.text)?;
        Ok(res.bytes().await.map_err(|e| e.to_string())?.to_vec())
    }
}

/// Where the PDF number `i` of a message is saved. Ids are long, and differ also in upper and
/// lower case, which file names on Windows do not: the start of their hash stands for them.
fn file_of(message: &Found, i: usize) -> String {
    let id = &sha256_hex(message.id.as_bytes())[..16];
    format!("{BILLS_DIR}/{}/{id}-{i}-{}", year_of(message.received_ms), safe_file_name(&message.pdfs[i].name, "pdf"))
}

/// The account in the place that the web view names.
fn slot(id: &str) -> Result<&'static Account, String> {
    OUTLOOK.iter().find(|a| a.id == id).ok_or_else(|| "Outlook.com nije povezan.".to_string())
}

/// The connected accounts (e-mails) with their places.
async fn connected(app: &AppHandle) -> Result<Vec<(&'static Account, String)>, String> {
    let mut accounts = Vec::new();
    for account in &OUTLOOK {
        accounts.extend(account.current(app).await?.map(|email| (account, email)));
    }
    Ok(accounts)
}

#[tauri::command]
pub async fn outlook_accounts(app: AppHandle) -> Result<Vec<MailAccount>, String> {
    Ok(connected(&app).await?.into_iter().map(|(a, email)| MailAccount { id: a.id.into(), email: Some(email) }).collect())
}

/// Signs in on Microsoft's page in the browser: `id` again, or another account without it. An
/// account without a mailbox is not kept.
#[tauri::command]
pub async fn outlook_connect(app: AppHandle, id: Option<String>) -> Result<MailAccount, String> {
    let accounts = connected(&app).await?;
    let (place, expected) = match &id {
        Some(id) => {
            let place = slot(id)?;
            (place, accounts.iter().find(|(a, _)| a.id == place.id).map(|(_, email)| email.clone()))
        }
        None => {
            let free = OUTLOOK.iter().find(|a| accounts.iter().all(|(used, _)| used.id != a.id));
            (free.ok_or_else(|| format!("Povezati se može najviše {} Outlook.com računa.", OUTLOOK.len()))?, None)
        }
    };
    let (json, email) = authorize(place, &app, expected.as_deref()).await?;
    if let Some(e) = expected.as_ref().filter(|e| !e.eq_ignore_ascii_case(&email)) {
        return Err(format!("Prijavi se istim računom: {e}"));
    }
    // An account that is already connected is signed in again where it is.
    let known = accounts.iter().find(|(_, e)| e.eq_ignore_ascii_case(&email)).map(|(a, _)| *a);
    let account = known.unwrap_or(place);
    let email = account.finish(&app, &json, email, None).await?;
    match Graph::new(Auth::Outlook(&app, account))?.check_mailbox().await {
        Err(e) if e == NO_MAILBOX && known.is_none() => {
            account.sign_out(&app).await?;
            Err(e)
        }
        // Another trouble (no connection just now) shows again when the folders are read.
        _ => Ok(MailAccount { id: account.id.into(), email: Some(email) }),
    }
}

#[tauri::command]
pub fn outlook_cancel_connect() {
    OUTLOOK.iter().for_each(Account::cancel);
}

/// Forgets the sign-in on this computer. Microsoft has no way to withdraw the permission from
/// here: the user does that in the Microsoft account.
#[tauri::command]
pub async fn outlook_disconnect(app: AppHandle, id: String) -> Result<(), String> {
    slot(&id)?.sign_out(&app).await
}

/// The mailbox's folders, for choosing the ones that hold bills.
#[tauri::command]
pub async fn outlook_folders(app: AppHandle, id: String) -> Result<Vec<MailFolder>, String> {
    Graph::new(Auth::Outlook(&app, slot(&id)?))?.mail_folders().await
}

/// Finds messages of the account `id` with PDF attachments in any of `folders` received since `after` (ISO, UTC),
/// skipping the message ids in `skip`, and saves their PDFs in bills/ next to `db_path`.
#[tauri::command]
pub async fn outlook_scan(
    app: AppHandle, instances: tauri::State<'_, tauri_plugin_sql::DbInstances>, id: String, folders: Vec<MailFolder>, after: String,
    db_path: String, skip: Vec<String>,
) -> Result<ScanResult, String> {
    let root = db_folder(&db_path)?;
    if folders.is_empty() {
        return Err("Dodaj barem jednu Outlook.com mapu u Postavkama.".into());
    }
    if !after.chars().all(|c| c.is_ascii_digit() || "-:.TZ".contains(c)) || millis(&after).is_none() {
        return Err("Neispravan datum.".into());
    }
    let skip = skip.iter().filter_map(|id| id.strip_prefix(ID_PREFIX)).map(str::to_string).collect();
    let graph = Graph::new(Auth::Outlook(&app, slot(&id)?))?;
    let found = graph.mail_with_pdfs(&folders, &after, &skip).await?;
    let mut messages = Vec::new();
    for m in found.messages {
        let mut pdfs = Vec::new();
        for (i, pdf) in m.pdfs.iter().enumerate() {
            pdfs.push(save_pdf(&instances, &db_path, &root, &file_of(&m, i), pdf.name.clone(), graph.mail_attachment(&m.id, &pdf.id)).await?);
        }
        messages.push(ScannedMessage {
            message_id: format!("{ID_PREFIX}{}", m.id), received_ms: m.received_ms, from: m.from, subject: m.subject, pdfs,
        });
    }
    Ok(ScanResult { messages, truncated: found.truncated, missing_folders: found.missing })
}

#[cfg(test)]
#[path = "outlook_tests.rs"]
mod tests;
