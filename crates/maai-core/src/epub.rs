use quick_xml::{events::Event, Reader};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::Read,
    path::Path,
};
use zip::ZipArchive;

use crate::comic_info::ComicInfoMeta;

const MAX_XML_BYTES: u64 = 2 * 1024 * 1024;

fn normalize_zip_rel(base_dir: &str, href: &str) -> Option<String> {
    let clean_href = href.split('#').next().unwrap_or(href).split('?').next().unwrap_or(href).trim();
    if clean_href.is_empty() || clean_href.contains("://") || clean_href.starts_with("data:") {
        return None;
    }
    let decoded = percent_decode(clean_href);
    let raw = if decoded.starts_with('/') {
        decoded.trim_start_matches('/').to_string()
    } else if base_dir.is_empty() {
        decoded
    } else {
        format!("{base_dir}/{decoded}")
    };
    let normalized = raw.replace('\\', "/");
    let mut stack: Vec<&str> = Vec::new();
    for seg in normalized.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop()?;
            }
            part => stack.push(part),
        }
    }
    (!stack.is_empty()).then(|| stack.join("/"))
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn parent_dir(path: &str) -> &str {
    path.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("")
}

fn read_zip_text(archive: &mut ZipArchive<File>, entry_index: usize) -> Option<String> {
    let entry = archive.by_index(entry_index).ok()?;
    if !entry.is_file() || entry.size() > MAX_XML_BYTES {
        return None;
    }
    let mut data = Vec::with_capacity(entry.size() as usize);
    entry.take(MAX_XML_BYTES + 1).read_to_end(&mut data).ok()?;
    (data.len() as u64 <= MAX_XML_BYTES).then(|| String::from_utf8_lossy(&data).to_string())
}

