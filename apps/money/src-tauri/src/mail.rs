//! What bills from mail have in common, whichever mailbox they come from: Gmail (gmail.rs) or
//! Outlook.com (outlook.rs). A scan finds the mails with PDFs and saves these in bills/ next to
//! the database; the web view then reads them, and gives back those that are not bills to delete.

use crate::bills::{bill_file, ScannedPdf};
use crate::crypt::sha256_hex;
use crate::files::FileKeys;
use serde::Serialize;
use std::path::Path;
use tauri_plugin_sql::DbInstances;

/// Messages per scan; a first scan of a long-used label or folder stops here (`truncated`).
pub const MAX_MESSAGES: usize = 200;

/// A connected account, of the several each provider can have.
#[derive(Serialize)]
pub struct MailAccount {
    /// Its place on this computer ("gmail", "gmail-2"); another account can take it later.
    pub id: String,
    pub email: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailPdf {
    #[serde(flatten)]
    pub pdf: ScannedPdf,
    /// Saved by this scan; false when the file was already here.
    pub fresh: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedMessage {
    pub message_id: String,
    /// When the mailbox received the message, milliseconds since 1970 (UTC).
    pub received_ms: i64,
    pub from: Option<String>,
    pub subject: Option<String>,
    pub pdfs: Vec<MailPdf>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub messages: Vec<ScannedMessage>,
    /// More messages matched than one scan takes; scan again without these to continue.
    pub truncated: bool,
    /// Labels or folders from the settings that the mailbox does not have (renamed or deleted there).
    pub missing_folders: Vec<String>,
}

/// Saves one PDF of a mail as `rel` below `root`, the database's folder, or takes the file that is
/// already there. `download` runs only when it is needed.
pub async fn save_pdf(
    instances: &DbInstances, db_path: &str, root: &Path, rel: &str, file_name: String, download: impl Future<Output = Result<Vec<u8>, String>>,
) -> Result<MailPdf, String> {
    let keys = FileKeys::of(instances, db_path).await?;
    let path = keys.place(root, rel);
    let full = root.join(&path);
    let fresh = !full.is_file();
    let bytes = if fresh {
        let bytes = download.await?;
        // The keys are read for each file: the password may change during a long scan.
        FileKeys::of(instances, db_path).await?.write(&full, bytes.clone())?;
        bytes
    } else {
        keys.read(&full)?
    };
    Ok(MailPdf { pdf: ScannedPdf { file_name, path, sha256: sha256_hex(&bytes), size: bytes.len() as u64 }, fresh })
}

/// Deletes PDFs a scan has just saved that turned out not to be bills. The web view asks only for
/// `fresh` ones that nothing in the database refers to.
#[tauri::command]
pub fn mail_discard(db_path: String, paths: Vec<String>) -> Result<(), String> {
    for path in paths {
        match std::fs::remove_file(bill_file(&db_path, &path)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deletes_only_bill_files() {
        let dir = std::env::temp_dir().join(format!("money-discard-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("bills/2026")).unwrap();
        for f in ["x.db", "other.pdf", "bills/2026/terms.pdf", "bills/2026/bill.pdf"] {
            std::fs::write(dir.join(f), b"%PDF").unwrap();
        }
        let db = dir.join("x.db").to_string_lossy().to_string();
        mail_discard(db.clone(), vec!["bills/2026/terms.pdf".into(), "bills/2026/gone.pdf".into()]).unwrap();
        assert!(!dir.join("bills/2026/terms.pdf").exists() && dir.join("bills/2026/bill.pdf").exists());
        for bad in ["bills/../other.pdf", "other.pdf", "x.db"] {
            assert!(mail_discard(db.clone(), vec![bad.into()]).is_err(), "{bad}");
        }
        assert!(dir.join("other.pdf").exists() && dir.join("x.db").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_saved_pdf_is_flat_for_the_web_view() {
        let pdf = ScannedPdf { file_name: "a.pdf".into(), path: "bills/2026/a.pdf".into(), sha256: "00".into(), size: 4 };
        let json = serde_json::to_value(MailPdf { pdf, fresh: true }).unwrap();
        assert_eq!(json, serde_json::json!({ "fileName": "a.pdf", "path": "bills/2026/a.pdf", "sha256": "00", "size": 4, "fresh": true }));
    }
}
