//! Text of a bill photo, read on this computer (docs/05-pametni-racuni.md): a photo has no text
//! layer like a PDF, so the due date and the fallback without a barcode need OCR. Windows has
//! its own (Windows.Media.Ocr), offline, with Croatian when that language is installed; other
//! systems get no text for now (the barcode is still read in the web view).

use crate::bills::bill_file;

/// The lines of text in a saved bill photo (bills/…), top to bottom, joined with "\n"; None
/// when this system has no OCR.
#[tauri::command]
pub async fn bill_ocr(db_path: String, path: String) -> Result<Option<String>, String> {
    let file = bill_file(&db_path, &path)?;
    if !file.is_file() {
        return Err("Datoteka računa ne postoji.".into());
    }
    tauri::async_runtime::spawn_blocking(move || recognize(&file))
        .await
        .map_err(|e| e.to_string())?
}

/// The text of a receipt photo the web view picked (docs/06-ai-racuni.md): its bytes are the raw
/// request body, so no path leaves the web view. They pass through a temporary file that is
/// deleted right after reading. None when this system has no OCR.
#[tauri::command]
pub async fn receipt_ocr(request: tauri::ipc::Request<'_>) -> Result<Option<String>, String> {
    // No OCR here: answer that before looking at the body, which Android's IPC does not send raw.
    if !cfg!(windows) {
        return Ok(None);
    }
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Slika se ne može otvoriti.".into());
    };
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let file = std::env::temp_dir().join(format!("money-receipt-{}-{nanos}.img", std::process::id()));
        struct Remove<'a>(&'a std::path::Path);
        impl Drop for Remove<'_> {
            fn drop(&mut self) {
                let _ = std::fs::remove_file(self.0);
            }
        }
        std::fs::write(&file, &bytes).map_err(|e| e.to_string())?;
        let _remove = Remove(&file);
        recognize(&file)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn recognize(file: &std::path::Path) -> Result<Option<String>, String> {
    use windows::core::HSTRING;
    use windows::Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapRotation, BitmapTransform, ColorManagementMode,
        ExifOrientationMode,
    };
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::{FileAccessMode, StorageFile};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    let err = |e: windows::core::Error| e.message().to_string();
    // A pool thread: join the multithreaded apartment (again is harmless).
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let Some(engine) = engine() else { return Ok(None) };

    let path = std::path::absolute(file).map_err(|e| e.to_string())?;
    let storage = StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str())).map_err(err)?.join().map_err(err)?;
    let stream = storage.OpenAsync(FileAccessMode::Read).map_err(err)?.join().map_err(err)?;
    let decoder = BitmapDecoder::CreateAsync(&stream).map_err(|_| "Slika se ne može otvoriti.".to_string())?.join()
        .map_err(|_| "Slika se ne može otvoriti.".to_string())?;

    // Upright as the camera meant it, and no larger than the engine takes.
    let max = OcrEngine::MaxImageDimension().map_err(err)?;
    let (w, h) = (decoder.OrientedPixelWidth().map_err(err)?, decoder.OrientedPixelHeight().map_err(err)?);
    let (pw, ph) = (decoder.PixelWidth().map_err(err)?, decoder.PixelHeight().map_err(err)?);
    let scale = (f64::from(max) / f64::from(w.max(h))).min(1.0);

    // A slip is often photographed across the phone, and Windows OCR reads only (nearly) level
    // text: each quarter turn is read, and the one with the most letters and digits wins.
    let mut best: Option<(usize, Vec<String>)> = None;
    for rotation in [BitmapRotation::None, BitmapRotation::Clockwise90Degrees, BitmapRotation::Clockwise270Degrees, BitmapRotation::Clockwise180Degrees] {
        let transform = BitmapTransform::new().map_err(err)?;
        if scale < 1.0 {
            transform.SetScaledWidth(((f64::from(pw) * scale) as u32).max(1)).map_err(err)?;
            transform.SetScaledHeight(((f64::from(ph) * scale) as u32).max(1)).map_err(err)?;
        }
        transform.SetRotation(rotation).map_err(err)?;
        let bitmap = decoder
            .GetSoftwareBitmapTransformedAsync(
                BitmapPixelFormat::Bgra8,
                BitmapAlphaMode::Premultiplied,
                &transform,
                ExifOrientationMode::RespectExifOrientation,
                ColorManagementMode::DoNotColorManage,
            )
            .map_err(err)?
            .join()
            .map_err(err)?;
        let result = engine.RecognizeAsync(&bitmap).map_err(err)?.join().map_err(err)?;
        let mut lines = Vec::new();
        for line in result.Lines().map_err(err)? {
            let text = line.Text().map_err(err)?.to_string();
            if !text.trim().is_empty() {
                lines.push(text);
            }
        }
        let score = lines.iter().flat_map(|l| l.chars()).filter(|c| c.is_alphanumeric()).count();
        if best.as_ref().is_none_or(|(s, _)| score > *s) {
            best = Some((score, lines));
        }
    }
    Ok(Some(best.map(|(_, lines)| lines.join("\n")).unwrap_or_default()))
}

/// Croatian when installed (č, ć, đ, š, ž), else the user's languages, else English.
#[cfg(windows)]
fn engine() -> Option<windows::Media::Ocr::OcrEngine> {
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Media::Ocr::OcrEngine;

    for tag in ["hr-HR", "hr"] {
        if let Ok(lang) = Language::CreateLanguage(&HSTRING::from(tag)) {
            if OcrEngine::IsLanguageSupported(&lang).unwrap_or(false) {
                if let Ok(engine) = OcrEngine::TryCreateFromLanguage(&lang) {
                    return Some(engine);
                }
            }
        }
    }
    if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
        return Some(engine);
    }
    Language::CreateLanguage(&HSTRING::from("en-US")).ok().and_then(|l| OcrEngine::TryCreateFromLanguage(&l).ok())
}

#[cfg(not(windows))]
fn recognize(_file: &std::path::Path) -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(all(test, windows))]
mod tests {
    /// Run by hand: MONEY_OCR_IMAGE=<photo> cargo test --lib ocr -- --ignored --nocapture
    #[test]
    #[ignore]
    fn reads_a_photo() {
        let path = std::env::var("MONEY_OCR_IMAGE").expect("MONEY_OCR_IMAGE");
        let text = super::recognize(std::path::Path::new(&path)).unwrap().expect("OCR on Windows");
        println!("{text}");
        assert!(!text.is_empty());
    }
}
