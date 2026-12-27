//! Bill files kept in `bills/` next to the database: PDFs from mail (src/mail.rs) and PDFs or
//! photos added by hand. The web view reads them back only through `bill_pdf`, which serves files
//! under that folder and nothing else. With a protected database the files are sealed
//! (src/files.rs). Compiled on every platform; mail itself is desktop only.

use crate::crypt::sha256_hex;
use crate::files::FileKeys;
use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use tauri::State;
use tauri_plugin_sql::DbInstances;

pub(crate) const BILLS_DIR: &str = "bills";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedPdf {
    pub(crate) file_name: String,
    /// Relative to the database folder, with "/" separators, e.g. bills/2026/<id>-racun.pdf.
    pub(crate) path: String,
    pub(crate) sha256: String,
    pub(crate) size: u64,
}

/// A file name safe on every system, ending in `.ext` (lower case, as given).
pub(crate) fn safe_file_name(name: &str, ext: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
        .collect();
    if !s.to_lowercase().ends_with(&format!(".{ext}")) {
        s.push('.');
        s.push_str(ext);
    }
    let keep = s.len().saturating_sub(80);
    s[keep..].to_string()
}

/// Calendar year (UTC) of a time in milliseconds since 1970.
pub(crate) fn year_of(ms: i64) -> i64 {
    // Days to civil date (H. Hinnant's algorithm); only the year is needed.
    let z = ms.div_euclid(86_400_000) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    yoe + era * 400 + i64::from(month <= 2)
}

/// The folder of the database file, which must exist.
pub(crate) fn db_folder(db_path: &str) -> Result<PathBuf, String> {
    let p = Path::new(db_path);
    let is_db = p.extension().is_some_and(|e| e.eq_ignore_ascii_case("db"));
    match p.parent() {
        Some(dir) if is_db && p.is_file() => Ok(dir.to_path_buf()),
        _ => Err("Neispravna putanja baze.".into()),
    }
}

/// Bill files kept in bills/: PDFs, and photos of paper bills as phone cameras save them.
const BILL_EXTENSIONS: &[&str] = &["pdf", "jpg", "jpeg", "png", "webp"];

const NOT_A_BILL: &str = "Nije PDF ni fotografija (JPG, PNG, WebP).";
const HEIC: &str = "HEIC fotografije nisu podržane: spremi ih kao JPG.";

/// The kind of a bill file by its extension (lower case), when it is one the app reads.
fn bill_extension(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    BILL_EXTENSIONS.contains(&ext.as_str()).then_some(ext)
}

/// Whether `bytes` start like a file of that kind, so a renamed file is not taken for a bill.
fn has_signature(ext: &str, bytes: &[u8]) -> bool {
    match ext {
        "pdf" => bytes.starts_with(b"%PDF"),
        "jpg" | "jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

/// The kind of a bill file by how it starts, for a file without a usable name.
fn kind_of(bytes: &[u8]) -> Option<&'static str> {
    ["pdf", "jpg", "png", "webp"].into_iter().find(|ext| has_signature(ext, bytes))
}

/// Whether `bytes` are a HEIC/HEIF photo (an ISO media file of one of these brands).
fn is_heic(bytes: &[u8]) -> bool {
    bytes.len() >= 12 && &bytes[4..8] == b"ftyp" && [&b"heic"[..], b"heix", b"heif", b"hevc", b"mif1", b"msf1"].contains(&&bytes[8..12])
}

/// A saved bill file: `rel` must be a plain path below bills/ (no "..", no absolute path).
pub(crate) fn bill_file(db_path: &str, rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel);
    let mut components = rel_path.components();
    let under_bills = components.next() == Some(Component::Normal(BILLS_DIR.as_ref()));
    let plain = rel_path.components().all(|c| matches!(c, Component::Normal(_)));
    if !under_bills || !plain || bill_extension(rel_path).is_none() {
        return Err("Neispravna putanja računa.".into());
    }
    Ok(db_folder(db_path)?.join(rel_path))
}

/// The bytes of a saved bill file, PDF or photo (an ArrayBuffer in the web view).
#[tauri::command]
pub async fn bill_pdf(instances: State<'_, DbInstances>, db_path: String, path: String) -> Result<tauri::ipc::Response, String> {
    let file = bill_file(&db_path, &path)?;
    Ok(tauri::ipc::Response::new(FileKeys::of(&instances, &db_path).await?.read(&file)?))
}

/// Opens a saved bill file in the system's viewer for it (desktop: no `open` crate on mobile). A
/// sealed file opens as a readable copy in the temp folder, removed when the app closes.
#[cfg(desktop)]
#[tauri::command]
pub async fn bill_open(instances: State<'_, DbInstances>, db_path: String, path: String) -> Result<(), String> {
    let file = bill_file(&db_path, &path)?;
    if !file.is_file() {
        return Err("Datoteka računa ne postoji.".into());
    }
    if !crate::vault::is_encrypted(&db_path)? {
        return open::that_detached(&file).map_err(|e| e.to_string());
    }
    let bytes = FileKeys::of(&instances, &db_path).await?.read(&file)?;
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let copy = crate::files::TempCopy::new(&crate::files::view_dir(), &name, &bytes)?;
    open::that_detached(&copy.0).map_err(|e| e.to_string())?;
    std::mem::forget(copy);
    Ok(())
}

