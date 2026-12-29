use crate::{
    comic_info::{self, ComicInfoMeta},
    epub, is_image_name, is_password_error_text, library_db, mobi, safe_archive_path, NativeBookCandidate,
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
    // Fast-path: compact JPEG/WebP already within display bounds skips full pixel decode/re-encode.
    let mime = library_db::sniff_image_mime(original);
    if matches!(mime, "image/jpeg" | "image/webp") && original.len() <= 180 * 1024 {
        if let Ok(reader) = ImageReader::new(Cursor::new(original)).with_guessed_format() {
            if let Ok((w, h)) = reader.into_dimensions() {
                if w > 0 && h > 0 && w <= 900 && h <= 1400 {
                    return Ok(original.to_vec());
                }
            }
        }
    }
    let mut reader = ImageReader::new(Cursor::new(original))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let mut limits = ImageLimits::default();
    limits.max_image_width = Some(50_000);
    limits.max_image_height = Some(50_000);
    limits.max_alloc = Some(512 * 1024 * 1024);
    reader.limits(limits);
    let img = reader.decode().map_err(|e| e.to_string())?;
    let thumb = img.thumbnail(360, 540).into_rgb8();
    let mut cursor = Cursor::new(Vec::with_capacity(28 * 1024));
    let mut encoder = JpegEncoder::new_with_quality(&mut cursor, 78);
    encoder.encode_image(&thumb).map_err(|e| e.to_string())?;
    Ok(cursor.into_inner())
}

