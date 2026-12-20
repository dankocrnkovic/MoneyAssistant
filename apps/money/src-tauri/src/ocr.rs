//! Text of a bill photo, read on this computer (docs/05-pametni-racuni.md): a photo has no text
//! layer like a PDF, so the due date and the fallback without a barcode need OCR. Windows has
//! its own (Windows.Media.Ocr), offline, with Croatian when that language is installed; macOS
//! has Vision (docs/08-macos.md). Other systems get no text for now (the barcode is still read
//! in the web view).

use crate::gmail::bill_file;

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

/// Vision (macOS 10.15+), offline. Croatian when this macOS has it, else the closest Latin
/// languages it has (č, ć, š, ž), with language correction off so shop names and codes stay as
/// printed. Like on Windows, each quarter turn is read and the one with the most letters and
/// digits wins, so the EXIF orientation of the photo does not matter.
#[cfg(target_os = "macos")]
fn recognize(file: &std::path::Path) -> Result<Option<String>, String> {
    use objc2::AnyThread;
    use objc2::rc::{Retained, autoreleasepool};
    use objc2_foundation::{NSArray, NSData, NSDictionary, NSString};
    use objc2_image_io::CGImagePropertyOrientation;
    use objc2_vision::{VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel};

    let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
    autoreleasepool(|_| {
        let data = NSData::with_bytes(&bytes);
        let request = VNRecognizeTextRequest::new();
        request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
        request.setUsesLanguageCorrection(false);
        let supported: Vec<String> = unsafe { request.supportedRecognitionLanguagesAndReturnError() }
            .map(|list| list.iter().map(|s| s.to_string()).collect())
            .unwrap_or_default();
        let languages: Vec<Retained<NSString>> =
            vision_languages(&supported).into_iter().map(NSString::from_str).collect();
        if !languages.is_empty() {
            request.setRecognitionLanguages(&NSArray::from_retained_slice(&languages));
        }
        let as_request: &VNRequest = &request;
        let requests = NSArray::from_slice(&[as_request]);
        let options = NSDictionary::new();

        let mut best: Option<(usize, Vec<String>)> = None;
        for orientation in [
            CGImagePropertyOrientation::Up,
            CGImagePropertyOrientation::Right,
            CGImagePropertyOrientation::Left,
            CGImagePropertyOrientation::Down,
        ] {
            // The orientation given here wins over the photo's own (EXIF).
            let handler = unsafe {
                VNImageRequestHandler::initWithData_orientation_options(VNImageRequestHandler::alloc(), &data, orientation, &options)
            };
            handler
                .performRequests_error(&requests)
                .map_err(|_| "Slika se ne može otvoriti.".to_string())?;
            let mut boxes = Vec::new();
            if let Some(results) = request.results() {
                for observation in results.iter() {
                    let Some(top) = observation.topCandidates(1).firstObject() else { continue };
                    let text = top.string().to_string();
                    if text.trim().is_empty() {
                        continue;
                    }
                    let r = unsafe { observation.boundingBox() };
                    boxes.push(TextBox { x: r.origin.x, y: r.origin.y, height: r.size.height, text });
                }
            }
            let lines = rows(boxes);
            let score = lines.iter().flat_map(|l| l.chars()).filter(|c| c.is_alphanumeric()).count();
            if best.as_ref().is_none_or(|(s, _)| score > *s) {
                best = Some((score, lines));
            }
        }
        Ok(Some(best.map(|(_, lines)| lines.join("\n")).unwrap_or_default()))
    })
}

/// The languages Vision is asked for, best first: Croatian, then Latin languages with the same
/// letters, then English. Only those this macOS supports (`supported`).
#[cfg(any(target_os = "macos", test))]
fn vision_languages(supported: &[String]) -> Vec<&'static str> {
    const PREFERRED: [&str; 8] = ["hr-HR", "sl-SI", "cs-CZ", "sk-SK", "pl-PL", "de-DE", "it-IT", "en-US"];
    PREFERRED.into_iter().filter(|p| supported.iter().any(|s| s == p)).collect()
}

/// A piece of text Vision found, in its normalized coordinates (origin at the bottom left).
#[cfg(any(target_os = "macos", test))]
struct TextBox {
    x: f64,
    y: f64,
    height: f64,
    text: String,
}

