use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

static COVERS_DIR: OnceLock<PathBuf> = OnceLock::new();

pub struct LibraryDb {
    conn: Mutex<Option<Connection>>,
}

impl Default for LibraryDb {
    fn default() -> Self {
        Self {
            conn: Mutex::new(None),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkRecord {
    pub id: String,
    pub comic_id: String,
    pub position: f64,
    pub label: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingSessionRecord {
    pub id: String,
    pub comic_id: String,
    pub started_at: i64,
    pub ended_at: i64,
    pub start_position: f64,
    pub end_position: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySnapshot {
    pub migrated: bool,
    pub comics: Vec<Value>,
    pub bookmarks: Vec<BookmarkRecord>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub fn sanitize_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 120 {
        return None;
    }
    if trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        Some(trimmed.to_string())
    } else {
        let mut out = String::with_capacity(trimmed.len() * 2);
        for byte in trimmed.as_bytes() {
            out.push_str(&format!("{byte:02x}"));
        }
        Some(format!("h_{out}"))
    }
}

pub fn ensure_covers_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = COVERS_DIR.get() {
        return Ok(dir.clone());
    }
    let root = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用数据目录：{e}"))?;
    let covers = root.join("covers");
    fs::create_dir_all(&covers).map_err(|e| format!("无法创建封面目录：{e}"))?;
    let _ = COVERS_DIR.set(covers.clone());
    Ok(covers)
}

pub fn cover_file_path_fast(comic_id: &str) -> Option<PathBuf> {
    let dir = COVERS_DIR.get()?;
    let safe = sanitize_id(comic_id)?;
    Some(dir.join(format!("{safe}.img")))
}

pub fn write_cover_bytes(app: &tauri::AppHandle, comic_id: &str, bytes: &[u8]) -> Result<i64, String> {
    let dir = ensure_covers_dir(app)?;
    let safe = sanitize_id(comic_id).ok_or_else(|| "无效的漫画 ID".to_string())?;
    let path = dir.join(format!("{safe}.img"));
    if !path.exists() {
        // Direct write for brand-new covers avoids Windows Defender rename contention during bulk ops.
        fs::write(&path, bytes).map_err(|e| format!("写入封面失败：{e}"))?;
    } else {
        crate::atomic_write_file(&path, bytes).map_err(|e| format!("写入封面失败：{e}"))?;
    }
    Ok(now_ms().max(1))
}

pub fn update_comics_cover_meta(
    app: &tauri::AppHandle,
    db: &LibraryDb,
    comic_ids: &[String],
    cover_id: Option<&str>,
    cover_rev: i64,
) -> Result<(), String> {
    if comic_ids.is_empty() {
        return Ok(());
    }
    db.with_conn(app, |conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for id in comic_ids {
            let existing: Option<String> = {
                let mut stmt = tx
                    .prepare_cached("SELECT data_json FROM comics WHERE id = ?1")
                    .map_err(|e| e.to_string())?;
                stmt.query_row(params![id], |row| row.get(0))
                    .optional()
                    .map_err(|e| e.to_string())?
            };
            let Some(raw) = existing else { continue };
            let Ok(mut val) = serde_json::from_str::<Value>(&raw) else { continue };
            if let Some(obj) = val.as_object_mut() {
                if let Some(cid) = cover_id {
                    obj.insert("coverId".to_string(), Value::from(cid));
                } else {
                    obj.remove("coverId");
                }
                obj.remove("cover");
                obj.remove("coverRev");
            }
            let updated_json = serde_json::to_string(&val).map_err(|e| e.to_string())?;
            let mut upd = tx
                .prepare_cached("UPDATE comics SET data_json = ?1, cover_rev = ?2 WHERE id = ?3")
                .map_err(|e| e.to_string())?;
            upd.execute(params![updated_json, cover_rev, id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestRemapEntry {
    pub comic_id: String,
    pub old_root: String,
    pub new_root: String,
}

#[tauri::command]
pub fn library_remap_manifest_prefix(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
    remaps: Vec<ManifestRemapEntry>,
) -> Result<usize, String> {
    if remaps.is_empty() {
        return Ok(0);
    }
    db.with_conn(&app, |conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        for entry in remaps {
            let existing: Option<String> = {
                let mut stmt = tx
                    .prepare_cached("SELECT page_paths_json FROM comic_manifests WHERE comic_id = ?1")
                    .map_err(|e| e.to_string())?;
                stmt.query_row(params![&entry.comic_id], |row| row.get(0))
                    .optional()
                    .map_err(|e| e.to_string())?
            };
            let Some(raw) = existing else { continue };
            let Ok(paths) = serde_json::from_str::<Vec<String>>(&raw) else { continue };
            let old_norm = entry.old_root.replace('\\', "/").trim_end_matches('/').to_lowercase();
            let new_root = PathBuf::from(&entry.new_root);
            let remapped: Vec<String> = paths
                .into_iter()
                .map(|p| {
                    let p_norm = p.replace('\\', "/");
                    if p_norm.to_lowercase().starts_with(&format!("{old_norm}/")) {
                        let rel = &p_norm[old_norm.len() + 1..];
                        let mut target = new_root.clone();
                        for part in rel.split('/') {
                            if !part.is_empty() {
                                target.push(part);
                            }
                        }
                        target.to_string_lossy().to_string()
                    } else {
                        p
                    }
                })
                .collect();
            let json = serde_json::to_string(&remapped).map_err(|e| e.to_string())?;
            let mut upd = tx
                .prepare_cached("UPDATE comic_manifests SET page_paths_json = ?1 WHERE comic_id = ?2")
                .map_err(|e| e.to_string())?;
            upd.execute(params![json, &entry.comic_id])
                .map_err(|e| e.to_string())?;
            updated += 1;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    })
}

pub fn sniff_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "image/jpeg"
    }
}

fn decode_base64(input: &str) -> Option<Vec<u8>> {
    let mut table = [255u8; 256];
    for (idx, &ch) in b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        .iter()
        .enumerate()
    {
        table[ch as usize] = idx as u8;
    }
    table[b'-' as usize] = 62;
    table[b'_' as usize] = 63;

    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0u8;
    for &byte in input.as_bytes() {
        if byte.is_ascii_whitespace() {
            continue;
        }
        if byte == b'=' {
            break;
        }
        let val = table[byte as usize];
        if val == 255 {
            return None;
        }
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

fn encode_base64(raw: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut b64 = String::with_capacity((raw.len() + 2) / 3 * 4);
    for chunk in raw.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = *chunk.get(1).unwrap_or(&0) as usize;
        let b2 = *chunk.get(2).unwrap_or(&0) as usize;
        let n = (b0 << 16) | (b1 << 8) | b2;
        b64.push(TABLE[(n >> 18) & 63] as char);
        b64.push(TABLE[(n >> 12) & 63] as char);
        b64.push(if chunk.len() > 1 {
            TABLE[(n >> 6) & 63] as char
        } else {
            '='
        });
        b64.push(if chunk.len() > 2 {
            TABLE[n & 63] as char
        } else {
            '='
        });
    }
    b64
}

fn parse_data_url_bytes(data_url: &str) -> Option<Vec<u8>> {
    if !data_url.starts_with("data:") {
        return None;
    }
    let (header, body) = data_url.split_once(',')?;
    if header.contains(";base64") {
        decode_base64(body)
    } else {
        Some(body.as_bytes().to_vec())
    }
}

fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;
         CREATE TABLE IF NOT EXISTS meta (
             key TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS comics (
             id TEXT PRIMARY KEY,
             added_at INTEGER NOT NULL,
             last_read_at INTEGER NOT NULL,
             source_key TEXT,
             data_json TEXT NOT NULL,
             cover_rev INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX IF NOT EXISTS idx_comics_order ON comics(last_read_at DESC, added_at DESC);
         CREATE INDEX IF NOT EXISTS idx_comics_source_key ON comics(source_key);
         CREATE TABLE IF NOT EXISTS comic_manifests (
             comic_id TEXT PRIMARY KEY,
             page_paths_json TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS bookmarks (
             id TEXT PRIMARY KEY,
             comic_id TEXT NOT NULL,
             position REAL NOT NULL,
             label TEXT,
             created_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_bookmarks_comic ON bookmarks(comic_id);
         CREATE TABLE IF NOT EXISTS reading_sessions (
             id TEXT PRIMARY KEY,
             comic_id TEXT NOT NULL,
             started_at INTEGER NOT NULL,
             ended_at INTEGER NOT NULL,
             start_position REAL NOT NULL,
             end_position REAL NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_sessions_comic ON reading_sessions(comic_id, started_at DESC);",
    )
    .map_err(|e| format!("初始化 SQLite 书库失败：{e}"))
}

impl LibraryDb {
    pub fn with_conn<T>(
        &self,
        app: &tauri::AppHandle,
        f: impl FnOnce(&mut Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let _ = ensure_covers_dir(app)?;
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| "书库数据库连接繁忙".to_string())?;
        if guard.is_none() {
            let root = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("无法定位书库目录：{e}"))?;
            fs::create_dir_all(&root).map_err(|e| format!("无法创建书库目录：{e}"))?;
            let db_path = root.join("library.sqlite3");
            let conn = Connection::open(&db_path)
                .map_err(|e| format!("无法打开 SQLite 书库：{e}"))?;
            init_schema(&conn)?;
            *guard = Some(conn);
        }
        f(guard.as_mut().unwrap())
    }
}

pub fn upsert_comics_in_tx(
    app: &tauri::AppHandle,
    conn: &mut Connection,
    mut comics: Vec<Value>,
    prewritten_covers: &HashMap<String, i64>,
) -> Result<HashMap<String, i64>, String> {
    // Persist inline cover data URLs to disk BEFORE opening the SQLite write transaction.
    let mut disk_covers: HashMap<String, i64> = HashMap::new();
    for comic in &mut comics {
        let Some(obj) = comic.as_object_mut() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        if let Some(cover_str) = obj.get("cover").and_then(Value::as_str) {
            if cover_str.starts_with("data:") {
                if let Some(bytes) = parse_data_url_bytes(cover_str) {
                    if !bytes.is_empty() {
                        if let Ok(rev) = write_cover_bytes(app, &id, &bytes) {
                            disk_covers.insert(id, rev);
                        }
                    }
                }
            }
        }
        obj.remove("cover");
    }

    let tx = conn
        .transaction()
        .map_err(|e| format!("开启书库写入事务失败：{e}"))?;
    let mut updated_revs = HashMap::new();

    for mut comic in comics {
        let Some(obj) = comic.as_object_mut() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let added_at = obj.get("addedAt").and_then(Value::as_i64).unwrap_or_else(now_ms);
        let last_read_at = obj.get("lastReadAt").and_then(Value::as_i64).unwrap_or(0);
        let source_key = obj
            .get("sourceKey")
            .and_then(Value::as_str)
            .map(str::to_string);

        let next_cover_rev = disk_covers
            .get(&id)
            .copied()
            .or_else(|| prewritten_covers.get(&id).copied());

        // Strip large `source.pagePaths` from the main table into `comic_manifests`
        let mut manifest_json: Option<String> = None;
        if let Some(source_obj) = obj.get_mut("source").and_then(Value::as_object_mut) {
            let is_native_dir = source_obj.get("type").and_then(Value::as_str) == Some("native-dir");
            if let Some(pages_val) = source_obj.remove("pagePaths") {
                if is_native_dir {
                    if let Some(arr) = pages_val.as_array() {
                        if !arr.is_empty() {
                            if !obj.contains_key("totalPages") {
                                obj.insert("totalPages".to_string(), Value::from(arr.len() as u64));
                            }
                            manifest_json = serde_json::to_string(&pages_val).ok();
                        }
                    }
                } else {
                    source_obj.insert("pagePaths".to_string(), pages_val);
                }
            }
        }

        let existing_rev: i64 = {
            let mut stmt = tx
                .prepare_cached("SELECT cover_rev FROM comics WHERE id = ?1")
                .map_err(|e| e.to_string())?;
            stmt.query_row(params![&id], |row| row.get(0))
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or(0)
        };

        let final_rev = next_cover_rev
            .or_else(|| {
                obj.get("coverRev")
                    .and_then(Value::as_i64)
                    .filter(|&r| r > 0)
            })
            .unwrap_or(existing_rev);
        obj.remove("coverRev");

        let data_json = serde_json::to_string(obj)
            .map_err(|e| format!("序列化书目失败：{e}"))?;

        {
            let mut stmt = tx
                .prepare_cached(
                    "INSERT INTO comics (id, added_at, last_read_at, source_key, data_json, cover_rev)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(id) DO UPDATE SET
                       added_at = excluded.added_at,
                       last_read_at = excluded.last_read_at,
                       source_key = excluded.source_key,
                       data_json = excluded.data_json,
                       cover_rev = excluded.cover_rev",
                )
                .map_err(|e| format!("准备书目写入语句失败：{e}"))?;
            stmt.execute(params![&id, added_at, last_read_at, source_key, data_json, final_rev])
                .map_err(|e| format!("写入书目记录失败：{e}"))?;
        }

        if let Some(manifest) = manifest_json {
            tx.execute(
                "INSERT INTO comic_manifests (comic_id, page_paths_json)
                 VALUES (?1, ?2)
                 ON CONFLICT(comic_id) DO UPDATE SET page_paths_json = excluded.page_paths_json",
                params![&id, manifest],
            )
            .map_err(|e| format!("写入目录页清单失败：{e}"))?;
        }

        if final_rev > 0 {
            updated_revs.insert(id, final_rev);
        }
    }

    tx.commit().map_err(|e| format!("提交书库事务失败：{e}"))?;
    Ok(updated_revs)
}

#[tauri::command]
pub fn library_load_snapshot(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
) -> Result<LibrarySnapshot, String> {
    db.with_conn(&app, |conn| {
        let migrated: Option<String> = conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'idb_migrated_v1'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let mut stmt = conn
            .prepare("SELECT data_json, cover_rev FROM comics ORDER BY last_read_at DESC, added_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                let raw: String = row.get(0)?;
                let rev: i64 = row.get(1)?;
                Ok((raw, rev))
            })
            .map_err(|e| e.to_string())?;

        let mut comics = Vec::new();
        for item in rows {
            let (raw, rev) = item.map_err(|e| e.to_string())?;
            if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
                if rev > 0 {
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("coverRev".to_string(), Value::from(rev));
                    }
                }
                comics.push(val);
            }
        }

        let mut bm_stmt = conn
            .prepare("SELECT id, comic_id, position, label, created_at FROM bookmarks ORDER BY created_at DESC")
            .map_err(|e| e.to_string())?;
        let bm_rows = bm_stmt
            .query_map([], |row| {
                Ok(BookmarkRecord {
                    id: row.get(0)?,
                    comic_id: row.get(1)?,
                    position: row.get(2)?,
                    label: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut bookmarks = Vec::new();
        for bm in bm_rows {
            bookmarks.push(bm.map_err(|e| e.to_string())?);
        }

        Ok(LibrarySnapshot {
            migrated: migrated.as_deref() == Some("1") || !comics.is_empty(),
            comics,
            bookmarks,
        })
    })
}

#[tauri::command]
pub fn library_mark_migrated(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
) -> Result<(), String> {
    db.with_conn(&app, |conn| {
        conn.execute(
            "INSERT INTO meta (key, value) VALUES ('idb_migrated_v1', '1')
             ON CONFLICT(key) DO UPDATE SET value = '1'",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command]
pub fn library_upsert_comics(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
    comics: Vec<Value>,
) -> Result<HashMap<String, i64>, String> {
    db.with_conn(&app, |conn| {
        upsert_comics_in_tx(&app, conn, comics, &HashMap::new())
    })
}

#[tauri::command]
pub fn library_delete_comics(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
    ids: Vec<String>,
) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let covers_dir = ensure_covers_dir(&app)?;
    db.with_conn(&app, |conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for id in &ids {
            tx.execute("DELETE FROM comics WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM comic_manifests WHERE comic_id = ?1", params![id])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM bookmarks WHERE comic_id = ?1", params![id])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM reading_sessions WHERE comic_id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })?;
    for id in &ids {
        if let Some(safe) = sanitize_id(id) {
            let _ = fs::remove_file(covers_dir.join(format!("{safe}.img")));
        }
    }
    Ok(())
}

#[tauri::command]
pub fn library_clear_all(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
) -> Result<(), String> {
    let covers_dir = ensure_covers_dir(&app)?;
    db.with_conn(&app, |conn| {
        conn.execute_batch(
            "DELETE FROM comics;
             DELETE FROM comic_manifests;
             DELETE FROM bookmarks;
             DELETE FROM reading_sessions;
             INSERT INTO meta (key, value) VALUES ('idb_migrated_v1', '1')
               ON CONFLICT(key) DO UPDATE SET value = '1';",
        )
        .map_err(|e| e.to_string())
    })?;
    if let Ok(entries) = fs::read_dir(&covers_dir) {
        for entry in entries.flatten() {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(())
}

#[tauri::command]
pub fn library_get_page_paths(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
    comic_id: String,
    root_path: Option<String>,
) -> Result<Vec<String>, String> {
    let stored = db.with_conn(&app, |conn| {
        conn.query_row(
            "SELECT page_paths_json FROM comic_manifests WHERE comic_id = ?1",
            params![&comic_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    })?;
    if let Some(raw) = stored {
        if let Ok(paths) = serde_json::from_str::<Vec<String>>(&raw) {
            if !paths.is_empty() {
                return Ok(paths);
            }
        }
    }
    if let Some(root) = root_path {
        let dir = Path::new(&root);
        if dir.is_dir() {
            let mut pages = Vec::new();
            if let Ok(entries) = fs::read_dir(dir) {
                for entry in entries.flatten() {
                    if entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
                        let p = entry.path();
                        let s = p.to_string_lossy().to_string();
                        if crate::is_image_name(&s) {
                            pages.push(s);
                        }
                    }
                }
            }
            pages.sort_by(|a, b| natord::compare(a, b));
            return Ok(pages);
        }
    }
    Ok(Vec::new())
}

#[tauri::command]
pub fn library_get_cover_data_url(
    app: tauri::AppHandle,
    comic_id: String,
) -> Result<Option<String>, String> {
    let dir = ensure_covers_dir(&app)?;
    let Some(safe) = sanitize_id(&comic_id) else {
        return Ok(None);
    };
    let path = dir.join(format!("{safe}.img"));
    if !path.is_file() {
        return Ok(None);
    }
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    if bytes.is_empty() {
        return Ok(None);
    }
    let mime = sniff_image_mime(&bytes);
    let b64 = encode_base64(&bytes);
    Ok(Some(format!("data:{mime};base64,{b64}")))
}

#[tauri::command]
pub fn library_put_bookmark(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
    bookmark: BookmarkRecord,
) -> Result<(), String> {
    db.with_conn(&app, |conn| {
        conn.execute(
            "INSERT INTO bookmarks (id, comic_id, position, label, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
               comic_id = excluded.comic_id,
               position = excluded.position,
               label = excluded.label,
               created_at = excluded.created_at",
            params![
                bookmark.id,
                bookmark.comic_id,
                bookmark.position,
                bookmark.label,
                bookmark.created_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command]
pub fn library_put_bookmarks_bulk(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
    bookmarks: Vec<BookmarkRecord>,
) -> Result<(), String> {
    if bookmarks.is_empty() {
        return Ok(());
    }
    db.with_conn(&app, |conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for bm in bookmarks {
            tx.execute(
                "INSERT INTO bookmarks (id, comic_id, position, label, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET
                   comic_id = excluded.comic_id,
                   position = excluded.position,
                   label = excluded.label,
                   created_at = excluded.created_at",
                params![bm.id, bm.comic_id, bm.position, bm.label, bm.created_at],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn library_delete_bookmark(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
    id: String,
) -> Result<(), String> {
    db.with_conn(&app, |conn| {
        conn.execute("DELETE FROM bookmarks WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command]
pub fn library_put_session(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
    session: ReadingSessionRecord,
    max_per_comic: Option<usize>,
) -> Result<(), String> {
    db.with_conn(&app, |conn| {
        conn.execute(
            "INSERT INTO reading_sessions (id, comic_id, started_at, ended_at, start_position, end_position)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
               ended_at = excluded.ended_at,
               end_position = excluded.end_position",
            params![
                &session.id,
                &session.comic_id,
                session.started_at,
                session.ended_at,
                session.start_position,
                session.end_position
            ],
        )
        .map_err(|e| e.to_string())?;
        if let Some(keep) = max_per_comic.filter(|&k| k > 0) {
            let _ = conn.execute(
                "DELETE FROM reading_sessions
                 WHERE comic_id = ?1 AND id NOT IN (
                     SELECT id FROM reading_sessions
                     WHERE comic_id = ?1
                     ORDER BY started_at DESC
                     LIMIT ?2
                 )",
                params![&session.comic_id, keep as i64],
            );
        }
        Ok(())
    })
}

#[tauri::command]
pub fn library_put_sessions_bulk(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
    sessions: Vec<ReadingSessionRecord>,
) -> Result<(), String> {
    if sessions.is_empty() {
        return Ok(());
    }
    db.with_conn(&app, |conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for s in sessions {
            tx.execute(
                "INSERT INTO reading_sessions (id, comic_id, started_at, ended_at, start_position, end_position)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET
                   ended_at = excluded.ended_at,
                   end_position = excluded.end_position",
                params![
                    s.id,
                    s.comic_id,
                    s.started_at,
                    s.ended_at,
                    s.start_position,
                    s.end_position
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn library_get_sessions(
    app: tauri::AppHandle,
    db: tauri::State<'_, LibraryDb>,
) -> Result<Vec<ReadingSessionRecord>, String> {
    db.with_conn(&app, |conn| {
        let mut stmt = conn
            .prepare("SELECT id, comic_id, started_at, ended_at, start_position, end_position FROM reading_sessions")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(ReadingSessionRecord {
                    id: row.get(0)?,
                    comic_id: row.get(1)?,
                    started_at: row.get(2)?,
                    ended_at: row.get(3)?,
                    start_position: row.get(4)?,
                    end_position: row.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        Ok(out)
    })
}