fn parse_container_opf(xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) => {
                let name = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                if name == "rootfile" {
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref().eq_ignore_ascii_case(b"full-path") {
                            if let Ok(val) = attr.unescape_value() {
                                return Some(val.replace('\\', "/"));
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    None
}

fn extract_xhtml_images(xml: &str) -> Vec<String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    reader.config_mut().check_end_names = false;
    let mut buf = Vec::new();
    let mut out = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) => {
                let tag = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                if tag == "img" || tag == "image" {
                    for attr in e.attributes().flatten() {
                        let key = String::from_utf8_lossy(attr.key.local_name().as_ref()).to_ascii_lowercase();
                        if key == "src" || key == "href" {
                            if let Ok(val) = attr.unescape_value() {
                                out.push(val.to_string());
                                break;
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

pub fn list_epub_with_archive(
    path: &Path,
) -> Result<(Vec<(String, u64, usize)>, ZipArchive<File>, Option<ComicInfoMeta>), String> {
    let file = File::open(path).map_err(|error| error.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|error| error.to_string())?;
    let mut index_by_path: HashMap<String, (usize, u64)> = HashMap::new();
    let mut index_by_lower: HashMap<String, (usize, u64, String)> = HashMap::new();
    let mut fallback_images: Vec<(String, u64, usize)> = Vec::new();

    for idx in 0..archive.len() {
        let entry = archive.by_index(idx).map_err(|error| error.to_string())?;
        if !entry.is_file() {
            continue;
        }
        let enclosed = entry
            .enclosed_name()
            .ok_or_else(|| format!("archive entry has an unsafe path: {}", entry.name()))?;
        let norm = enclosed.to_string_lossy().replace('\\', "/");
        let size = entry.size();
        if crate::is_image_name(&norm) {
            fallback_images.push((norm.clone(), size, idx));
        }
        index_by_lower.insert(norm.to_ascii_lowercase(), (idx, size, norm.clone()));
        index_by_path.insert(norm, (idx, size));
    }

    let lookup_entry = |target: &str| -> Option<(usize, u64, String)> {
        if let Some(&(idx, size)) = index_by_path.get(target) {
            return Some((idx, size, target.to_string()));
        }
        index_by_lower.get(&target.to_ascii_lowercase()).cloned()
    };

    let mut meta = ComicInfoMeta::default();
    let mut has_meta = false;
    let mut ordered: Vec<(String, u64, usize)> = Vec::new();

    if let Some((container_idx, _, _)) = lookup_entry("META-INF/container.xml") {
        if let Some(container_xml) = read_zip_text(&mut archive, container_idx) {
            if let Some(opf_path) = parse_container_opf(&container_xml) {
                if let Some((opf_idx, _, canonical_opf)) = lookup_entry(&opf_path) {
                    if let Some(opf_xml) = read_zip_text(&mut archive, opf_idx) {
                        let opf_dir = parent_dir(&canonical_opf);
                        let mut manifest: HashMap<String, (String, String)> = HashMap::new();
                        let mut spine_ids: Vec<String> = Vec::new();
                        let mut reader = Reader::from_str(&opf_xml);
                        reader.config_mut().trim_text(true);
                        let mut buf = Vec::new();
                        let mut current_meta_tag = String::new();
                        let mut text_buf = String::new();

                        loop {
                            match reader.read_event_into(&mut buf) {
                                Ok(Event::Start(e)) => {
                                    let local = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                                    match local.as_str() {
                                        "title" | "creator" | "description" | "language" => {
                                            current_meta_tag = local;
                                            text_buf.clear();
                                        }
                                        "spine" => {
                                            for attr in e.attributes().flatten() {
                                                if attr.key.as_ref().eq_ignore_ascii_case(b"page-progression-direction") {
                                                    if let Ok(v) = attr.unescape_value() {
                                                        if v.eq_ignore_ascii_case("rtl") {
                                                            meta.manga = Some("YesAndRightToLeft".into());
                                                            has_meta = true;
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        "item" => {
                                            let mut id = String::new();
                                            let mut href = String::new();
                                            let mut media = String::new();
                                            for attr in e.attributes().flatten() {
                                                let k = String::from_utf8_lossy(attr.key.local_name().as_ref()).to_ascii_lowercase();
                                                if let Ok(v) = attr.unescape_value() {
                                                    match k.as_str() {
                                                        "id" => id = v.to_string(),
                                                        "href" => href = v.to_string(),
                                                        "media-type" => media = v.to_string(),
                                                        _ => {}
                                                    }
                                                }
                                            }
                                            if !id.is_empty() && !href.is_empty() {
                                                manifest.insert(id, (href, media));
                                            }
                                        }
                                        "itemref" => {
                                            for attr in e.attributes().flatten() {
                                                if attr.key.as_ref().eq_ignore_ascii_case(b"idref") {
                                                    if let Ok(v) = attr.unescape_value() {
                                                        spine_ids.push(v.to_string());
                                                    }
                                                }
                                            }
                                        }
                                        _ => {}
                                    }
                                }
                                Ok(Event::Empty(e)) => {
                                    let local = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                                    if local == "item" {
                                        let mut id = String::new();
                                        let mut href = String::new();
                                        let mut media = String::new();
                                        for attr in e.attributes().flatten() {
                                            let k = String::from_utf8_lossy(attr.key.local_name().as_ref()).to_ascii_lowercase();
                                            if let Ok(v) = attr.unescape_value() {
                                                match k.as_str() {
                                                    "id" => id = v.to_string(),
                                                    "href" => href = v.to_string(),
                                                    "media-type" => media = v.to_string(),
                                                    _ => {}
                                                }
                                            }
                                        }
                                        if !id.is_empty() && !href.is_empty() {
                                            manifest.insert(id, (href, media));
                                        }
                                    } else if local == "itemref" {
                                        for attr in e.attributes().flatten() {
                                            if attr.key.as_ref().eq_ignore_ascii_case(b"idref") {
                                                if let Ok(v) = attr.unescape_value() {
                                                    spine_ids.push(v.to_string());
                                                }
                                            }
                                        }
                                    }
                                }
                                Ok(Event::End(e)) => {
                                    let local = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                                    if !current_meta_tag.is_empty() && local == current_meta_tag {
                                        let val = text_buf.trim().to_string();
                                        if !val.is_empty() {
                                            has_meta = true;
                                            match local.as_str() {
                                                "title" => { meta.title.get_or_insert(val); }
                                                "creator" => { meta.writer.get_or_insert(val); }
                                                "description" => { meta.summary.get_or_insert(val); }
                                                "language" => { meta.language_iso.get_or_insert(val); }
                                                _ => {}
                                            }
                                        }
                                        current_meta_tag.clear();
                                        text_buf.clear();
                                    }
                                }
                                Ok(Event::Text(e)) if !current_meta_tag.is_empty() => {
                                    if let Ok(t) = e.unescape() {
                                        text_buf.push_str(&t);
                                    }
                                }
                                Ok(Event::Eof) => break,
                                Err(_) => break,
                                _ => {}
                            }
                            buf.clear();
                        }

                        let mut seen = HashSet::new();
                        for idref in spine_ids {
                            let Some((href, media)) = manifest.get(&idref) else { continue };
                            let Some(target) = normalize_zip_rel(opf_dir, href) else { continue };
                            if media.starts_with("image/") || crate::is_image_name(&target) {
                                if let Some((idx, size, name)) = lookup_entry(&target) {
                                    if seen.insert(idx) {
                                        ordered.push((name, size, idx));
                                    }
                                }
                                continue;
                            }
                            if let Some((doc_idx, _, doc_name)) = lookup_entry(&target) {
                                if let Some(xhtml) = read_zip_text(&mut archive, doc_idx) {
                                    let doc_dir = parent_dir(&doc_name);
                                    for img_ref in extract_xhtml_images(&xhtml) {
                                        let Some(img_path) = normalize_zip_rel(doc_dir, &img_ref) else { continue };
                                        if !crate::is_image_name(&img_path) {
                                            continue;
                                        }
                                        if let Some((idx, size, name)) = lookup_entry(&img_path) {
                                            if seen.insert(idx) {
                                                ordered.push((name, size, idx));
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if ordered.is_empty() {
        fallback_images.sort_by(|a, b| natord::compare(&a.0, &b.0));
        ordered = fallback_images;
    }

    if ordered.is_empty() {
        return Err("EPUB 中未找到受支持的图片页面（仅支持固定版式图片型 EPUB）".into());
    }

    Ok((ordered, archive, has_meta.then_some(meta)))
}