/// Vision gives each run of words on its own, so an item and its price on the far right of a
/// receipt come apart. Boxes whose middles are within half a line of each other make one row
/// (left to right, joined with a space), and the rows go top to bottom, as Windows gives lines.
#[cfg(any(target_os = "macos", test))]
fn rows(mut boxes: Vec<TextBox>) -> Vec<String> {
    boxes.sort_by(|a, b| (b.y + b.height / 2.0).total_cmp(&(a.y + a.height / 2.0)));
    let mut rows: Vec<(f64, f64, Vec<(f64, String)>)> = Vec::new(); // (middle, height, pieces)
    for b in boxes {
        let middle = b.y + b.height / 2.0;
        match rows.last_mut() {
            Some((m, h, pieces)) if (*m - middle).abs() < h.min(b.height) / 2.0 => pieces.push((b.x, b.text)),
            _ => rows.push((middle, b.height, vec![(b.x, b.text)])),
        }
    }
    rows.into_iter()
        .map(|(_, _, mut pieces)| {
            pieces.sort_by(|a, b| a.0.total_cmp(&b.0));
            pieces.into_iter().map(|(_, t)| t).collect::<Vec<_>>().join(" ")
        })
        .collect()
}

#[cfg(not(any(windows, target_os = "macos")))]
fn recognize(_file: &std::path::Path) -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::{TextBox, rows, vision_languages};

    /// Run by hand: MONEY_OCR_IMAGE=<photo> cargo test --lib ocr -- --ignored --nocapture
    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    #[ignore]
    fn reads_a_photo() {
        let path = std::env::var("MONEY_OCR_IMAGE").expect("MONEY_OCR_IMAGE");
        let text = super::recognize(std::path::Path::new(&path)).unwrap().expect("OCR on this system");
        println!("{text}");
        assert!(!text.is_empty());
    }

    /// The made-up receipts in testdata/ocr, upright and turned: run on the macOS runner in CI,
    /// where it is the only way to see what Vision reads. The text is printed to the log and,
    /// with MONEY_OCR_REPORT set (CI: the run's summary page), added to that file as Markdown.
    #[cfg(target_os = "macos")]
    #[test]
    fn reads_the_sample_receipts() {
        use std::io::Write;
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("testdata").join("ocr");
        let mut report = String::from("## OCR (Vision) on the made-up receipts\n\n");
        let mut failures = Vec::new();
        for name in ["receipt-upright.png", "receipt-rotated.png"] {
            let started = std::time::Instant::now();
            let text = super::recognize(&dir.join(name)).unwrap().expect("OCR on macOS");
            let ms = started.elapsed().as_millis();
            println!("== {name} ({ms} ms)\n{text}\n");
            let plain = text.to_uppercase();
            let missing: String = ['Č', 'Ć', 'Đ', 'Š', 'Ž'].into_iter().filter(|l| !plain.contains(*l)).collect();
            report.push_str(&format!(
                "### {name} ({ms} ms)\n\nCroatian letters missing: {}\n\n```\n{text}\n```\n\n",
                if missing.is_empty() { "none".to_string() } else { missing }
            ));
            if !plain.contains("UKUPNO") || !plain.contains("11,52") {
                failures.push(name);
            }
        }
        if let Ok(path) = std::env::var("MONEY_OCR_REPORT") {
            let file = std::fs::OpenOptions::new().append(true).create(true).open(path);
            let _ = file.and_then(|mut f| f.write_all(report.as_bytes()));
        }
        assert!(failures.is_empty(), "no UKUPNO or total in {failures:?}");
    }

    fn piece(x: f64, y: f64, text: &str) -> TextBox {
        TextBox { x, y, height: 0.02, text: text.into() }
    }

    #[test]
    fn rows_join_an_item_with_its_price_top_to_bottom() {
        let boxes = vec![
            piece(0.8, 0.501, "1,45"),
            piece(0.1, 0.6, "Čokolada"),
            piece(0.1, 0.5, "Kruh"),
            piece(0.8, 0.598, "1,99"),
            piece(0.1, 0.4, "UKUPNO"),
        ];
        assert_eq!(rows(boxes), ["Čokolada 1,99", "Kruh 1,45", "UKUPNO"]);
    }

    #[test]
    fn languages_croatian_first_then_what_this_macos_has() {
        let some = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(vision_languages(&some(&["en-US", "de-DE", "hr-HR"])), ["hr-HR", "de-DE", "en-US"]);
        assert_eq!(vision_languages(&some(&["fr-FR", "en-US"])), ["en-US"]);
        assert!(vision_languages(&[]).is_empty());
    }
}
