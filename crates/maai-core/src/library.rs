use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::{
    archive::{is_image_name, is_supported_book_ext},
    atomic_write_file,
    comic_info::ComicInfoMeta,
    error::Result,
    remote::RemoteSourceConfig,
};

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookRecord {
    pub id: String,
    pub title: String,
    pub series: Option<String>,
    pub author: Option<String>,
    pub summary: Option<String>,
    pub tags: Vec<String>,
    pub year: Option<u32>,
    pub format: String,
    pub source_type: String, // "local-file" | "local-dir" | "remote-lan" | "remote-webdav" | "remote-smb"
    pub source_path: String,
    pub remote_source_id: Option<String>,
    pub page_count: u32,
    pub current_page: u32,
    pub scroll_offset: f64,
    pub read_direction: String, // "rtl" | "ltr"
    #[serde(default)]
    pub spread_offset: i32, // 0 = pair from page 0, 1 = show cover page solo
    #[serde(default = "default_true")]
    pub auto_spread: bool,  // auto-detect wide landscape spread pages
    pub favorite: bool,
    pub cover_id: Option<String>,
    pub cover_rev: i64,
    pub added_at: i64,
    pub last_read_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkRecord {
    pub id: String,
    pub book_id: String,
    pub page: u32,
    pub scroll_offset: f64,
    pub label: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressSyncItem {
    pub book_id: String,
    pub source_key: String,
    pub current_page: u32,
    pub page_count: u32,
    pub scroll_offset: f64,
    pub last_read_at: i64,
    pub favorite: bool,
}

pub struct LibraryDb {
    data_dir: PathBuf,
    covers_dir: PathBuf,
    conn: Mutex<Connection>,
}

impl LibraryDb {
    pub fn open(data_dir: impl AsRef<Path>) -> Result<Self> {
        let data_dir = data_dir.as_ref().to_path_buf();
        let covers_dir = data_dir.join("covers");
        fs::create_dir_all(&covers_dir)?;
        let db_path = data_dir.join("library.db");
        let conn = Connection::open(&db_path)?;
        init_schema(&conn)?;
        Ok(Self {
            data_dir,
            covers_dir,
            conn: Mutex::new(conn),
        })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn covers_dir(&self) -> &Path {
        &self.covers_dir
    }

    pub fn cover_path(&self, cover_id: &str) -> Option<PathBuf> {
        let clean = sanitize_id(cover_id)?;
        Some(self.covers_dir.join(format!("{clean}.img")))
    }

    pub fn write_cover_bytes(&self, cover_id: &str, bytes: &[u8]) -> std::result::Result<i64, String> {
        let path = self
            .cover_path(cover_id)
            .ok_or_else(|| "invalid cover id".to_string())?;
        atomic_write_file(&path, bytes).map_err(|e| e.to_string())?;
        Ok(now_ms())
    }

    pub fn update_comics_cover_meta(
        &self,
        book_ids: &[String],
        cover_id: Option<&str>,
        rev: i64,
    ) -> std::result::Result<(), String> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for id in book_ids {
            tx.execute(
                "UPDATE books SET cover_id = COALESCE(?1, cover_id), cover_rev = ?2, updated_at = ?3 WHERE id = ?4",
                params![cover_id, rev, now_ms(), id],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_book(&self, book: &BookRecord) -> Result<()> {
        let tags_json = serde_json::to_string(&book.tags).unwrap_or_else(|_| "[]".into());
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO books (
                id, title, series, author, summary, tags_json, year, format,
                source_type, source_path, remote_source_id, page_count,
                current_page, scroll_offset, read_direction, favorite,
                cover_id, cover_rev, added_at, last_read_at, updated_at,
                spread_offset, auto_spread
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23)
            ON CONFLICT(id) DO UPDATE SET
                title=excluded.title,
                series=COALESCE(excluded.series, books.series),
                author=COALESCE(excluded.author, books.author),
                summary=COALESCE(excluded.summary, books.summary),
                tags_json=excluded.tags_json,
                year=COALESCE(excluded.year, books.year),
                page_count=MAX(books.page_count, excluded.page_count),
                current_page=CASE WHEN excluded.last_read_at >= books.last_read_at THEN excluded.current_page ELSE books.current_page END,
                scroll_offset=CASE WHEN excluded.last_read_at >= books.last_read_at THEN excluded.scroll_offset ELSE books.scroll_offset END,
                last_read_at=MAX(books.last_read_at, excluded.last_read_at),
                favorite=excluded.favorite,
                cover_id=COALESCE(excluded.cover_id, books.cover_id),
                cover_rev=MAX(books.cover_rev, excluded.cover_rev),
                updated_at=excluded.updated_at",
            params![
                book.id,
                book.title,
                book.series,
                book.author,
                book.summary,
                tags_json,
                book.year,
                book.format,
                book.source_type,
                book.source_path,
                book.remote_source_id,
                book.page_count,
                book.current_page,
                book.scroll_offset,
                book.read_direction,
                if book.favorite { 1i64 } else { 0i64 },
                book.cover_id,
                book.cover_rev,
                book.added_at,
                book.last_read_at,
                book.updated_at,
                book.spread_offset,
                if book.auto_spread { 1i64 } else { 0i64 },
            ],
        )?;
        Ok(())
    }

    pub fn count_books(&self) -> Result<usize> {
        let conn = self.conn.lock();
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM books", [], |r| r.get(0))?;
        Ok(n.max(0) as usize)
    }

    pub fn list_books(&self, query: Option<&str>, limit: usize, offset: usize) -> Result<Vec<BookRecord>> {
        let conn = self.conn.lock();
        let q = query.map(str::trim).filter(|s| !s.is_empty());
        let mut out = Vec::new();
        if let Some(q_str) = q {
            let pattern = format!("%{q_str}%");
            let mut stmt = conn.prepare(
                "SELECT id, title, series, author, summary, tags_json, year, format,
                        source_type, source_path, remote_source_id, page_count,
                        current_page, scroll_offset, read_direction, favorite,
                        cover_id, cover_rev, added_at, last_read_at, updated_at,
                        spread_offset, auto_spread
                 FROM books
                 WHERE title LIKE ?1 OR series LIKE ?1 OR author LIKE ?1 OR tags_json LIKE ?1
                 ORDER BY last_read_at DESC, added_at DESC
                 LIMIT ?2 OFFSET ?3",
            )?;
            let rows = stmt.query_map(params![pattern, limit as i64, offset as i64], row_to_book)?;
            for r in rows {
                out.push(r?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT id, title, series, author, summary, tags_json, year, format,
                        source_type, source_path, remote_source_id, page_count,
                        current_page, scroll_offset, read_direction, favorite,
                        cover_id, cover_rev, added_at, last_read_at, updated_at,
                        spread_offset, auto_spread
                 FROM books
                 ORDER BY last_read_at DESC, added_at DESC
                 LIMIT ?1 OFFSET ?2",
            )?;
            let rows = stmt.query_map(params![limit as i64, offset as i64], row_to_book)?;
            for r in rows {
                out.push(r?);
            }
        }
        Ok(out)
    }

    pub fn get_book(&self, id: &str) -> Result<Option<BookRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT id, title, series, author, summary, tags_json, year, format,
                    source_type, source_path, remote_source_id, page_count,
                    current_page, scroll_offset, read_direction, favorite,
                    cover_id, cover_rev, added_at, last_read_at, updated_at,
                    spread_offset, auto_spread
             FROM books WHERE id = ?1",
        )?;
        Ok(stmt.query_row(params![id], row_to_book).optional()?)
    }

    pub fn delete_book(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM books WHERE id = ?1", params![id])?;
        conn.execute("DELETE FROM bookmarks WHERE book_id = ?1", params![id])?;
        Ok(())
    }

    pub fn update_progress(
        &self,
        book_id: &str,
        current_page: u32,
        page_count: Option<u32>,
        scroll_offset: f64,
    ) -> Result<()> {
        let ts = now_ms();
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE books
             SET current_page = ?1,
                 page_count = COALESCE(?2, page_count),
                 scroll_offset = ?3,
                 last_read_at = ?4,
                 updated_at = ?4
             WHERE id = ?5",
            params![current_page, page_count, scroll_offset, ts, book_id],
        )?;
        Ok(())
    }

    pub fn toggle_favorite(&self, book_id: &str) -> Result<bool> {
        let conn = self.conn.lock();
        let current: i64 = conn
            .query_row(
                "SELECT favorite FROM books WHERE id = ?1",
                params![book_id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let next = if current == 0 { 1i64 } else { 0i64 };
        conn.execute(
            "UPDATE books SET favorite = ?1, updated_at = ?2 WHERE id = ?3",
            params![next, now_ms(), book_id],
        )?;
        Ok(next == 1)
    }

    /// Merge incoming progress items from a LAN peer or mobile device (last-write-wins by `last_read_at`).
    pub fn merge_progress(&self, items: &[ProgressSyncItem]) -> Result<Vec<ProgressSyncItem>> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        for item in items {
            tx.execute(
                "UPDATE books
                 SET current_page = CASE WHEN ?1 > last_read_at THEN ?2 ELSE current_page END,
                     scroll_offset = CASE WHEN ?1 > last_read_at THEN ?3 ELSE scroll_offset END,
                     page_count = MAX(page_count, ?4),
                     favorite = CASE WHEN ?1 > last_read_at THEN ?5 ELSE favorite END,
                     last_read_at = MAX(last_read_at, ?1),
                     updated_at = MAX(updated_at, ?1)
                 WHERE id = ?6 OR source_path = ?7",
                params![
                    item.last_read_at,
                    item.current_page,
                    item.scroll_offset,
                    item.page_count,
                    if item.favorite { 1i64 } else { 0i64 },
                    item.book_id,
                    item.source_key,
                ],
            )?;
        }
        tx.commit()?;

        // Return current authoritative state for all books
        let mut stmt = conn.prepare(
            "SELECT id, source_path, current_page, page_count, scroll_offset, last_read_at, favorite
             FROM books WHERE last_read_at > 0 OR favorite = 1",
        )?;
        let mut merged = Vec::new();
        let rows = stmt.query_map([], |r| {
            Ok(ProgressSyncItem {
                book_id: r.get(0)?,
                source_key: r.get(1)?,
                current_page: r.get(2)?,
                page_count: r.get(3)?,
                scroll_offset: r.get(4)?,
                last_read_at: r.get(5)?,
                favorite: r.get::<_, i64>(6)? != 0,
            })
        })?;
        for row in rows {
            merged.push(row?);
        }
        Ok(merged)
    }

    pub fn put_bookmark(&self, bm: &BookmarkRecord) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            "INSERT OR REPLACE INTO bookmarks (id, book_id, page, scroll_offset, label, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![bm.id, bm.book_id, bm.page, bm.scroll_offset, bm.label, bm.created_at],
        )?;
        Ok(())
    }

    pub fn list_bookmarks(&self, book_id: &str) -> Result<Vec<BookmarkRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT id, book_id, page, scroll_offset, label, created_at
             FROM bookmarks WHERE book_id = ?1 ORDER BY page ASC, created_at DESC",
        )?;
        let mut out = Vec::new();
        let rows = stmt.query_map(params![book_id], |r| {
            Ok(BookmarkRecord {
                id: r.get(0)?,
                book_id: r.get(1)?,
                page: r.get(2)?,
                scroll_offset: r.get(3)?,
                label: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn save_remote_source(&self, cfg: &RemoteSourceConfig) -> Result<()> {
        let json = serde_json::to_string(cfg).map_err(|e| crate::error::MaaiError::Other(e.to_string()))?;
        let conn = self.conn.lock();
        conn.execute(
            "INSERT OR REPLACE INTO remote_sources (id, name, kind, config_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![cfg.id(), cfg.name(), cfg.kind_str(), json, now_ms()],
        )?;
        Ok(())
    }

    pub fn list_remote_sources(&self) -> Result<Vec<RemoteSourceConfig>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare("SELECT config_json FROM remote_sources ORDER BY updated_at DESC")?;
        let mut out = Vec::new();
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        for row in rows {
            let s = row?;
            if let Ok(cfg) = serde_json::from_str::<RemoteSourceConfig>(&s) {
                out.push(cfg);
            }
        }
        Ok(out)
    }

    pub fn delete_remote_source(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM remote_sources WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> Option<String> {
        let conn = self.conn.lock();
        conn.query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![key],
            |r| r.get(0),
        )
        .ok()
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES (?1, ?2)",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn reset_progress(&self, book_id: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE books SET current_page = 0, scroll_offset = 0.0, last_read_at = 0, updated_at = ?1 WHERE id = ?2",
            params![now_ms(), book_id],
        )?;
        Ok(())
    }

    pub fn update_book_meta(
        &self,
        book_id: &str,
        title: &str,
        series: Option<&str>,
        author: Option<&str>,
        summary: Option<&str>,
        tags: &[String],
        year: Option<u32>,
    ) -> Result<()> {
        let tags_json = serde_json::to_string(tags).unwrap_or_else(|_| "[]".into());
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE books
             SET title = ?1, series = ?2, author = ?3, summary = ?4, tags_json = ?5, year = ?6, updated_at = ?7
             WHERE id = ?8",
            params![title, series, author, summary, tags_json, year, now_ms(), book_id],
        )?;
        Ok(())
    }

    pub fn delete_bookmark(&self, bookmark_id: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM bookmarks WHERE id = ?1", params![bookmark_id])?;
        Ok(())
    }

    pub fn list_all_bookmarks(&self) -> Result<Vec<BookmarkRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT id, book_id, page, scroll_offset, label, created_at
             FROM bookmarks ORDER BY created_at DESC LIMIT 500",
        )?;
        let mut out = Vec::new();
        let rows = stmt.query_map([], |r| {
            Ok(BookmarkRecord {
                id: r.get(0)?,
                book_id: r.get(1)?,
                page: r.get(2)?,
                scroll_offset: r.get(3)?,
                label: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn clear_all_books(&self) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM books", [])?;
        conn.execute("DELETE FROM bookmarks", [])?;
        Ok(())
    }

    pub fn update_book_layout(
        &self,
        book_id: &str,
        read_direction: Option<&str>,
        spread_offset: Option<i32>,
        auto_spread: Option<bool>,
    ) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE books
             SET read_direction = COALESCE(?1, read_direction),
                 spread_offset = COALESCE(?2, spread_offset),
                 auto_spread = COALESCE(?3, auto_spread),
                 updated_at = ?4
             WHERE id = ?5",
            params![
                read_direction,
                spread_offset,
                auto_spread.map(|b| if b { 1i64 } else { 0i64 }),
                now_ms(),
                book_id
            ],
        )?;
        Ok(())
    }

    pub fn update_book_source_path(&self, book_id: &str, new_path: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE books SET source_path = ?1, updated_at = ?2 WHERE id = ?3",
            params![new_path, now_ms(), book_id],
        )?;
        Ok(())
    }

    pub fn batch_update_books(
        &self,
        ids: &[String],
        series: Option<&str>,
        author: Option<&str>,
        add_tags: &[String],
        remove_tags: &[String],
    ) -> Result<usize> {
        let mut updated = 0usize;
        for id in ids {
            let Some(mut book) = self.get_book(id)? else {
                continue;
            };
            if let Some(s) = series {
                book.series = if s.trim().is_empty() { None } else { Some(s.trim().to_string()) };
            }
            if let Some(a) = author {
                book.author = if a.trim().is_empty() { None } else { Some(a.trim().to_string()) };
            }
            if !remove_tags.is_empty() {
                book.tags.retain(|t| !remove_tags.iter().any(|r| r.eq_ignore_ascii_case(t)));
            }
            for tag in add_tags {
                let clean = tag.trim();
                if !clean.is_empty() && !book.tags.iter().any(|t| t.eq_ignore_ascii_case(clean)) {
                    book.tags.push(clean.to_string());
                }
            }
            self.update_book_meta(
                &book.id,
                &book.title,
                book.series.as_deref(),
                book.author.as_deref(),
                book.summary.as_deref(),
                &book.tags,
                book.year,
            )?;
            updated += 1;
        }
        Ok(updated)
    }

    pub fn batch_delete_books(&self, ids: &[String]) -> Result<usize> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        let mut count = 0usize;
        for id in ids {
            count += tx.execute("DELETE FROM books WHERE id = ?1", params![id])?;
            let _ = tx.execute("DELETE FROM bookmarks WHERE book_id = ?1", params![id]);
        }
        tx.commit()?;
        Ok(count)
    }

    pub fn export_backup_json(&self) -> Result<String> {
        let books = self.list_books(None, 50_000, 0)?;
        let bookmarks = self.list_all_bookmarks()?;
        let remotes = self.list_remote_sources()?;
        let watched: Vec<String> = self
            .get_setting("watched_folders")
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let reader_settings: serde_json::Value = self
            .get_setting("reader_settings")
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or(serde_json::Value::Null);
        let book_overrides: serde_json::Value = self
            .get_setting("book_reader_overrides")
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| serde_json::json!({}));
        let library_prefs: serde_json::Value = self
            .get_setting("library_prefs")
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or(serde_json::Value::Null);
        let payload = serde_json::json!({
            "version": 3,
            "exportedAt": now_ms(),
            "books": books,
            "bookmarks": bookmarks,
            "remoteSources": remotes,
            "watchedFolders": watched,
            "readerSettings": reader_settings,
            "bookReaderOverrides": book_overrides,
            "libraryPrefs": library_prefs,
            "themeMode": self.get_setting("theme.mode"),
            "themePalette": self.get_setting("theme.palette"),
            "locale": self.get_setting("locale"),
        });
        serde_json::to_string_pretty(&payload)
            .map_err(|e| crate::error::MaaiError::Other(e.to_string()))
    }

    /// Export a lightweight, cross-device WebDAV sync snapshot (progress, bookmarks, settings & overrides;
    /// excludes device-local absolute paths and binary images).
    pub fn export_sync_snapshot_json(&self) -> Result<String> {
        let books = self.list_books(None, 50_000, 0)?;
        let bookmarks = self.list_all_bookmarks()?;
        let reader_settings: serde_json::Value = self
            .get_setting("reader_settings")
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or(serde_json::Value::Null);
        let book_overrides: serde_json::Value = self
            .get_setting("book_reader_overrides")
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| serde_json::json!({}));
        let sync_books: Vec<serde_json::Value> = books
            .iter()
            .filter(|b| b.last_read_at > 0 || b.current_page > 0 || b.favorite || b.spread_offset != 0 || !b.auto_spread)
            .map(|b| {
                let file_name = Path::new(&b.source_path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                serde_json::json!({
                    "id": b.id,
                    "title": b.title,
                    "fileName": file_name,
                    "format": b.format,
                    "pageCount": b.page_count,
                    "currentPage": b.current_page,
                    "scrollOffset": b.scroll_offset,
                    "readDirection": b.read_direction,
                    "spreadOffset": b.spread_offset,
                    "autoSpread": b.auto_spread,
                    "favorite": b.favorite,
                    "lastReadAt": b.last_read_at,
                })
            })
            .collect();
        let payload = serde_json::json!({
            "kind": "maai-sync",
            "version": 1,
            "syncedAt": now_ms(),
            "books": sync_books,
            "bookmarks": bookmarks,
            "readerSettings": reader_settings,
            "bookReaderOverrides": book_overrides,
            "themeMode": self.get_setting("theme.mode"),
            "themePalette": self.get_setting("theme.palette"),
            "locale": self.get_setting("locale"),
        });
        serde_json::to_string_pretty(&payload)
            .map_err(|e| crate::error::MaaiError::Other(e.to_string()))
    }

    /// Smart last-write-wins merge of a remote WebDAV sync snapshot into the local SQLite database.
    /// Matches books by exact `id` first, then by `(fileName, format)` or `(title, format)` so PC &
    /// Android with different folder roots still sync reading progress and bookmarks seamlessly!
    /// Returns `(updated_books, merged_bookmarks)`.
    pub fn merge_sync_snapshot_json(&self, raw_json: &str) -> Result<(usize, usize)> {
        let val: serde_json::Value = serde_json::from_str(raw_json)
            .map_err(|e| crate::error::MaaiError::Other(format!("Invalid sync JSON: {e}")))?;

        let local_books = self.list_books(None, 50_000, 0)?;
        let mut by_id = std::collections::HashMap::<String, BookRecord>::new();
        let mut by_file = std::collections::HashMap::<(String, String), String>::new();
        let mut by_title = std::collections::HashMap::<(String, String), String>::new();
        for b in local_books {
            let fname = Path::new(&b.source_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let fmt = b.format.to_ascii_lowercase();
            if !fname.is_empty() {
                by_file.entry((fname, fmt.clone())).or_insert_with(|| b.id.clone());
            }
            by_title
                .entry((b.title.trim().to_ascii_lowercase(), fmt))
                .or_insert_with(|| b.id.clone());
            by_id.insert(b.id.clone(), b);
        }

        // Map remote book ID -> matched local book ID so bookmarks & overrides follow cross-device matches
        let mut id_remap = std::collections::HashMap::<String, String>::new();
        let mut updated_books = 0usize;

        if let Some(arr) = val.get("books").and_then(|v| v.as_array()) {
            let conn = self.conn.lock();
            for item in arr {
                let remote_id = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let remote_title = item.get("title").and_then(|v| v.as_str()).unwrap_or("");
                let remote_file = item.get("fileName").and_then(|v| v.as_str()).unwrap_or("");
                let remote_fmt = item.get("format").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();

                let local_id = if by_id.contains_key(remote_id) {
                    Some(remote_id.to_string())
                } else if !remote_file.is_empty() {
                    by_file
                        .get(&(remote_file.to_ascii_lowercase(), remote_fmt.clone()))
                        .cloned()
                        .or_else(|| {
                            by_title
                                .get(&(remote_title.trim().to_ascii_lowercase(), remote_fmt.clone()))
                                .cloned()
                        })
                } else {
                    by_title
                        .get(&(remote_title.trim().to_ascii_lowercase(), remote_fmt))
                        .cloned()
                };

                let Some(lid) = local_id else {
                    continue;
                };
                if !remote_id.is_empty() {
                    id_remap.insert(remote_id.to_string(), lid.clone());
                }
                let Some(local) = by_id.get(&lid) else {
                    continue;
                };
                let remote_last_read = item.get("lastReadAt").and_then(|v| v.as_i64()).unwrap_or(0);
                let remote_page = item.get("currentPage").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let remote_scroll = item.get("scrollOffset").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let remote_fav = item.get("favorite").and_then(|v| v.as_bool()).unwrap_or(false);
                let remote_dir = item.get("readDirection").and_then(|v| v.as_str());
                let remote_off = item.get("spreadOffset").and_then(|v| v.as_i64()).map(|n| n as i32);
                let remote_auto = item.get("autoSpread").and_then(|v| v.as_bool());

                if remote_last_read > local.last_read_at {
                    let _ = conn.execute(
                        "UPDATE books
                         SET current_page = ?1,
                             scroll_offset = ?2,
                             favorite = ?3,
                             last_read_at = ?4,
                             read_direction = COALESCE(?5, read_direction),
                             spread_offset = COALESCE(?6, spread_offset),
                             auto_spread = COALESCE(?7, auto_spread),
                             updated_at = ?8
                         WHERE id = ?9",
                        params![
                            remote_page,
                            remote_scroll,
                            if remote_fav { 1i64 } else { 0i64 },
                            remote_last_read,
                            remote_dir,
                            remote_off,
                            remote_auto.map(|b| if b { 1i64 } else { 0i64 }),
                            now_ms(),
                            lid,
                        ],
                    );
                    updated_books += 1;
                } else if remote_fav && !local.favorite {
                    let _ = conn.execute(
                        "UPDATE books SET favorite = 1, updated_at = ?1 WHERE id = ?2",
                        params![now_ms(), lid],
                    );
                    updated_books += 1;
                }
            }
        }

        // Union bookmarks (preserving local bookmarks and importing any missing remote ones)
        let existing_bms = self.list_all_bookmarks().unwrap_or_default();
        let mut seen_bm = std::collections::HashSet::<(String, u32)>::new();
        for b in &existing_bms {
            seen_bm.insert((b.book_id.clone(), b.page));
        }
        let mut merged_bms = 0usize;
        if let Some(arr) = val.get("bookmarks").and_then(|v| v.as_array()) {
            for item in arr {
                if let Ok(mut bm) = serde_json::from_value::<BookmarkRecord>(item.clone()) {
                    let target_book_id = id_remap
                        .get(&bm.book_id)
                        .cloned()
                        .unwrap_or_else(|| bm.book_id.clone());
                    if !by_id.contains_key(&target_book_id) {
                        continue;
                    }
                    if seen_bm.insert((target_book_id.clone(), bm.page)) {
                        bm.book_id = target_book_id;
                        if self.put_bookmark(&bm).is_ok() {
                            merged_bms += 1;
                        }
                    }
                }
            }
        }

        // Merge per-book reader overrides (union: keep local, pull missing remote entries)
        if let Some(remote_ov) = val.get("bookReaderOverrides").and_then(|v| v.as_object()) {
            let mut local_ov: serde_json::Map<String, serde_json::Value> = self
                .get_setting("book_reader_overrides")
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let mut changed = false;
            for (rk, rv) in remote_ov {
                let target_k = id_remap.get(rk).cloned().unwrap_or_else(|| rk.clone());
                if !local_ov.contains_key(&target_k) {
                    local_ov.insert(target_k, rv.clone());
                    changed = true;
                }
            }
            if changed {
                if let Ok(s) = serde_json::to_string(&local_ov) {
                    let _ = self.set_setting("book_reader_overrides", &s);
                }
            }
        }

        // Apply remote reader_settings only when remote snapshot is newer than our last local edit
        let remote_ts = val.get("syncedAt").and_then(|v| v.as_i64()).unwrap_or(0);
        let local_settings_ts = self
            .get_setting("reader_settings.updated_at")
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        if remote_ts > local_settings_ts {
            if let Some(rs) = val.get("readerSettings").filter(|v| v.is_object()) {
                if let Ok(s) = serde_json::to_string(rs) {
                    let _ = self.set_setting("reader_settings", &s);
                    let _ = self.set_setting("reader_settings.updated_at", &remote_ts.to_string());
                }
            }
        }

        Ok((updated_books, merged_bms))
    }

    pub fn import_backup_json(&self, raw_json: &str) -> Result<(usize, usize)> {
        let val: serde_json::Value = serde_json::from_str(raw_json)
            .map_err(|e| crate::error::MaaiError::Other(format!("备份文件 JSON 格式无效：{e}")))?;

        let mut book_count = 0usize;
        if let Some(arr) = val.get("books").and_then(|v| v.as_array()) {
            for item in arr {
                if let Ok(book) = serde_json::from_value::<BookRecord>(item.clone()) {
                    self.upsert_book(&book)?;
                    if book.current_page > 0 || book.last_read_at > 0 {
                        let _ = self.update_progress(
                            &book.id,
                            book.current_page,
                            Some(book.page_count),
                            book.scroll_offset,
                        );
                    }
                    let _ = self.update_book_layout(
                        &book.id,
                        Some(&book.read_direction),
                        Some(book.spread_offset),
                        Some(book.auto_spread),
                    );
                    book_count += 1;
                }
            }
        }

        let mut bm_count = 0usize;
        if let Some(arr) = val.get("bookmarks").and_then(|v| v.as_array()) {
            for item in arr {
                if let Ok(bm) = serde_json::from_value::<BookmarkRecord>(item.clone()) {
                    let _ = self.put_bookmark(&bm);
                    bm_count += 1;
                }
            }
        }

        if let Some(arr) = val.get("remoteSources").and_then(|v| v.as_array()) {
            for item in arr {
                if let Ok(src) = serde_json::from_value::<RemoteSourceConfig>(item.clone()) {
                    let _ = self.save_remote_source(&src);
                }
            }
        }

        if let Some(watched) = val.get("watchedFolders").and_then(|v| v.as_array()) {
            let paths: Vec<String> = watched
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect();
            if !paths.is_empty() {
                if let Ok(s) = serde_json::to_string(&paths) {
                    let _ = self.set_setting("watched_folders", &s);
                }
            }
        }

        if let Some(rs) = val.get("readerSettings") {
            if rs.is_object() {
                if let Ok(s) = serde_json::to_string(rs) {
                    let _ = self.set_setting("reader_settings", &s);
                }
            }
        }

        if let Some(ov) = val.get("bookReaderOverrides") {
            if ov.is_object() {
                if let Ok(s) = serde_json::to_string(ov) {
                    let _ = self.set_setting("book_reader_overrides", &s);
                }
            }
        }

        if let Some(lp) = val.get("libraryPrefs") {
            if lp.is_object() {
                if let Ok(s) = serde_json::to_string(lp) {
                    let _ = self.set_setting("library_prefs", &s);
                }
            }
        }

        if let Some(tm) = val.get("themeMode").and_then(|v| v.as_str()) {
            let _ = self.set_setting("theme.mode", tm);
        }
        if let Some(tp) = val.get("themePalette").and_then(|v| v.as_str()) {
            let _ = self.set_setting("theme.palette", tp);
        }
        if let Some(loc) = val.get("locale").and_then(|v| v.as_str()) {
            let _ = self.set_setting("locale", loc);
        }

        Ok((book_count, bm_count))
    }

    /// Recursively scan a local folder and import all archives & image folders into SQLite.
    pub fn import_local_path(&self, root: &Path) -> Result<Vec<BookRecord>> {
        let mut imported = Vec::new();
        if root.is_file() {
            if let Some(book) = self.scan_single_file(root)? {
                self.upsert_book(&book)?;
                imported.push(book);
            }
            return Ok(imported);
        }

        let mut stack = vec![root.to_path_buf()];
        while let Some(dir) = stack.pop() {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            let mut image_count = 0u32;
            let mut subdirs = Vec::new();
            let mut files = Vec::new();
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    subdirs.push(p);
                } else if p.is_file() {
                    if p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(is_image_name)
                    {
                        image_count += 1;
                    } else {
                        files.push(p);
                    }
                }
            }
            if image_count > 0 {
                let book = self.build_dir_record(&dir, image_count);
                self.upsert_book(&book)?;
                imported.push(book);
            }
            for f in files {
                if let Some(book) = self.scan_single_file(&f)? {
                    self.upsert_book(&book)?;
                    imported.push(book);
                }
            }
            for sub in subdirs {
                stack.push(sub);
            }
        }
        Ok(imported)
    }

    fn scan_single_file(&self, path: &Path) -> Result<Option<BookRecord>> {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if !is_supported_book_ext(&ext) {
            return Ok(None);
        }
        let meta = fs::metadata(path)?;
        let id = stable_id_for_path(path);
        let fallback_title = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".into());
        let comic_info: Option<ComicInfoMeta> =
            crate::comic_info::read_comic_info(path.to_string_lossy().to_string())
                .ok()
                .flatten();

        let ts = now_ms();
        let (title, series, author, summary, tags, year, read_dir, page_count) =
            extract_meta(comic_info, fallback_title, 0);

        let _ = meta.len();
        Ok(Some(BookRecord {
            id,
            title,
            series,
            author,
            summary,
            tags,
            year,
            format: ext,
            source_type: "local-file".into(),
            source_path: path.to_string_lossy().to_string(),
            remote_source_id: None,
            page_count,
            current_page: 0,
            scroll_offset: 0.0,
            read_direction: read_dir,
            spread_offset: 0,
            auto_spread: true,
            favorite: false,
            cover_id: None,
            cover_rev: 0,
            added_at: ts,
            last_read_at: 0,
            updated_at: ts,
        }))
    }

    fn build_dir_record(&self, dir: &Path, image_count: u32) -> BookRecord {
        let id = stable_id_for_path(dir);
        let fallback_title = dir
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".into());
        let comic_info = crate::comic_info::read_comic_info(dir.to_string_lossy().to_string())
            .ok()
            .flatten();
        let ts = now_ms();
        let (title, series, author, summary, tags, year, read_dir, page_count) =
            extract_meta(comic_info, fallback_title, image_count);
        BookRecord {
            id,
            title,
            series,
            author,
            summary,
            tags,
            year,
            format: "dir".into(),
            source_type: "local-dir".into(),
            source_path: dir.to_string_lossy().to_string(),
            remote_source_id: None,
            page_count,
            current_page: 0,
            scroll_offset: 0.0,
            read_direction: read_dir,
            spread_offset: 0,
            auto_spread: true,
            favorite: false,
            cover_id: None,
            cover_rev: 0,
            added_at: ts,
            last_read_at: 0,
            updated_at: ts,
        }
    }
}