// ---------- Bills added by hand (drag and drop, file dialog): PDFs and photos ----------

/// Largest file taken; bills and phone photos are far smaller.
pub(crate) const MAX_IMPORT_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedFile {
    file_name: String,
    /** The saved copy (a PDF or a photo), when the file was taken. */
    pdf: Option<ScannedPdf>,
    /** When the file was last modified (ms since 1970): the bill's "received" date. */
    modified_ms: i64,
    error: Option<String>,
}

/// Copies bill files the user dropped or picked (PDFs, JPG/PNG/WebP photos) into bills/ next to
/// `db_path` (once per content), so they are read like bills from mail. Only real files of those
/// kinds (by name and signature) up to 25 MB; each file gets its own result, so one bad file does
/// not stop the others.
#[tauri::command]
pub async fn bill_import(instances: State<'_, DbInstances>, db_path: String, paths: Vec<String>) -> Result<Vec<ImportedFile>, String> {
    import_all(&FileKeys::of(&instances, &db_path).await?, &db_path, &paths)
}

fn import_all(keys: &FileKeys, db_path: &str, paths: &[String]) -> Result<Vec<ImportedFile>, String> {
    let root = db_folder(db_path)?;
    Ok(paths.iter().map(|p| import_one(keys, &root, Path::new(p))).collect())
}

/// A bill picked on a phone or tablet, where the web view reads the file: its content as base64
/// (Android's IPC sends no raw bytes). The system's file dialog gives no path there, and on Android
/// often no real name either ("image:1000038051"), so the kind comes from the content.
#[tauri::command]
pub async fn bill_import_data(
    instances: State<'_, DbInstances>, db_path: String, file_name: String, modified_ms: i64, data: String,
) -> Result<ImportedFile, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| "Datoteka se ne može pročitati.".to_string())?;
    let root = db_folder(&db_path)?;
    Ok(import_bytes(&FileKeys::of(&instances, &db_path).await?, &root, file_name, modified_ms, bytes))
}

fn failed(file_name: &str, error: &str) -> ImportedFile {
    ImportedFile { file_name: file_name.to_string(), pdf: None, modified_ms: 0, error: Some(error.to_string()) }
}

fn import_bytes(keys: &FileKeys, root: &Path, file_name: String, modified_ms: i64, bytes: Vec<u8>) -> ImportedFile {
    if bytes.len() as u64 > MAX_IMPORT_BYTES {
        return failed(&file_name, "Datoteka je veća od 25 MB.");
    }
    match kind_of(&bytes) {
        Some(ext) => save_import(keys, root, file_name, ext, modified_ms, bytes),
        None => failed(&file_name, if is_heic(&bytes) { HEIC } else { NOT_A_BILL }),
    }
}

fn import_one(keys: &FileKeys, root: &Path, source: &Path) -> ImportedFile {
    let file_name = source.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let fail = |error: &str| failed(&file_name, error);
    let lower = file_name.to_lowercase();
    if lower.ends_with(".heic") || lower.ends_with(".heif") {
        return fail(HEIC);
    }
    let Some(ext) = bill_extension(source) else { return fail(NOT_A_BILL) };
    let Ok(meta) = std::fs::metadata(source) else { return fail("Datoteka se ne može otvoriti.") };
    if !meta.is_file() {
        return fail("Nije datoteka.");
    }
    if meta.len() > MAX_IMPORT_BYTES {
        return fail("Datoteka je veća od 25 MB.");
    }
    let Ok(bytes) = std::fs::read(source) else { return fail("Datoteka se ne može pročitati.") };
    if !has_signature(&ext, &bytes) {
        return fail(if ext == "pdf" { "Nije PDF." } else { "Nije ispravna slika." });
    }
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    save_import(keys, root, file_name, &ext, modified_ms, bytes)
}