fn find_external_cover_bytes(source_path: &Path, kind: &str, allow_folder_cover: bool) -> Option<Vec<u8>> {
    const EXTS: &[&str] = &["jpg", "jpeg", "webp", "png"];
    if kind != "images" {
        // Sidecar with same stem: e.g. `Vol01.cbz` -> `Vol01.jpg`
        if let (Some(parent), Some(stem)) = (source_path.parent(), source_path.file_stem().and_then(|s| s.to_str())) {
            for ext in EXTS {
                let candidate = parent.join(format!("{stem}.{ext}"));
                if candidate.is_file() {
                    if let Ok(meta) = fs::metadata(&candidate) {
                        if meta.len() > 0 && meta.len() <= MAX_COVER_SOURCE_BYTES {
                            if let Ok(bytes) = fs::read(&candidate) {
                                return Some(bytes);
                            }
                        }
                    }
                }
            }
            if allow_folder_cover {
                for base in ["cover", "folder", "Cover", "Folder"] {
                    for ext in EXTS {
                        let candidate = parent.join(format!("{base}.{ext}"));
                        if candidate.is_file() {
                            if let Ok(meta) = fs::metadata(&candidate) {
                                if meta.len() > 0 && meta.len() <= MAX_COVER_SOURCE_BYTES {
                                    if let Ok(bytes) = fs::read(&candidate) {
                                        return Some(bytes);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    } else if allow_folder_cover {
        if let Some(parent) = source_path.parent() {
            for base in ["cover", "folder", "Cover", "Folder"] {
                for ext in EXTS {
                    let candidate = parent.join(format!("{base}.{ext}"));
                    if candidate.is_file() {
                        if let Ok(meta) = fs::metadata(&candidate) {
                            if meta.len() > 0 && meta.len() <= MAX_COVER_SOURCE_BYTES {
                                if let Ok(bytes) = fs::read(&candidate) {
                                    return Some(bytes);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

/// Header-only archive inspection: counts pages, detects encryption, reads tiny ComicInfo.xml,
/// with ZERO image decompression (10-50x faster on RAR/7z and near-zero memory).
fn inspect_archive_header_fast(path: &Path) -> Result<(usize, Option<ComicInfoMeta>), String> {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    match ext.as_str() {
        "cbz" | "zip" => {
            let file = File::open(path).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
            let mut comic_info_idx: Option<usize> = None;
            let mut count = 0usize;
            for index in 0..archive.len() {
                let entry = archive.by_index_raw(index).map_err(|e| e.to_string())?;
                if !entry.is_file() {
                    continue;
                }
                if comic_info_idx.is_none()
                    && comic_info::is_comic_info_name(entry.name())
                    && entry.size() <= comic_info::MAX_COMIC_INFO_BYTES
                {
                    comic_info_idx = Some(index);
                    continue;
                }
                if !is_image_name(entry.name()) {
                    continue;
                }
                if entry.encrypted() {
                    return Err("PASSWORD_REQUIRED:此压缩包已加密".to_string());
                }
                if entry.enclosed_name().is_some() {
                    count += 1;
                }
            }
            if count == 0 {
                return Err("压缩包内没有受支持的图片".to_string());
            }
            let mut info = comic_info::read_sidecar_comic_info(path);
            if info.is_none() {
                if let Some(ci_idx) = comic_info_idx {
                    if let Ok(mut ci_entry) = archive.by_index(ci_idx) {
                        let mut ci_bytes = Vec::with_capacity(ci_entry.size() as usize);
                        if ci_entry
                            .by_ref()
                            .take(comic_info::MAX_COMIC_INFO_BYTES + 1)
                            .read_to_end(&mut ci_bytes)
                            .is_ok()
                            && ci_bytes.len() as u64 <= comic_info::MAX_COMIC_INFO_BYTES
                        {
                            info = comic_info::parse_comic_info_bytes(&ci_bytes);
                        }
                    }
                }
            }
            Ok((count, info))
        }
        "epub" => {
            let (pages, _archive, epub_meta) = epub::list_epub_with_archive(path)?;
            if pages.is_empty() {
                return Err("EPUB 内没有可阅读的图片页".to_string());
            }
            Ok((pages.len(), epub_meta))
        }
        "mobi" | "azw3" => {
            let (entries, mobi_meta) = mobi::list_mobi_images(path)?;
            let info = comic_info::read_sidecar_comic_info(path).or(mobi_meta);
            Ok((entries.len(), info))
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
                if let Ok(name) = safe_archive_path(&raw_name) {
                    if is_image_name(&name) {
                        count += 1;
                    }
                }
            }
            if count == 0 {
                return Err("压缩包内没有受支持的图片".to_string());
            }
            let info = comic_info::read_sidecar_comic_info(path);
            Ok((count, info))
        }
        "cb7" | "7z" => {
            let reader = sevenz_rust::SevenZReader::open(path, sevenz_rust::Password::empty())
                .map_err(|e| {
                    let msg = e.to_string();
                    if is_password_error_text(&msg) {
                        format!("PASSWORD_REQUIRED:{msg}")
                    } else {
                        msg
                    }
                })?;
            let mut count = 0usize;
            for entry in &reader.archive().files {
                if entry.is_directory() {
                    continue;
                }
                if let Ok(name) = safe_archive_path(entry.name()) {
                    if is_image_name(&name) {
                        count += 1;
                    }
                }
            }
            if count == 0 {
                return Err("压缩包内没有受支持的图片".to_string());
            }
            let info = comic_info::read_sidecar_comic_info(path);
            Ok((count, info))
        }
        _ => Err("不支持的压缩包格式".to_string()),
    }
}

/// Fast single-archive cover extraction:
/// - ZIP/EPUB: O(1) central directory lookup
/// - RAR: single-pass `open_for_processing` (opens 1 handle, stops immediately on first image)
/// - 7z: for solid archives (>24 files), stops at first valid image in stream to avoid decompressing whole block
fn extract_archive_cover_fast(path: &Path) -> Result<Vec<u8>, String> {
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
            for index in 0..archive.len() {
                let entry = archive.by_index_raw(index).map_err(|e| e.to_string())?;
                if !entry.is_file() || !is_image_name(entry.name()) {
                    continue;
                }
                if entry.encrypted() {
                    return Err("PASSWORD_REQUIRED:此压缩包已加密".to_string());
                }
                let Some(enclosed) = entry.enclosed_name() else { continue };
                let name = enclosed.to_string_lossy().replace('\\', "/");
                match &first_entry {
                    None => first_entry = Some((name, index)),
                    Some((best, _)) if natord::compare(&name, best).is_lt() => first_entry = Some((name, index)),
                    _ => {}
                }
            }
            let Some((_, idx)) = first_entry else {
                return Err("压缩包内没有受支持的图片".to_string());
            };
            let mut entry = archive.by_index(idx).map_err(|e| e.to_string())?;
            if entry.size() > MAX_COVER_SOURCE_BYTES {
                return Err("封面图片超过 128 MB 安全上限".to_string());
            }
            let mut buf = Vec::with_capacity(entry.size() as usize);
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            Ok(buf)
        }
        "epub" => {
            let (pages, mut archive, _) = epub::list_epub_with_archive(path)?;
            let (_, _, first_idx) = pages.first().ok_or_else(|| "EPUB 内没有可阅读的图片页".to_string())?;
            let mut entry = archive.by_index(*first_idx).map_err(|e| e.to_string())?;
            if entry.size() > MAX_COVER_SOURCE_BYTES {
                return Err("封面图片超过 128 MB 安全上限".to_string());
            }
            let mut buf = Vec::with_capacity(entry.size() as usize);
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            Ok(buf)
        }
        "mobi" | "azw3" => {
            let (entries, _) = mobi::list_mobi_images(path)?;
            let first = entries.first().ok_or_else(|| "MOBI 内没有可阅读的图片页".to_string())?;
            mobi::read_mobi_slice(path, first.offset, first.length)
        }
        "cbr" | "rar" => {
            // Single-pass handle: stop at the very first readable image in the stream to avoid
            // double-opening RAR or decompressing an entire solid RAR archive.
            let mut proc_arch = unrar::Archive::new(path)
                .open_for_processing()
                .map_err(|e| {
                    let msg = e.to_string();
                    if is_password_error_text(&msg) {
                        format!("PASSWORD_REQUIRED:{msg}")
                    } else {
                        msg
                    }
                })?;
            while let Some(header) = proc_arch.read_header().map_err(|e| e.to_string())? {
                if header.entry().is_file() {
                    if header.entry().is_encrypted() {
                        return Err("PASSWORD_REQUIRED:此 RAR 压缩包已加密".to_string());
                    }
                    let raw_name = header.entry().filename.to_string_lossy().to_string();
                    if let Ok(name) = safe_archive_path(&raw_name) {
                        if is_image_name(&name) {
                            if header.entry().unpacked_size > MAX_COVER_SOURCE_BYTES {
                                return Err("封面图片超过 128 MB 安全上限".to_string());
                            }
                            let (data, _next) = header.read().map_err(|e| e.to_string())?;
                            return Ok(data);
                        }
                    }
                }
                proc_arch = header.skip().map_err(|e| e.to_string())?;
            }
            Err("无法读取 RAR 封面页".to_string())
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
            let total_files = reader.archive().files.len();
            let target_raw = if total_files <= 24 {
                let mut best: Option<(String, String)> = None;
                for entry in &reader.archive().files {
                    if entry.is_directory() {
                        continue;
                    }
                    if let Ok(name) = safe_archive_path(entry.name()) {
                        if is_image_name(&name) {
                            match &best {
                                None => best = Some((name, entry.name().to_string())),
                                Some((b, _)) if natord::compare(&name, b).is_lt() => {
                                    best = Some((name, entry.name().to_string()))
                                }
                                _ => {}
                            }
                        }
                    }
                }
                best.map(|(_, raw)| raw)
            } else {
                // Solid/large 7z shortcut: stop at first image entry in archive stream.
                None
            };
            let mut found: Option<Vec<u8>> = None;
            let mut read_err: Option<String> = None;
            let _ = reader.for_each_entries(|entry, r| {
                if entry.is_directory() {
                    return Ok(true);
                }
                let matched = match &target_raw {
                    Some(t) => entry.name() == t,
                    None => safe_archive_path(entry.name()).map(|n| is_image_name(&n)).unwrap_or(false),
                };
                if !matched {
                    return Ok(true);
                }
                if entry.size() > MAX_COVER_SOURCE_BYTES {
                    read_err = Some("封面图片超过 128 MB 安全上限".to_string());
                    return Ok(false);
                }
                let mut data = Vec::with_capacity(entry.size() as usize);
                match r.take(MAX_COVER_SOURCE_BYTES + 1).read_to_end(&mut data) {
                    Ok(_) => found = Some(data),
                    Err(err) => read_err = Some(err.to_string()),
                }
                Ok(false)
            });
            if let Some(msg) = read_err {
                return Err(format!("PASSWORD_REQUIRED:{msg}"));
            }
            found.ok_or_else(|| "无法读取 7z 封面页".to_string())
        }
        _ => Err("不支持的压缩包格式".to_string()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedFastOutcome {
    pub status: &'static str,
    pub source_path: String,
    pub generated_id: String,
    pub total_pages: Option<usize>,
    pub comic_info: Option<ComicInfoMeta>,
    pub error: Option<String>,
}

fn process_one_candidate_fast(cand: &NativeBookCandidate) -> PreparedFastOutcome {
    let generated_id = generate_book_id();
    let source_path = Path::new(&cand.source_path);
    if cand.kind == "images" {
        let info = comic_info::read_comic_info(cand.source_path.clone()).ok().flatten();
        return PreparedFastOutcome {
            status: "ok",
            source_path: cand.source_path.clone(),
            generated_id,
            total_pages: Some(cand.paths.len()),
            comic_info: info,
            error: None,
        };
    }
    if cand.kind == "pdf" {
        let info = comic_info::read_sidecar_comic_info(source_path);
        return PreparedFastOutcome {
            status: "ok",
            source_path: cand.source_path.clone(),
            generated_id,
            total_pages: None,
            comic_info: info,
            error: None,
        };
    }
    match inspect_archive_header_fast(source_path) {
        Ok((count, info)) => PreparedFastOutcome {
            status: "ok",
            source_path: cand.source_path.clone(),
            generated_id,
            total_pages: Some(count),
            comic_info: info,
            error: None,
        },
        Err(msg) if msg.starts_with("PASSWORD_REQUIRED:") => PreparedFastOutcome {
            status: "password_required",
            source_path: cand.source_path.clone(),
            generated_id,
            total_pages: None,
            comic_info: None,
            error: Some(msg),
        },
        Err(msg) => PreparedFastOutcome {
            status: "error",
            source_path: cand.source_path.clone(),
            generated_id,
            total_pages: None,
            comic_info: None,
            error: Some(msg),
        },
    }
}

#[tauri::command]
pub async fn prepare_native_imports_fast(
    candidates: Vec<NativeBookCandidate>,
) -> Result<Vec<PreparedFastOutcome>, String> {
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    tokio::task::spawn_blocking(move || {
        let total = candidates.len();
        let workers = std::thread::available_parallelism()
            .map(|n| n.get().clamp(1, 4))
            .unwrap_or(4)
            .min(total);
        if workers <= 1 {
            return candidates
                .iter()
                .map(process_one_candidate_fast)
                .collect::<Vec<_>>();
        }
        let cursor = AtomicUsize::new(0);
        let slots: Vec<std::sync::Mutex<Option<PreparedFastOutcome>>> =
            (0..total).map(|_| std::sync::Mutex::new(None)).collect();
        std::thread::scope(|scope| {
            for _ in 0..workers {
                let cands_ref = &candidates;
                let cursor_ref = &cursor;
                let slots_ref = &slots;
                scope.spawn(move || loop {
                    let idx = cursor_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= total {
                        break;
                    }
                    let out = process_one_candidate_fast(&cands_ref[idx]);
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
    .map_err(|_| "快速导入预检任务异常中止".to_string())
}

#[tauri::command]
pub async fn extract_book_cover(
    app: tauri::AppHandle,
    db: tauri::State<'_, library_db::LibraryDb>,
    comic_id: String,
    source_path: String,
    kind: String,
    first_page_path: Option<String>,
    cover_id: Option<String>,
    share_with_ids: Option<Vec<String>>,
    allow_folder_cover: Option<bool>,
) -> Result<i64, String> {
    let target_cover_id = cover_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&comic_id)
        .to_string();
    let allow_folder = allow_folder_cover.unwrap_or(false);
    let src = source_path.clone();
    let k = kind.clone();
    let first_hint = first_page_path.clone();

    let encoded = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let path = Path::new(&src);
        let raw_bytes = if let Some(ext_bytes) = find_external_cover_bytes(path, &k, allow_folder) {
            ext_bytes
        } else if k == "images" {
            let img_path = if let Some(first) = first_hint.filter(|s| !s.is_empty()) {
                std::path::PathBuf::from(first)
            } else {
                let mut names: Vec<(String, std::path::PathBuf)> = fs::read_dir(path)
                    .map_err(|e| e.to_string())?
                    .flatten()
                    .filter_map(|entry| {
                        let ft = entry.file_type().ok()?;
                        if !ft.is_file() {
                            return None;
                        }
                        let name = entry.file_name().to_string_lossy().to_string();
                        if !is_image_name(&name) {
                            return None;
                        }
                        Some((name, entry.path()))
                    })
                    .collect();
                names.sort_by(|a, b| natord::compare(&a.0, &b.0));
                names
                    .into_iter()
                    .next()
                    .map(|(_, p)| p)
                    .ok_or_else(|| "目录中没有受支持的图片".to_string())?
            };
            let meta = fs::metadata(&img_path).map_err(|e| e.to_string())?;
            if meta.len() > MAX_COVER_SOURCE_BYTES {
                return Err("封面图片超过 128 MB 安全上限".to_string());
            }
            fs::read(&img_path).map_err(|e| e.to_string())?
        } else {
            extract_archive_cover_fast(path)?
        };
        encode_cover_jpeg(&raw_bytes)
    })
    .await
    .map_err(|_| "封面提取任务异常".to_string())??;

    let rev = library_db::write_cover_bytes(&app, &target_cover_id, &encoded)?;
    let mut ids = vec![comic_id.clone()];
    if let Some(extra) = share_with_ids {
        for id in extra {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    let cid_opt = if target_cover_id != comic_id || ids.len() > 1 {
        Some(target_cover_id.as_str())
    } else {
        None
    };
    library_db::update_comics_cover_meta(&app, &db, &ids, cid_opt, rev)?;
    Ok(rev)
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
            let mut comic_info_idx: Option<usize> = None;
            let mut count = 0usize;
            for index in 0..archive.len() {
                let entry = archive.by_index_raw(index).map_err(|e| e.to_string())?;
                if !entry.is_file() {
                    continue;
                }
                if comic_info_idx.is_none()
                    && comic_info::is_comic_info_name(entry.name())
                    && entry.size() <= comic_info::MAX_COMIC_INFO_BYTES
                {
                    comic_info_idx = Some(index);
                    continue;
                }
                if !is_image_name(entry.name()) {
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
            drop(entry);
            let mut info = comic_info::read_sidecar_comic_info(path);
            if info.is_none() {
                if let Some(ci_idx) = comic_info_idx {
                    if let Ok(mut ci_entry) = archive.by_index(ci_idx) {
                        let mut ci_bytes = Vec::with_capacity(ci_entry.size() as usize);
                        if ci_entry
                            .by_ref()
                            .take(comic_info::MAX_COMIC_INFO_BYTES + 1)
                            .read_to_end(&mut ci_bytes)
                            .is_ok()
                            && ci_bytes.len() as u64 <= comic_info::MAX_COMIC_INFO_BYTES
                        {
                            info = comic_info::parse_comic_info_bytes(&ci_bytes);
                        }
                    }
                }
            }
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
        "mobi" | "azw3" => {
            let (entries, mobi_meta) = mobi::list_mobi_images(path)?;
            let first = entries.first().ok_or_else(|| "MOBI 内没有可阅读的图片页".to_string())?;
            let buf = mobi::read_mobi_slice(path, first.offset, first.length)?;
            let info = comic_info::read_sidecar_comic_info(path).or(mobi_meta);
            Ok((entries.len(), buf, info))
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
            let mut comic_info_filename: Option<std::path::PathBuf> = None;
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
                if comic_info_filename.is_none()
                    && comic_info::is_comic_info_name(&raw_name)
                    && entry.unpacked_size <= comic_info::MAX_COMIC_INFO_BYTES
                {
                    comic_info_filename = Some(entry.filename);
                    continue;
                }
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
            let mut info = comic_info::read_sidecar_comic_info(path);
            let want_ci = info.is_none() && comic_info_filename.is_some();
            let mut proc_arch = unrar::Archive::new(path)
                .open_for_processing()
                .map_err(|e| e.to_string())?;
            let mut cover_bytes: Option<Vec<u8>> = None;
            while let Some(header) = proc_arch.read_header().map_err(|e| e.to_string())? {
                if cover_bytes.is_none() && header.entry().filename == target_filename {
                    if header.entry().unpacked_size > MAX_COVER_SOURCE_BYTES {
                        return Err("封面图片超过 128 MB 安全上限".to_string());
                    }
                    let (data, next) = header.read().map_err(|e| e.to_string())?;
                    cover_bytes = Some(data);
                    proc_arch = next;
                    if !want_ci || info.is_some() {
                        break;
                    }
                    continue;
                }
                if want_ci && info.is_none() && comic_info_filename.as_ref() == Some(&header.entry().filename) {
                    let (ci_data, next) = header.read().map_err(|e| e.to_string())?;
                    if ci_data.len() as u64 <= comic_info::MAX_COMIC_INFO_BYTES {
                        info = comic_info::parse_comic_info_bytes(&ci_data);
                    }
                    proc_arch = next;
                    if cover_bytes.is_some() {
                        break;
                    }
                    continue;
                }
                proc_arch = header.skip().map_err(|e| e.to_string())?;
            }
            let buf = cover_bytes.ok_or_else(|| "无法读取 RAR 封面页".to_string())?;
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
            let mut comic_info_raw: Option<String> = None;
            let mut count = 0usize;
            for entry in &reader.archive().files {
                if entry.is_directory() {
                    continue;
                }
                if comic_info_raw.is_none()
                    && comic_info::is_comic_info_name(entry.name())
                    && entry.size() <= comic_info::MAX_COMIC_INFO_BYTES
                {
                    comic_info_raw = Some(entry.name().to_string());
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
            let mut info = comic_info::read_sidecar_comic_info(path);
            let want_ci = info.is_none() && comic_info_raw.is_some();
            let mut found: Option<Vec<u8>> = None;
            let mut read_err: Option<String> = None;
            let _ = reader.for_each_entries(|entry, r| {
                if !entry.is_directory() && found.is_none() && entry.name() == target_raw {
                    if entry.size() > MAX_COVER_SOURCE_BYTES {
                        read_err = Some("封面图片超过 128 MB 安全上限".to_string());
                        return Ok(false);
                    }
                    let mut data = Vec::with_capacity(entry.size() as usize);
                    match r.take(MAX_COVER_SOURCE_BYTES + 1).read_to_end(&mut data) {
                        Ok(_) => found = Some(data),
                        Err(err) => read_err = Some(err.to_string()),
                    }
                    return Ok(want_ci && info.is_none());
                }
                if !entry.is_directory() && want_ci && info.is_none() && comic_info_raw.as_deref() == Some(entry.name()) {
                    let mut ci_bytes = Vec::with_capacity(entry.size() as usize);
                    if r.take(comic_info::MAX_COMIC_INFO_BYTES + 1).read_to_end(&mut ci_bytes).is_ok()
                        && ci_bytes.len() as u64 <= comic_info::MAX_COMIC_INFO_BYTES
                    {
                        info = comic_info::parse_comic_info_bytes(&ci_bytes);
                    }
                    return Ok(found.is_none());
                }
                Ok(true)
            });
            if let Some(msg) = read_err {
                return Err(format!("PASSWORD_REQUIRED:{msg}"));
            }
            let buf = found.ok_or_else(|| "PASSWORD_REQUIRED:无法读取 7z 封面页".to_string())?;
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