fn extract_meta(
    ci: Option<ComicInfoMeta>,
    fallback_title: String,
    fallback_pages: u32,
) -> (
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Vec<String>,
    Option<u32>,
    String,
    u32,
) {
    let Some(meta) = ci else {
        return (
            fallback_title,
            None,
            None,
            None,
            Vec::new(),
            None,
            "rtl".into(),
            fallback_pages,
        );
    };
    let title = meta.title.unwrap_or(fallback_title);
    let author = meta.writer.or(meta.penciller);
    let mut tags = Vec::new();
    for raw in [meta.genre, meta.tags].into_iter().flatten() {
        for part in raw.split([',', '，', ';', '、']) {
            let t = part.trim();
            if !t.is_empty() && !tags.iter().any(|x: &String| x.eq_ignore_ascii_case(t)) {
                tags.push(t.to_string());
            }
        }
    }
    let read_dir = match meta.manga.as_deref() {
        Some(v) if v.eq_ignore_ascii_case("no") => "ltr".to_string(),
        _ => "rtl".to_string(),
    };
    let pages = meta.page_count.unwrap_or(fallback_pages);
    (
        title,
        meta.series,
        author,
        meta.summary,
        tags,
        meta.year,
        read_dir,
        pages,
    )
}

fn init_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;

         CREATE TABLE IF NOT EXISTS books (
             id TEXT PRIMARY KEY,
             title TEXT NOT NULL,
             series TEXT,
             author TEXT,
             summary TEXT,
             tags_json TEXT NOT NULL DEFAULT '[]',
             year INTEGER,
             format TEXT NOT NULL,
             source_type TEXT NOT NULL,
             source_path TEXT NOT NULL,
             remote_source_id TEXT,
             page_count INTEGER NOT NULL DEFAULT 0,
             current_page INTEGER NOT NULL DEFAULT 0,
             scroll_offset REAL NOT NULL DEFAULT 0.0,
             read_direction TEXT NOT NULL DEFAULT 'rtl',
             favorite INTEGER NOT NULL DEFAULT 0,
             cover_id TEXT,
             cover_rev INTEGER NOT NULL DEFAULT 0,
             added_at INTEGER NOT NULL,
             last_read_at INTEGER NOT NULL DEFAULT 0,
             updated_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_books_last_read ON books(last_read_at DESC);
         CREATE INDEX IF NOT EXISTS idx_books_series ON books(series);
         CREATE INDEX IF NOT EXISTS idx_books_source_path ON books(source_path);

         CREATE TABLE IF NOT EXISTS bookmarks (
             id TEXT PRIMARY KEY,
             book_id TEXT NOT NULL,
             page INTEGER NOT NULL,
             scroll_offset REAL NOT NULL DEFAULT 0.0,
             label TEXT,
             created_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id, page);

         CREATE TABLE IF NOT EXISTS remote_sources (
             id TEXT PRIMARY KEY,
             name TEXT NOT NULL,
             kind TEXT NOT NULL,
             config_json TEXT NOT NULL,
             updated_at INTEGER NOT NULL
         );

         CREATE TABLE IF NOT EXISTS app_settings (
             key TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );",
    )?;
    // Safe idempotent column migrations for existing databases
    let _ = conn.execute(
        "ALTER TABLE books ADD COLUMN spread_offset INTEGER NOT NULL DEFAULT 0",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE books ADD COLUMN auto_spread INTEGER NOT NULL DEFAULT 1",
        [],
    );
    Ok(())
}