/// Saves a checked bill file of the kind `ext` in bills/, once per content.
fn save_import(keys: &FileKeys, root: &Path, file_name: String, ext: &str, modified_ms: i64, bytes: Vec<u8>) -> ImportedFile {
    let (sha256, size) = (sha256_hex(&bytes), bytes.len() as u64);
    let rel = keys.place(root, &format!("{BILLS_DIR}/{}/file-{}-{}", year_of(modified_ms), &sha256[..12], safe_file_name(&file_name, ext)));
    let full = root.join(&rel);
    if !full.is_file() {
        if let Err(e) = keys.write(&full, bytes) {
            return failed(&file_name, &e);
        }
    }
    ImportedFile {
        file_name: file_name.clone(),
        pdf: Some(ScannedPdf { file_name, path: rel, sha256, size }),
        modified_ms,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn years() {
        assert_eq!(year_of(0), 1970);
        assert_eq!(year_of(1_798_675_200_000), 2026); // 2026-12-31
        assert_eq!(year_of(1_798_761_600_000), 2027); // 2027-01-01
        assert_eq!(year_of(951_782_400_000), 2000); // 2000-02-29
    }

    #[test]
    fn file_names() {
        assert_eq!(safe_file_name("Račun 11/2026.pdf", "pdf"), "Ra_un_11_2026.pdf");
        assert_eq!(safe_file_name("uplatnica", "pdf"), "uplatnica.pdf");
        assert_eq!(safe_file_name("IMG_2041.JPG", "jpg"), "IMG_2041.JPG");
        assert!(safe_file_name(&"a".repeat(200), "pdf").len() <= 80);
    }

    #[test]
    fn bill_paths_stay_under_bills() {
        let dir = std::env::temp_dir().join(format!("money-bills-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("x.db");
        std::fs::write(&db, b"").unwrap();
        let db = db.to_string_lossy().to_string();
        assert!(bill_file(&db, "bills/2026/a.pdf").is_ok());
        for bad in ["bills/../x.db", "../bills/a.pdf", "other/a.pdf", "bills/2026/a.exe", "/bills/a.pdf", "C:/bills/a.pdf"] {
            assert!(bill_file(&db, bad).is_err(), "{bad}");
        }
        assert!(bill_file(&dir.join("nope.db").to_string_lossy(), "bills/a.pdf").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn imports_what_a_phone_picks() {
        let dir = std::env::temp_dir().join(format!("money-import-data-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let import = |name: &str, bytes: &[u8]| import_bytes(&FileKeys::default(), &dir, name.to_string(), 1_798_675_200_000, bytes.to_vec());
        // Android's name of a photo has no extension.
        let photo = import("image:1000038051", &[0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10]).pdf.expect("the photo is taken");
        assert!(photo.path.starts_with("bills/2026/") && photo.path.ends_with("-image_1000038051.jpg"), "{}", photo.path);
        assert!(dir.join(&photo.path).is_file() && bill_extension(Path::new(&photo.path)).is_some());
        assert!(import("Račun.pdf", b"%PDF-1.7 test").pdf.unwrap().path.ends_with("-Ra_un.pdf"));
        // The content decides, not the name.
        assert!(import("racun.pdf", b"\x89PNG\r\n\x1a\n").pdf.unwrap().path.ends_with("-racun.pdf.png"));
        assert_eq!(import("racun.pdf", b"text").error.as_deref(), Some(NOT_A_BILL));
        assert_eq!(import("image:7", b"\0\0\0\x18ftypheic").error.as_deref(), Some(HEIC));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn imports_only_pdfs_and_photos_into_bills() {
        let dir = std::env::temp_dir().join(format!("money-import-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("x.db");
        std::fs::write(&db, b"").unwrap();
        let good = dir.join("Račun HEP.pdf");
        std::fs::write(&good, b"%PDF-1.7 test").unwrap();
        let fake = dir.join("fake.pdf");
        std::fs::write(&fake, b"not a pdf").unwrap();
        let other = dir.join("notes.txt");
        std::fs::write(&other, b"%PDF").unwrap();
        let photo = dir.join("IMG_2041.JPG");
        std::fs::write(&photo, [0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10]).unwrap();
        let png = dir.join("uplatnica.png");
        std::fs::write(&png, b"%PDF fake").unwrap();
        let heic = dir.join("IMG_2042.HEIC");
        std::fs::write(&heic, b"....ftypheic").unwrap();
        let paths = [&good, &fake, &other, &dir.join("missing.pdf"), &photo, &png, &heic]
            .map(|p| p.to_string_lossy().to_string())
            .to_vec();
        let out = import_all(&FileKeys::default(), &db.to_string_lossy(), &paths).unwrap();
        let pdf = out[0].pdf.as_ref().expect("the real PDF is taken");
        assert!(pdf.path.starts_with("bills/") && pdf.path.ends_with("-Ra_un_HEP.pdf"), "{}", pdf.path);
        assert!(dir.join(&pdf.path).is_file());
        assert_eq!(out[1].error.as_deref(), Some("Nije PDF."));
        assert_eq!(out[2].error.as_deref(), Some("Nije PDF ni fotografija (JPG, PNG, WebP)."));
        assert_eq!(out[3].error.as_deref(), Some("Datoteka se ne može otvoriti."));
        let jpg = out[4].pdf.as_ref().expect("the photo is taken");
        assert!(jpg.path.ends_with("-IMG_2041.JPG"), "{}", jpg.path);
        assert!(bill_file(&db.to_string_lossy(), &jpg.path).is_ok());
        assert_eq!(out[5].error.as_deref(), Some("Nije ispravna slika."));
        assert_eq!(out[6].error.as_deref(), Some("HEIC fotografije nisu podržane: spremi ih kao JPG."));
        // The same content again is stored once.
        let again = import_all(&FileKeys::default(), &db.to_string_lossy(), &[good.to_string_lossy().to_string()]).unwrap();
        assert_eq!(again[0].pdf.as_ref().unwrap().path, pdf.path);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
