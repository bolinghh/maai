use crate::{
    comic_info::{self, ComicInfoMeta},
    epub, is_image_name, is_password_error_text, library_db, safe_archive_path, NativeBookCandidate,
};
use image::{
    codecs::jpeg::JpegEncoder,
    io::{Limits as ImageLimits, Reader as ImageReader},
};
use serde::Serialize;
use std::{
    fs::{self, File},
    io::{Cursor, Read},
    path::Path,
    sync::atomic::{AtomicU64, AtomicUsize, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_COVER_SOURCE_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedBookOutcome {
    pub status: &'static str, // "ok" | "password_required" | "error"
    pub source_path: String,
    pub candidate_title: String,
    pub kind: String,
    pub paths: Vec<String>,
    pub size: u64,
    pub modified: u128,
    pub generated_id: String,
    pub total_pages: Option<usize>,
    pub cover_rev: Option<i64>,
    pub comic_info: Option<ComicInfoMeta>,
    pub error: Option<String>,
}

fn generate_book_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("b{ms:x}_{seq:x}")
}

fn encode_cover_jpeg(original: &[u8]) -> Result<Vec<u8>, String> {
    let mut reader = ImageReader::new(Cursor::new(original))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let mut limits = ImageLimits::default();
    limits.max_image_width = Some(50_000);
    limits.max_image_height = Some(50_000);
    limits.max_alloc = Some(512 * 1024 * 1024);
    reader.limits(limits);
    let img = reader.decode().map_err(|e| e.to_string())?;
    let thumb = img.thumbnail(480, 720).into_rgb8();
    let mut cursor = Cursor::new(Vec::with_capacity(32 * 1024));
    let mut encoder = JpegEncoder::new_with_quality(&mut cursor, 80);
    encoder.encode_image(&thumb).map_err(|e| e.to_string())?;
    Ok(cursor.into_inner())
}

fn extract_archive_first_image_and_count(
    path: &Path,
) -> Result<(usize, Vec<u8>, Option<ComicInfoMeta>), String> {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    match ext.as_str() {
        "cbz" | "zip" => {
            let file = File::open(path).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
            let mut first_entry: Option<(String, usize)> = None;
            let mut count = 0usize;
            for index in 0..archive.len() {
                let entry = archive.by_index(index).map_err(|e| e.to_string())?;
                if !entry.is_file() || !is_image_name(entry.name()) {
                    continue;
                }
                if entry.encrypted() {
                    return Err("PASSWORD_REQUIRED:此压缩包已加密".to_string());
                }
                let Some(enclosed) = entry.enclosed_name() else {
                    continue;
                };
                let name = enclosed.to_string_lossy().replace('\\', "/");
                count += 1;
                match &first_entry {
                    None => first_entry = Some((name, index)),
                    Some((best_name, _)) => {
                        if natord::compare(&name, best_name).is_lt() {
                            first_entry = Some((name, index));
                        }
                    }
                }
            }
            let Some((_, target_idx)) = first_entry else {
                return Err("压缩包内没有受支持的图片".to_string());
            };
            let mut entry = archive.by_index(target_idx).map_err(|e| e.to_string())?;
            if entry.size() > MAX_COVER_SOURCE_BYTES {
                return Err("封面图片超过 128 MB 安全上限".to_string());
            }
            let mut buf = Vec::with_capacity(entry.size() as usize);
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            let info = comic_info::read_comic_info(path.to_string_lossy().to_string()).ok().flatten();
            Ok((count, buf, info))
        }
        "epub" => {
            let (pages, mut archive, epub_meta) = epub::list_epub_with_archive(path)?;
            if pages.is_empty() {
                return Err("EPUB 内没有可阅读的图片页".to_string());
            }
            let (_, _, first_idx) = &pages[0];
            let mut entry = archive.by_index(*first_idx).map_err(|e| e.to_string())?;
            if entry.size() > MAX_COVER_SOURCE_BYTES {
                return Err("封面图片超过 128 MB 安全上限".to_string());
            }
            let mut buf = Vec::with_capacity(entry.size() as usize);
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            Ok((pages.len(), buf, epub_meta))
        }
        "cbr" | "rar" => {
            let listing = unrar::Archive::new(path).open_for_listing().map_err(|e| {
                let msg = e.to_string();
                if is_password_error_text(&msg) {
                    format!("PASSWORD_REQUIRED:{msg}")
                } else {
                    msg
                }
            })?;
            let mut first_entry: Option<(String, std::path::PathBuf)> = None;
            let mut count = 0usize;
            for entry in listing {
                let entry = entry.map_err(|e| {
                    let msg = e.to_string();
                    if is_password_error_text(&msg) {
                        format!("PASSWORD_REQUIRED:{msg}")
                    } else {
                        msg
                    }
                })?;
                if !entry.is_file() {
                    continue;
                }
                if entry.is_encrypted() {
                    return Err("PASSWORD_REQUIRED:此 RAR 压缩包已加密".to_string());
                }
                let raw_name = entry.filename.to_string_lossy().to_string();
                let Ok(name) = safe_archive_path(&raw_name) else {
                    continue;
                };
                if !is_image_name(&name) {
                    continue;
                }
                count += 1;
                match &first_entry {
                    None => first_entry = Some((name, entry.filename)),
                    Some((best_name, _)) => {
                        if natord::compare(&name, best_name).is_lt() {
                            first_entry = Some((name, entry.filename));
                        }
                    }
                }
            }
            let Some((_, target_filename)) = first_entry else {
                return Err("压缩包内没有受支持的图片".to_string());
            };
            let mut proc_arch = unrar::Archive::new(path)
                .open_for_processing()
                .map_err(|e| e.to_string())?;
            let mut cover_bytes: Option<Vec<u8>> = None;
            while let Some(header) = proc_arch.read_header().map_err(|e| e.to_string())? {
                if header.entry().filename == target_filename {
                    if header.entry().unpacked_size > MAX_COVER_SOURCE_BYTES {
                        return Err("封面图片超过 128 MB 安全上限".to_string());
                    }
                    let (data, _) = header.read().map_err(|e| e.to_string())?;
                    cover_bytes = Some(data);
                    break;
                }
                proc_arch = header.skip().map_err(|e| e.to_string())?;
            }
            let buf = cover_bytes.ok_or_else(|| "无法读取 RAR 封面页".to_string())?;
            let info = comic_info::read_comic_info(path.to_string_lossy().to_string()).ok().flatten();
            Ok((count, buf, info))
        }
        "cb7" | "7z" => {
            let mut reader = sevenz_rust::SevenZReader::open(path, sevenz_rust::Password::empty())
                .map_err(|e| {
                    let msg = e.to_string();
                    if is_password_error_text(&msg) {
                        format!("PASSWORD_REQUIRED:{msg}")
                    } else {
                        msg
                    }
                })?;
            let mut first_entry: Option<(String, String)> = None;
            let mut count = 0usize;
            for entry in &reader.archive().files {
                if entry.is_directory() {
                    continue;
                }
                let Ok(name) = safe_archive_path(entry.name()) else {
                    continue;
                };
                if !is_image_name(&name) {
                    continue;
                }
                count += 1;
                let raw = entry.name().to_string();
                match &first_entry {
                    None => first_entry = Some((name, raw)),
                    Some((best_name, _)) => {
                        if natord::compare(&name, best_name).is_lt() {
                            first_entry = Some((name, raw));
                        }
                    }
                }
            }
            let Some((_, target_raw)) = first_entry else {
                return Err("压缩包内没有受支持的图片".to_string());
            };
            let mut found: Option<Vec<u8>> = None;
            let mut read_err: Option<String> = None;
            let _ = reader.for_each_entries(|entry, r| {
                if !entry.is_directory() && entry.name() == target_raw {
                    if entry.size() > MAX_COVER_SOURCE_BYTES {
                        read_err = Some("封面图片超过 128 MB 安全上限".to_string());
                        return Ok(false);
                    }
                    let mut data = Vec::with_capacity(entry.size() as usize);
                    match r.take(MAX_COVER_SOURCE_BYTES + 1).read_to_end(&mut data) {
                        Ok(_) => found = Some(data),
                        Err(err) => read_err = Some(err.to_string()),
                    }
                    return Ok(false);
                }
                Ok(true)
            });
            if let Some(msg) = read_err {
                return Err(format!("PASSWORD_REQUIRED:{msg}"));
            }
            let buf = found.ok_or_else(|| "PASSWORD_REQUIRED:无法读取 7z 封面页".to_string())?;
            let info = comic_info::read_comic_info(path.to_string_lossy().to_string()).ok().flatten();
            Ok((count, buf, info))
        }
        _ => Err("不支持的压缩包格式".to_string()),
    }
}

fn process_one_candidate(app: &tauri::AppHandle, cand: &NativeBookCandidate) -> PreparedBookOutcome {
    let generated_id = generate_book_id();
    let source_path = Path::new(&cand.source_path);

    if cand.kind == "images" {
        let info = comic_info::read_comic_info(cand.source_path.clone()).ok().flatten();
        let cover_rev = cand
            .paths
            .first()
            .and_then(|first| fs::read(first).ok())
            .and_then(|bytes| encode_cover_jpeg(&bytes).ok())
            .and_then(|jpeg| library_db::write_cover_bytes(app, &generated_id, &jpeg).ok());
        return PreparedBookOutcome {
            status: "ok",
            source_path: cand.source_path.clone(),
            candidate_title: cand.title.clone(),
            kind: cand.kind.to_string(),
            paths: cand.paths.clone(),
            size: cand.size,
            modified: cand.modified,
            generated_id,
            total_pages: Some(cand.paths.len()),
            cover_rev,
            comic_info: info,
            error: None,
        };
    }

    if cand.kind == "pdf" {
        return PreparedBookOutcome {
            status: "ok",
            source_path: cand.source_path.clone(),
            candidate_title: cand.title.clone(),
            kind: cand.kind.to_string(),
            paths: cand.paths.clone(),
            size: cand.size,
            modified: cand.modified,
            generated_id,
            total_pages: None,
            cover_rev: None,
            comic_info: None,
            error: None,
        };
    }

    match extract_archive_first_image_and_count(source_path) {
        Ok((count, first_bytes, info)) => {
            let cover_rev = encode_cover_jpeg(&first_bytes)
                .ok()
                .and_then(|jpeg| library_db::write_cover_bytes(app, &generated_id, &jpeg).ok());
            PreparedBookOutcome {
                status: "ok",
                source_path: cand.source_path.clone(),
                candidate_title: cand.title.clone(),
                kind: cand.kind.to_string(),
                paths: cand.paths.clone(),
                size: cand.size,
                modified: cand.modified,
                generated_id,
                total_pages: Some(count),
                cover_rev,
                comic_info: info,
                error: None,
            }
        }
        Err(msg) if msg.starts_with("PASSWORD_REQUIRED:") => PreparedBookOutcome {
            status: "password_required",
            source_path: cand.source_path.clone(),
            candidate_title: cand.title.clone(),
            kind: cand.kind.to_string(),
            paths: cand.paths.clone(),
            size: cand.size,
            modified: cand.modified,
            generated_id,
            total_pages: None,
            cover_rev: None,
            comic_info: None,
            error: Some(msg),
        },
        Err(msg) => PreparedBookOutcome {
            status: "error",
            source_path: cand.source_path.clone(),
            candidate_title: cand.title.clone(),
            kind: cand.kind.to_string(),
            paths: cand.paths.clone(),
            size: cand.size,
            modified: cand.modified,
            generated_id,
            total_pages: None,
            cover_rev: None,
            comic_info: None,
            error: Some(msg),
        },
    }
}

#[tauri::command]
pub async fn prepare_native_imports(
    app: tauri::AppHandle,
    candidates: Vec<NativeBookCandidate>,
) -> Result<Vec<PreparedBookOutcome>, String> {
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    let _ = library_db::ensure_covers_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let total = candidates.len();
        let workers = std::thread::available_parallelism()
            .map(|n| n.get().clamp(1, 8))
            .unwrap_or(4)
            .min(total);
        if workers <= 1 {
            return candidates
                .iter()
                .map(|c| process_one_candidate(&app, c))
                .collect::<Vec<_>>();
        }
        let cursor = AtomicUsize::new(0);
        let slots: Vec<std::sync::Mutex<Option<PreparedBookOutcome>>> =
            (0..total).map(|_| std::sync::Mutex::new(None)).collect();
        std::thread::scope(|scope| {
            for _ in 0..workers {
                let app_ref = &app;
                let cands_ref = &candidates;
                let cursor_ref = &cursor;
                let slots_ref = &slots;
                scope.spawn(move || loop {
                    let idx = cursor_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= total {
                        break;
                    }
                    let out = process_one_candidate(app_ref, &cands_ref[idx]);
                    if let Ok(mut guard) = slots_ref[idx].lock() {
                        *guard = Some(out);
                    }
                });
            }
        });
        slots
            .into_iter()
            .filter_map(|m| m.into_inner().ok().flatten())
            .collect()
    })
    .await
    .map_err(|_| "并行导入预处理任务异常中止".to_string())
}