fn row_to_book(r: &rusqlite::Row<'_>) -> rusqlite::Result<BookRecord> {
    let tags_json: String = r.get(5)?;
    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    Ok(BookRecord {
        id: r.get(0)?,
        title: r.get(1)?,
        series: r.get(2)?,
        author: r.get(3)?,
        summary: r.get(4)?,
        tags,
        year: r.get(6)?,
        format: r.get(7)?,
        source_type: r.get(8)?,
        source_path: r.get(9)?,
        remote_source_id: r.get(10)?,
        page_count: r.get(11)?,
        current_page: r.get(12)?,
        scroll_offset: r.get(13)?,
        read_direction: r.get(14)?,
        favorite: r.get::<_, i64>(15)? != 0,
        cover_id: r.get(16)?,
        cover_rev: r.get(17)?,
        added_at: r.get(18)?,
        last_read_at: r.get(19)?,
        updated_at: r.get(20)?,
        spread_offset: r.get::<_, i32>(21).unwrap_or(0),
        auto_spread: r.get::<_, i64>(22).unwrap_or(1) != 0,
    })
}

pub fn stable_id_for_path(path: &Path) -> String {
    use std::hash::{Hash, Hasher};
    let normalized = path
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    normalized.hash(&mut h);
    format!("book-{:016x}", h.finish())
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
        None
    }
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

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
