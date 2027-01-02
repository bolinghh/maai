//! Async Rust bridge exposing `maai-core` & `maai-server` to NSH TSX UI.
//!
//! All disk/archive/network/SQLite operations run off the UI thread via `blocking(...)`
//! so the Direct2D/Win32 UI stays 100% responsive even during huge folder imports!

use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, OnceLock,
    },
    time::Duration,
};

use maai_core::{
    archive::BookSession,
    comic_info::ComicInfoMeta,
    library::{now_ms, BookmarkRecord},
    organize::OrganizeOp,
    remote::{lan::LanClient, webdav::WebDavClient, RemoteSourceConfig},
    source::BookSource,
    Core, CoreConfig, PageDeliveryOpts,
};
use maai_server::{start_server, ServerConfig, ServerHandle, MDNS_SERVICE_TYPE};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use nsh_core::prelude::*;
use parking_lot::Mutex;
use serde_json::{json, Value};

struct RuntimeState {
    core: Arc<Core>,
    data_dir: PathBuf,
    rt: tokio::runtime::Runtime,
    local_base_url: String,
    _local_server: ServerHandle,
    lan_server: Mutex<Option<ServerHandle>>,
    /// Active filesystem watcher for auto-watched library folders (desktop only).
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    watcher: Mutex<Option<RecommendedWatcher>>,
    /// Set to true when watched folders auto-import new content; polled cleanly by UI.
    library_dirty: Arc<AtomicBool>,
    /// Generation counter for cancelling superseded prewarm jobs on rapid page turns.
    prewarm_gen: Arc<AtomicU64>,
    /// Bounded concurrency gate so prewarm never spawns unbounded OS threads.
    prewarm_sem: Arc<tokio::sync::Semaphore>,
    /// Last actively opened local book ID so switching books immediately releases previous RAM.
    last_book_id: Mutex<Option<String>>,
}

static STATE: OnceLock<Result<Arc<RuntimeState>, String>> = OnceLock::new();

fn app_dirs() -> (PathBuf, PathBuf) {
    #[cfg(target_os = "windows")]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local).join("MaaiReader");
            return (base.join("data"), base.join("cache"));
        }
        if let (Some(d), Some(c)) = (nsh_core::data_dir(), nsh_core::cache_dir()) {
            return (d.join("data"), c.join("cache"));
        }
        let base = std::env::temp_dir().join("MaaiReader");
        (base.join("data"), base.join("cache"))
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            let home = PathBuf::from(home);
            let data = home
                .join("Library")
                .join("Application Support")
                .join("MaaiReader")
                .join("data");
            let cache = home.join("Library").join("Caches").join("MaaiReader");
            return (data, cache);
        }
        let data = nsh_core::data_dir()
            .unwrap_or_else(|| std::env::temp_dir().join("MaaiReader"))
            .join("data");
        let cache = nsh_core::cache_dir()
            .unwrap_or_else(|| std::env::temp_dir().join("MaaiReader").join("cache"));
        (data, cache)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let data = nsh_core::data_dir()
            .map(|d| d.join("data"))
            .unwrap_or_else(|| {
                std::env::var_os("HOME")
                    .map(|h| PathBuf::from(h).join(".local").join("share").join("MaaiReader").join("data"))
                    .unwrap_or_else(|| std::env::temp_dir().join("MaaiReader").join("data"))
            });
        let cache = nsh_core::cache_dir().unwrap_or_else(|| {
            std::env::var_os("HOME")
                .map(|h| PathBuf::from(h).join(".cache").join("MaaiReader"))
                .unwrap_or_else(|| std::env::temp_dir().join("MaaiReader").join("cache"))
        });
        (data, cache)
    }
}

fn detect_lan_ipv4() -> Option<String> {
    let sock = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    for target in ["192.168.1.1:80", "10.0.0.1:80", "8.8.8.8:80"] {
        if sock.connect(target).is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let ip = addr.ip();
                if ip.is_ipv4() && !ip.is_loopback() && !ip.is_unspecified() {
                    return Some(ip.to_string());
                }
            }
        }
    }
    None
}

fn lan_status_json(h: &ServerHandle) -> Value {
    let local_ip = detect_lan_ipv4();
    let pairing_uri = local_ip.as_deref().map(|ip| h.pairing_uri(ip));
    json!({
        "running": true,
        "port": h.addr.port(),
        "token": h.token,
        "name": h.server_name,
        "localIp": local_ip,
        "pairingUri": pairing_uri,
    })
}

fn state() -> Result<Arc<RuntimeState>, String> {
    STATE
        .get_or_init(|| {
            // Keep NSH's process-wide decoded bitmap & encoded image budgets tightly bounded.
            #[cfg(any(target_os = "android", target_os = "ios"))]
            {
                nsh_core::image::budget().set_limit(64 << 20);
                #[cfg(not(target_arch = "wasm32"))]
                nsh_core::image::loader::loader().set_encoded_limit(10 << 20);
            }
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                nsh_core::image::budget().set_limit(128 << 20);
                #[cfg(not(target_arch = "wasm32"))]
                nsh_core::image::loader::loader().set_encoded_limit(16 << 20);
            }

            let (data_dir, cache_dir) = app_dirs();
            let _ = std::fs::create_dir_all(&data_dir);
            let _ = std::fs::create_dir_all(&cache_dir);

            #[cfg(any(target_os = "android", target_os = "ios"))]
            let core_cfg = CoreConfig::mobile_default(data_dir.clone(), cache_dir);
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            let core_cfg = CoreConfig::desktop_default(data_dir.clone(), cache_dir);

            let core = Core::open(core_cfg)
                .map_err(|e| format!("failed to open maai-core: {e}"))?;

            #[cfg(any(target_os = "android", target_os = "ios"))]
            let workers = 2usize;
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            let workers = 4usize;

            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(workers)
                .enable_all()
                .build()
                .map_err(|e| format!("failed to create tokio runtime: {e}"))?;

            // Start an internal loopback-only maai-server on an ephemeral port so NSH <Image>
            // loads covers & pages directly off the main thread with zero base64 / JS overhead!
            let local_cfg = ServerConfig {
                bind_addr: SocketAddr::from(([127, 0, 0, 1], 0)),
                server_name: "Maai-Local".into(),
                token: String::new(),
                advertise_mdns: false,
                ..ServerConfig::default()
            };
            let local_server = rt.block_on(start_server(Arc::clone(&core), local_cfg))?;
            let local_base_url = format!("http://127.0.0.1:{}", local_server.addr.port());

            let st = Arc::new(RuntimeState {
                core,
                data_dir,
                rt,
                local_base_url,
                _local_server: local_server,
                lan_server: Mutex::new(None),
                #[cfg(not(any(target_os = "android", target_os = "ios")))]
                watcher: Mutex::new(None),
                library_dirty: Arc::new(AtomicBool::new(false)),
                prewarm_gen: Arc::new(AtomicU64::new(0)),
                prewarm_sem: Arc::new(tokio::sync::Semaphore::new(2)),
                last_book_id: Mutex::new(None),
            });
            rebuild_watchers(&st);
            Ok(st)
        })
        .clone()
}

fn current_locale(st: &RuntimeState) -> &'static str {
    match st.core.library.get_setting("locale").as_deref() {
        Some(s) if s.starts_with("en") => "en",
        Some(s) if s.starts_with("ja") => "ja",
        _ => "zh-CN",
    }
}

fn loc<'a>(st: &RuntimeState, zh: &'a str, en: &'a str, ja: &'a str) -> &'a str {
    match current_locale(st) {
        "en" => en,
        "ja" => ja,
        _ => zh,
    }
}

fn get_or_open_local_session(st: &RuntimeState, book_id: &str, path: &Path) -> Result<Arc<BookSession>, String> {
    if !path.exists() {
        let prefix = loc(
            st,
            "源文件不存在或已被移动：",
            "Source file not found or moved: ",
            "ソースファイルが見つからないか移動されました: ",
        );
        return Err(format!("{prefix}{}", path.display()));
    }
    st.core
        .get_or_open_local_session(book_id, path)
        .map_err(|e| e.to_string())
}

fn load_watched_folders(core: &Core) -> Vec<String> {
    core.library
        .get_setting("watched_folders")
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn rebuild_watchers(st: &Arc<RuntimeState>) {
    let folders = load_watched_folders(&st.core);
    let mut guard = st.watcher.lock();
    *guard = None;
    if folders.is_empty() {
        return;
    }

    let core_for_cb = Arc::clone(&st.core);
    let dirty_flag = Arc::clone(&st.library_dirty);
    let folders_for_cb = folders.clone();
    let rescan_pending = Arc::new(AtomicBool::new(false));
    let rescan_flag = Arc::clone(&rescan_pending);

    let Ok(mut watcher) = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(ev) = res else { return };
        if !matches!(
            ev.kind,
            EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
        ) {
            return;
        }
        // Debounce bursts of file writes into one background scan after 1.5s
        if !rescan_flag.swap(true, Ordering::SeqCst) {
            let core_inner = Arc::clone(&core_for_cb);
            let dirty_inner = Arc::clone(&dirty_flag);
            let flag_inner = Arc::clone(&rescan_flag);
            let dirs = folders_for_cb.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(1500));
                flag_inner.store(false, Ordering::SeqCst);
                let mut any = false;
                for dir in dirs {
                    let p = Path::new(&dir);
                    if p.exists() {
                        if let Ok(list) = core_inner.library.import_local_path(p) {
                            if !list.is_empty() {
                                any = true;
                            }
                        }
                    }
                }
                if any {
                    dirty_inner.store(true, Ordering::SeqCst);
                }
            });
        }
    }) else {
        return;
    };

    for dir in &folders {
        let p = Path::new(dir);
        if p.exists() {
            let _ = watcher.watch(p, RecursiveMode::Recursive);
        }
    }
    *guard = Some(watcher);
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn rebuild_watchers(_st: &Arc<RuntimeState>) {}

fn sanitize_import_filename(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("comic.cbz");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches([' ', '.']);
    if trimmed.is_empty() {
        "comic.cbz".to_string()
    } else {
        trimmed.to_string()
    }
}

fn cleanup_private_import_if_owned(data_dir: &Path, source_path: &str) {
    let imports_root = data_dir.join("imports");
    let p = Path::new(source_path);
    if p.starts_with(&imports_root) && p.is_file() {
        let _ = std::fs::remove_file(p);
    }
}

fn discover_lan_servers_blocking(timeout_ms: u64) -> Result<Vec<Value>, String> {
    let daemon = mdns_sd::ServiceDaemon::new().map_err(|e| format!("mDNS init failed: {e}"))?;
    let rx = daemon
        .browse(MDNS_SERVICE_TYPE)
        .map_err(|e| format!("mDNS browse failed: {e}"))?;
    let deadline = std::time::Instant::now() + Duration::from_millis(timeout_ms.clamp(600, 6000));
    let mut found: std::collections::HashMap<String, Value> = std::collections::HashMap::new();

    while let Some(rem) = deadline.checked_duration_since(std::time::Instant::now()) {
        match rx.recv_timeout(rem.min(Duration::from_millis(200))) {
            Ok(mdns_sd::ServiceEvent::ServiceResolved(info)) => {
                let port = info.get_port();
                let ipv4 = info
                    .get_addresses_v4()
                    .into_iter()
                    .find(|ip| !ip.is_loopback() && !ip.is_unspecified());
                let Some(ip) = ipv4 else { continue };
                let ip_str = ip.to_string();
                let base_url = format!("http://{ip_str}:{port}");
                let display_name = info
                    .get_property_val_str("name")
                    .map(str::to_string)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| {
                        info.get_fullname()
                            .split('.')
                            .next()
                            .unwrap_or("Maai Server")
                            .trim_start_matches("Maai-")
                            .to_string()
                    });
                let ver = info
                    .get_property_val_str("ver")
                    .unwrap_or("")
                    .to_string();
                let server_id = info
                    .get_property_val_str("id")
                    .map(str::to_string)
                    .unwrap_or_else(|| base_url.clone());
                found.insert(
                    base_url.clone(),
                    json!({
                        "id": server_id,
                        "name": display_name,
                        "host": ip_str,
                        "port": port,
                        "baseUrl": base_url,
                        "version": ver,
                    }),
                );
            }
            Ok(_) => {}
            Err(flume_or_timeout) => {
                let msg = format!("{flume_or_timeout}");
                if !msg.to_ascii_lowercase().contains("timed out") {
                    break;
                }
            }
        }
    }

    let _ = daemon.stop_browse(MDNS_SERVICE_TYPE);
    let _ = daemon.shutdown();
    let mut list: Vec<Value> = found.into_values().collect();
    list.sort_by(|a, b| {
        a.get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .cmp(b.get("name").and_then(Value::as_str).unwrap_or(""))
    });
    Ok(list)
}

fn decode_file_uri(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("file://") {
        if let Ok(u) = url::Url::parse(raw) {
            if let Ok(p) = u.to_file_path() {
                return p;
            }
        }
        let cleaned = rest.trim_start_matches('/');
        #[cfg(windows)]
        {
            return PathBuf::from(cleaned.replace('/', "\\"));
        }
        #[cfg(not(windows))]
        {
            return PathBuf::from(format!("/{cleaned}"));
        }
    }
    PathBuf::from(raw)
}

#[native_module("maai-native")]
fn native(registry: &mut Registry) {
    registry.module::<MaaiApi>();
}

/// Async native API bridge to `maai-core` and `maai-server`.
#[module]
pub struct MaaiApi;

#[module]
impl MaaiApi {
    /// Dispatch a JSON RPC command asynchronously off the UI thread.
    pub async fn call(action: String, payload_json: String) -> Result<String, String> {
        blocking(move || dispatch(&action, &payload_json))
            .await
            .map_err(|e| format!("task join error: {e}"))?
    }

    /// Save picked file bytes (e.g. from Android SAF Picker) into app-private imports dir and index it.
    pub async fn import_bytes(file_name: String, bytes: Vec<u8>) -> Result<String, String> {
        blocking(move || {
            let st = state()?;
            let imports_dir = st.data_dir.join("imports");
            std::fs::create_dir_all(&imports_dir).map_err(|e| format!("mkdir imports failed: {e}"))?;
            let safe_name = sanitize_import_filename(&file_name);
            let short_id = &uuid::Uuid::new_v4().simple().to_string()[..8];
            let dest = imports_dir.join(format!("{short_id}-{safe_name}"));
            let tmp = dest.with_extension("part");
            std::fs::write(&tmp, &bytes).map_err(|e| format!("write import file failed: {e}"))?;
            if let Err(e) = std::fs::rename(&tmp, &dest) {
                let _ = std::fs::remove_file(&tmp);
                return Err(format!("commit import file failed: {e}"));
            }
            let imported = st
                .core
                .library
                .import_local_path(&dest)
                .map_err(|e| e.to_string())?;
            if imported.is_empty() {
                let _ = std::fs::remove_file(&dest);
            }
            to_json(json!({ "imported": imported }))
        })
        .await
        .map_err(|e| format!("task join error: {e}"))?
    }
}

fn dispatch(action: &str, payload_json: &str) -> Result<String, String> {
    let st = state()?;
    let payload: Value = if payload_json.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(payload_json).map_err(|e| format!("invalid json: {e}"))?
    };

    match action {
        "bootstrap" => {
            let books = st
                .core
                .library
                .list_books(None, 5000, 0)
                .map_err(|e| e.to_string())?;
            let bookmarks = st
                .core
                .library
                .list_all_bookmarks()
                .unwrap_or_default();
            let remotes = st
                .core
                .library
                .list_remote_sources()
                .map_err(|e| e.to_string())?;
            let watched = load_watched_folders(&st.core);
            let reader_settings: Value = st
                .core
                .library
                .get_setting("reader_settings")
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_else(|| json!({}));
            let book_reader_overrides: Value = st
                .core
                .library
                .get_setting("book_reader_overrides")
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_else(|| json!({}));
            let library_prefs: Value = st
                .core
                .library
                .get_setting("library_prefs")
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_else(|| json!({}));
            let dark = st
                .core
                .library
                .get_setting("theme.dark")
                .is_some_and(|v| v == "1");
            let theme_mode = st
                .core
                .library
                .get_setting("theme.mode")
                .filter(|m| matches!(m.as_str(), "system" | "light" | "dark"))
                .unwrap_or_else(|| if dark { "dark".into() } else { "light".into() });
            let palette = st
                .core
                .library
                .get_setting("theme.palette")
                .unwrap_or_else(|| "washi".into());
            let locale = st.core.library.get_setting("locale");
            let webdav_sync: Value = st
                .core
                .library
                .get_setting("webdav_sync_config")
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_else(|| json!({}));
            let lan_guard = st.lan_server.lock();
            let lan_info = lan_guard.as_ref().map(lan_status_json);
            to_json(json!({
                "localBaseUrl": st.local_base_url,
                "books": books,
                "bookmarks": bookmarks,
                "remoteSources": remotes,
                "watchedFolders": watched,
                "readerSettings": reader_settings,
                "bookReaderOverrides": book_reader_overrides,
                "libraryPrefs": library_prefs,
                "themeDark": dark,
                "themeMode": theme_mode,
                "themePalette": palette,
                "locale": locale,
                "webdavSync": webdav_sync,
                "lan": lan_info.unwrap_or_else(|| json!({ "running": false })),
            }))
        }

        "poll_watch_events" => {
            let dirty = st.library_dirty.swap(false, Ordering::SeqCst);
            to_json(json!({ "dirty": dirty }))
        }

        "list_all_bookmarks" => {
            let list = st
                .core
                .library
                .list_all_bookmarks()
                .map_err(|e| e.to_string())?;
            to_json(list)
        }

        "import_paths" => {
            let raw_paths: Vec<String> = payload
                .get("paths")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let mut imported = Vec::new();
            for raw in raw_paths {
                let path = decode_file_uri(&raw);
                if path.exists() {
                    if let Ok(mut list) = st.core.library.import_local_path(&path) {
                        imported.append(&mut list);
                    }
                }
            }
            to_json(json!({ "imported": imported }))
        }

        "list_books" => {
            let q = payload.get("query").and_then(Value::as_str);
            let books = st
                .core
                .library
                .list_books(q, 5000, 0)
                .map_err(|e| e.to_string())?;
            to_json(books)
        }

        "discover_lan_servers" => {
            let timeout_ms = payload
                .get("timeoutMs")
                .and_then(Value::as_u64)
                .unwrap_or(2200);
            let servers = discover_lan_servers_blocking(timeout_ms)?;
            to_json(json!({ "servers": servers }))
        }

        "open_book" => {
            let book_id = payload
                .get("bookId")
                .and_then(Value::as_str)
                .ok_or("missing bookId")?;
            let book = st
                .core
                .library
                .get_book(book_id)
                .map_err(|e| e.to_string())?
                .ok_or("book not found")?;

            // Cancel previous book's prewarm & reclaim old book RAM/bitmaps on book switch
            st.prewarm_gen.fetch_add(1, Ordering::SeqCst);
            let switched_book = {
                let mut prev = st.last_book_id.lock();
                let changed = prev.as_deref() != Some(book_id);
                *prev = Some(book_id.to_string());
                changed
            };
            if switched_book {
                st.core.trim_sessions(Some(book_id));
                st.core.cache.clear_raw_ram();
                nsh_core::image::budget().clear();
                #[cfg(not(target_arch = "wasm32"))]
                nsh_core::image::loader::loader().clear();
            }

            let session = get_or_open_local_session(&st, book_id, Path::new(&book.source_path))?;
            let total = session.page_count();
            let req_page = payload
                .get("initialPage")
                .and_then(Value::as_u64)
                .map(|p| p as usize)
                .unwrap_or(book.current_page as usize);
            let start = if total > 0 { req_page.min(total - 1) } else { 0 };

            // Probe dimensions for opening + next spread (up to 4 pages) so initial & first-turn
            // aspect ratios are exact without delaying RPC return, and warm page `start` into L2 RAM.
            if total > 0 {
                let win_end = (start + 4).min(total);
                for i in start..win_end {
                    let _ = session.probe_page_dimensions(i);
                }
                if matches!(
                    session.kind,
                    maai_core::archive::BookKind::Directory
                        | maai_core::archive::BookKind::Zip
                        | maai_core::archive::BookKind::Epub
                        | maai_core::archive::BookKind::Mobi
                ) {
                    let _ = session.read_page_bytes(start);
                    if start + 1 < total {
                        let s_bg = Arc::clone(&session);
                        let next_idx = start + 1;
                        st.rt.spawn_blocking(move || {
                            let _ = s_bg.read_page_bytes(next_idx);
                        });
                    }
                }
            }
            let _ = st.core.library.update_progress(
                book_id,
                book.current_page,
                Some(total as u32),
                book.scroll_offset,
            );
            let bookmarks = st
                .core
                .library
                .list_bookmarks(book_id)
                .unwrap_or_default();
            to_json(json!({
                "book": book,
                "pages": session.pages(),
                "pageCount": total,
                "bookmarks": bookmarks,
                "baseUrl": st.local_base_url,
            }))
        }

        "release_reader_memory" => {
            let keep = payload
                .get("keepBookId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            st.prewarm_gen.fetch_add(1, Ordering::SeqCst);
            if keep.is_none() {
                *st.last_book_id.lock() = None;
                st.core.trim_sessions(None);
                st.core.cache.clear_raw_ram();
            } else {
                st.core.trim_sessions(keep);
            }
            // Drops every unleased decoded bitmap & encoded buffer in NSH (never touches visible views)
            nsh_core::image::budget().clear();
            #[cfg(not(target_arch = "wasm32"))]
            nsh_core::image::loader::loader().clear();
            to_json(json!({ "ok": true }))
        }

        "probe_page_dims" => {
            let book_id = payload
                .get("bookId")
                .and_then(Value::as_str)
                .ok_or("missing bookId")?;
            let start = payload.get("start").and_then(Value::as_u64).unwrap_or(0) as usize;
            let count = payload.get("count").and_then(Value::as_u64).unwrap_or(20) as usize;
            let book = st
                .core
                .library
                .get_book(book_id)
                .map_err(|e| e.to_string())?
                .ok_or("book not found")?;
            let session = get_or_open_local_session(&st, book_id, Path::new(&book.source_path))?;
            let end = (start + count).min(session.page_count());
            let mut dims = Vec::new();
            for i in start..end {
                if let Some((w, h)) = session.probe_page_dimensions(i) {
                    dims.push(json!({ "index": i, "width": w, "height": h }));
                }
            }
            to_json(dims)
        }

        "update_progress" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or("missing bookId")?;
            let page = payload.get("page").and_then(Value::as_u64).unwrap_or(0) as u32;
            let total = payload.get("total").and_then(Value::as_u64).map(|v| v as u32);
            let scroll = payload.get("scrollOffset").and_then(Value::as_f64).unwrap_or(0.0);
            st.core
                .library
                .update_progress(book_id, page, total, scroll)
                .map_err(|e| e.to_string())?;
            to_json(json!({ "ok": true }))
        }

        "toggle_favorite" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or("missing bookId")?;
            let fav = st
                .core
                .library
                .toggle_favorite(book_id)
                .map_err(|e| e.to_string())?;
            to_json(json!({ "favorite": fav }))
        }

        "delete_book" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or("missing bookId")?;
            let existing = st.core.library.get_book(book_id).ok().flatten();
            st.core.evict_local_session(book_id);
            st.core.library.delete_book(book_id).map_err(|e| e.to_string())?;
            if let Some(b) = existing {
                cleanup_private_import_if_owned(&st.data_dir, &b.source_path);
            }
            to_json(json!({ "ok": true }))
        }

        "reset_progress" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or("missing bookId")?;
            st.core.library.reset_progress(book_id).map_err(|e| e.to_string())?;
            to_json(json!({ "ok": true }))
        }

        "update_book_meta" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or("missing bookId")?;
            let title = payload.get("title").and_then(Value::as_str).unwrap_or("Untitled");
            let series = payload.get("series").and_then(Value::as_str).filter(|s| !s.trim().is_empty());
            let author = payload.get("author").and_then(Value::as_str).filter(|s| !s.trim().is_empty());
            let summary = payload.get("summary").and_then(Value::as_str).filter(|s| !s.trim().is_empty());
            let tags: Vec<String> = payload
                .get("tags")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default();
            st.core
                .library
                .update_book_meta(book_id, title, series, author, summary, &tags, None)
                .map_err(|e| e.to_string())?;
            to_json(json!({ "ok": true }))
        }

        "set_theme" => {
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .filter(|m| matches!(*m, "system" | "light" | "dark"));
            let dark = payload
                .get("dark")
                .and_then(Value::as_bool)
                .unwrap_or_else(|| mode == Some("dark"));
            let resolved_mode = mode.unwrap_or(if dark { "dark" } else { "light" });
            let palette = payload.get("palette").and_then(Value::as_str).unwrap_or("washi");
            let _ = st.core.library.set_setting("theme.mode", resolved_mode);
            let _ = st.core.library.set_setting("theme.dark", if dark { "1" } else { "0" });
            let _ = st.core.library.set_setting("theme.palette", palette);
            to_json(json!({ "ok": true }))
        }

        "set_locale" => {
            let loc = payload.get("locale").and_then(Value::as_str).unwrap_or("zh-CN");
            let _ = st.core.library.set_setting("locale", loc);
            to_json(json!({ "ok": true }))
        }

        "put_bookmark" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or("missing bookId")?.to_string();
            let page = payload.get("page").and_then(Value::as_u64).unwrap_or(0) as u32;
            let label = payload.get("label").and_then(Value::as_str).map(str::to_string);
            let bm = BookmarkRecord {
                id: format!("bm-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]),
                book_id: book_id.clone(),
                page,
                scroll_offset: 0.0,
                label,
                created_at: now_ms(),
            };
            st.core.library.put_bookmark(&bm).map_err(|e| e.to_string())?;
            let list = st.core.library.list_bookmarks(&book_id).unwrap_or_default();
            to_json(list)
        }

        "delete_bookmark" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or("missing id")?;
            let book_id = payload.get("bookId").and_then(Value::as_str).unwrap_or("");
            st.core.library.delete_bookmark(id).map_err(|e| e.to_string())?;
            let list = if !book_id.is_empty() {
                st.core.library.list_bookmarks(book_id).unwrap_or_default()
            } else {
                Vec::new()
            };
            to_json(list)
        }

        "scrape_metadata" => {
            let q = payload.get("query").and_then(Value::as_str).unwrap_or("").to_string();
            let source = payload.get("source").and_then(Value::as_str).unwrap_or("bangumi").to_string();
            let res = st
                .rt
                .block_on(maai_core::metadata::search_manga_metadata(q, source))?;
            to_json(res)
        }

        "save_metadata_cover" => {
            let url = payload.get("url").and_then(Value::as_str).unwrap_or("").to_string();
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or("missing bookId")?.to_string();
            let rev = st.rt.block_on(maai_core::metadata::save_metadata_cover_for_comics(
                &st.core.library,
                url,
                book_id.clone(),
                vec![book_id],
            ))?;
            to_json(json!({ "rev": rev }))
        }

        "toggle_lan_share" => {
            let enable = payload.get("enable").and_then(Value::as_bool).unwrap_or(false);
            let mut guard = st.lan_server.lock();
            if enable {
                if guard.is_none() {
                    let handle = st
                        .rt
                        .block_on(start_server(Arc::clone(&st.core), ServerConfig::default()))?;
                    *guard = Some(handle);
                }
                let h = guard.as_ref().unwrap();
                to_json(lan_status_json(h))
            } else {
                if let Some(h) = guard.take() {
                    h.stop();
                }
                to_json(json!({ "running": false }))
            }
        }

        "save_remote_source" => {
            let cfg: RemoteSourceConfig =
                serde_json::from_value(payload).map_err(|e| format!("invalid remote config: {e}"))?;
            st.core.library.save_remote_source(&cfg).map_err(|e| e.to_string())?;
            let all = st.core.library.list_remote_sources().map_err(|e| e.to_string())?;
            to_json(all)
        }

        "delete_remote_source" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or("missing id")?;
            st.core.library.delete_remote_source(id).map_err(|e| e.to_string())?;
            let all = st.core.library.list_remote_sources().map_err(|e| e.to_string())?;
            to_json(all)
        }

        "browse_remote" => {
            let source_id = payload.get("sourceId").and_then(Value::as_str).ok_or("missing sourceId")?;
            let rel_path = payload.get("path").and_then(Value::as_str).unwrap_or("");
            let all = st.core.library.list_remote_sources().map_err(|e| e.to_string())?;
            let cfg = all
                .into_iter()
                .find(|r| r.id() == source_id)
                .ok_or("remote source not found")?;
            match cfg {
                RemoteSourceConfig::WebDav { base_url, username, password, .. } => {
                    let client = WebDavClient::new(&base_url, username, password).map_err(|e| e.to_string())?;
                    let entries = st.rt.block_on(client.list_dir(rel_path)).map_err(|e| e.to_string())?;
                    to_json(entries)
                }
                RemoteSourceConfig::Smb { host, share, .. } => {
                    #[cfg(target_os = "windows")]
                    {
                        let unc = format!(r"\\{host}\{share}");
                        let target = if rel_path.is_empty() {
                            PathBuf::from(&unc)
                        } else {
                            PathBuf::from(&unc).join(rel_path.replace('/', "\\"))
                        };
                        let mut entries = Vec::new();
                        let access_err = loc(&st, "无法访问", "Cannot access", "アクセスできません");
                        for item in std::fs::read_dir(&target).map_err(|e| format!("{access_err} {unc}: {e}"))? {
                            if let Ok(ent) = item {
                                let name = ent.file_name().to_string_lossy().to_string();
                                let meta = ent.metadata().ok();
                                let is_dir = meta.as_ref().is_some_and(|m| m.is_dir());
                                let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                                let p = if rel_path.is_empty() { name.clone() } else { format!("{rel_path}/{name}") };
                                entries.push(maai_core::remote::RemoteEntry { name, path: p, is_dir, size });
                            }
                        }
                        to_json(entries)
                    }
                    #[cfg(target_os = "macos")]
                    {
                        let mount_root = PathBuf::from("/Volumes").join(&share);
                        if !mount_root.exists() {
                            let msg = loc(
                                &st,
                                "请先在访达按 ⌘K 挂载 smb://",
                                "Please mount smb:// in Finder (⌘K) first: ",
                                "先に Finder (⌘K) でマウントしてください: smb://",
                            );
                            return Err(format!("{msg}{host}/{share}"));
                        }
                        let target = if rel_path.is_empty() {
                            mount_root
                        } else {
                            mount_root.join(rel_path.trim_start_matches('/'))
                        };
                        let mut entries = Vec::new();
                        let access_err = loc(&st, "无法访问", "Cannot access", "アクセスできません");
                        for item in std::fs::read_dir(&target).map_err(|e| format!("{access_err} {}: {e}", target.display()))? {
                            if let Ok(ent) = item {
                                let name = ent.file_name().to_string_lossy().to_string();
                                if name.starts_with('.') {
                                    continue;
                                }
                                let meta = ent.metadata().ok();
                                let is_dir = meta.as_ref().is_some_and(|m| m.is_dir());
                                let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                                let p = if rel_path.is_empty() { name.clone() } else { format!("{rel_path}/{name}") };
                                entries.push(maai_core::remote::RemoteEntry { name, path: p, is_dir, size });
                            }
                        }
                        to_json(entries)
                    }
                    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
                    {
                        let _ = (host, share, rel_path);
                        Err(loc(
                            &st,
                            "当前平台暂不支持 SMB 直连，请使用 WebDAV 或局域网 Maai Server",
                            "Direct SMB is unavailable on this platform; please use WebDAV or LAN Maai Server",
                            "このプラットフォームでは直接 SMB に未対応です。WebDAV または LAN Maai Server をご利用ください",
                        )
                        .into())
                    }
                }
                RemoteSourceConfig::MaaiServer { base_url, token, .. } => {
                    let client = LanClient::new(base_url, token).map_err(|e| e.to_string())?;
                    let books = st.rt.block_on(client.list_books(None)).map_err(|e| e.to_string())?;
                    let entries: Vec<Value> = books
                        .into_iter()
                        .map(|b| json!({
                            "name": b.title,
                            "path": b.id,
                            "isDir": false,
                            "size": b.page_count,
                        }))
                        .collect();
                    to_json(entries)
                }
            }
        }

        "open_remote_book" => {
            let source_id = payload.get("sourceId").and_then(Value::as_str).ok_or("missing sourceId")?;
            let remote_path = payload.get("path").and_then(Value::as_str).ok_or("missing path")?;
            let all = st.core.library.list_remote_sources().map_err(|e| e.to_string())?;
            let cfg = all
                .into_iter()
                .find(|r| r.id() == source_id)
                .ok_or("remote source not found")?;
            let display_name = remote_path
                .rsplit('/')
                .next()
                .unwrap_or(remote_path)
                .to_string();

            // If connecting to MaaiServer, pages can stream directly from that LAN server!
            if let RemoteSourceConfig::MaaiServer { base_url, token, .. } = &cfg {
                let client = LanClient::new(base_url.clone(), token.clone()).map_err(|e| e.to_string())?;
                let resp = st.rt.block_on(client.get_book_pages(remote_path)).map_err(|e| e.to_string())?;
                return to_json(json!({
                    "title": resp.title,
                    "bookId": remote_path,
                    "pages": resp.pages,
                    "pageCount": resp.pages.len(),
                    "baseUrl": base_url.trim_end_matches('/'),
                    "token": token,
                }));
            }

            let src = match cfg {
                RemoteSourceConfig::WebDav { id, base_url, username, password, .. } => {
                    let full_url = if remote_path.starts_with("http") {
                        remote_path.to_string()
                    } else if let Ok(base) = url::Url::parse(&base_url) {
                        base.join(remote_path).map(|u| u.to_string()).unwrap_or(base_url)
                    } else {
                        base_url
                    };
                    BookSource::RemoteWebDav {
                        source_id: id,
                        url: full_url,
                        username,
                        password,
                        display_name,
                    }
                }
                RemoteSourceConfig::Smb { host, share, .. } => {
                    #[cfg(target_os = "windows")]
                    {
                        let unc = PathBuf::from(format!(r"\\{host}\{share}"))
                            .join(remote_path.replace('/', "\\"));
                        BookSource::LocalFile { path: unc }
                    }
                    #[cfg(target_os = "macos")]
                    {
                        let _ = host;
                        let target = PathBuf::from("/Volumes")
                            .join(&share)
                            .join(remote_path.trim_start_matches('/'));
                        BookSource::LocalFile { path: target }
                    }
                    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
                    {
                        let _ = (host, share, remote_path);
                        return Err(loc(
                            &st,
                            "当前平台暂不支持 SMB 直连，请使用 WebDAV 或局域网 Maai Server",
                            "Direct SMB is unavailable on this platform; please use WebDAV or LAN Maai Server",
                            "このプラットフォームでは直接 SMB に未対応です。WebDAV または LAN Maai Server をご利用ください",
                        )
                        .into());
                    }
                }
                RemoteSourceConfig::MaaiServer { .. } => unreachable!(),
            };
            let session = st
                .rt
                .block_on(st.core.open_source(src, None))
                .map_err(|e| e.to_string())?;
            let total = session.page_count();
            for i in 0..total.min(16) {
                let _ = session.probe_page_dimensions(i);
            }
            let sid = format!("rs-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
            let pages = session.pages();
            let title = session.title.clone();
            st.core.put_remote_session(sid.clone(), session);
            to_json(json!({
                "title": title,
                "remoteSessionId": sid,
                "baseUrl": st.local_base_url,
                "pages": pages,
                "pageCount": pages.len(),
            }))
        }

        "export_backup_to_path" => {
            let raw_path = payload
                .get("path")
                .and_then(Value::as_str)
                .ok_or("missing path")?;
            let path = decode_file_uri(raw_path);
            let json_str = st.core.library.export_backup_json().map_err(|e| e.to_string())?;
            std::fs::write(&path, json_str).map_err(|e| e.to_string())?;
            to_json(json!({ "cancelled": false, "path": path.to_string_lossy() }))
        }

        "export_backup_json" => {
            let json_str = st.core.library.export_backup_json().map_err(|e| e.to_string())?;
            let backups_dir = st.data_dir.join("backups");
            let _ = std::fs::create_dir_all(&backups_dir);
            let saved_path = backups_dir.join("maai-library-backup.json");
            let _ = std::fs::write(&saved_path, &json_str);
            to_json(json!({
                "json": json_str,
                "fileName": "maai-library-backup.json",
                "savedPath": saved_path.to_string_lossy(),
            }))
        }

        "clear_cache" => {
            st.core.cache.clear_all().map_err(|e| e.to_string())?;
            to_json(json!({ "ok": true }))
        }

        "clear_all_books" => {
            st.core.library.clear_all_books().map_err(|e| e.to_string())?;
            to_json(json!({ "ok": true }))
        }

        "set_cover_from_page" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or("missing bookId")?;
            let page = payload.get("page").and_then(Value::as_u64).unwrap_or(0) as usize;
            let book = st
                .core
                .library
                .get_book(book_id)
                .map_err(|e| e.to_string())?
                .ok_or("book not found")?;
            let session = get_or_open_local_session(&st, book_id, Path::new(&book.source_path))?;
            let raw = session.read_page_bytes(page).map_err(|e| e.to_string())?;
            let (thumb, _) = maai_core::pipeline::transcode_resized(&raw, 420, 600, "jpeg", 84)
                .map_err(|e| e.to_string())?;
            let rev = st.core.library.write_cover_bytes(book_id, &thumb)?;
            st.core.library.update_comics_cover_meta(&[book_id.to_string()], Some(book_id), rev)?;
            to_json(json!({ "rev": rev }))
        }

        "import_backup_from_path" => {
            let raw_path = payload
                .get("path")
                .and_then(Value::as_str)
                .ok_or("missing path")?;
            let path = decode_file_uri(raw_path);
            let read_err = loc(
                &st,
                "读取备份失败：",
                "Failed to read backup: ",
                "バックアップの読み込みに失敗しました: ",
            );
            let raw = std::fs::read_to_string(&path).map_err(|e| format!("{read_err}{e}"))?;
            let (books, bookmarks) = st
                .core
                .library
                .import_backup_json(&raw)
                .map_err(|e| e.to_string())?;
            rebuild_watchers(&st);
            to_json(json!({ "cancelled": false, "books": books, "bookmarks": bookmarks }))
        }

        "import_backup_json" => {
            let raw = payload
                .get("json")
                .and_then(Value::as_str)
                .ok_or("missing json")?;
            let (books, bookmarks) = st
                .core
                .library
                .import_backup_json(raw)
                .map_err(|e| e.to_string())?;
            rebuild_watchers(&st);
            to_json(json!({ "cancelled": false, "books": books, "bookmarks": bookmarks }))
        }

        "save_reader_settings" => {
            let s = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
            st.core
                .library
                .set_setting("reader_settings", &s)
                .map_err(|e| e.to_string())?;
            let _ = st.core.library.set_setting(
                "reader_settings.updated_at",
                &maai_core::library::now_ms().to_string(),
            );
            to_json(json!({ "ok": true }))
        }

        "set_book_reader_override" => {
            let book_id = payload
                .get("bookId")
                .and_then(Value::as_str)
                .ok_or("missing bookId")?;
            let mut map: serde_json::Map<String, Value> = st
                .core
                .library
                .get_setting("book_reader_overrides")
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            match payload.get("override") {
                Some(ov) if ov.is_object() => {
                    map.insert(book_id.to_string(), ov.clone());
                }
                _ => {
                    map.remove(book_id);
                }
            }
            let s = serde_json::to_string(&map).map_err(|e| e.to_string())?;
            st.core
                .library
                .set_setting("book_reader_overrides", &s)
                .map_err(|e| e.to_string())?;
            to_json(json!({ "overrides": map }))
        }

        "save_webdav_sync" => {
            let s = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
            st.core
                .library
                .set_setting("webdav_sync_config", &s)
                .map_err(|e| e.to_string())?;
            to_json(json!({ "ok": true }))
        }

        "test_webdav_sync" => {
            let url = payload
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if url.is_empty() {
                return Err(loc(
                    &st,
                    "请先填写 WebDAV 地址",
                    "Please enter a WebDAV URL first",
                    "先に WebDAV URL を入力してください",
                )
                .into());
            }
            let username = payload
                .get("username")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let password = payload
                .get("password")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let client = WebDavClient::new(url, username, password).map_err(|e| e.to_string())?;
            st.rt
                .block_on(client.test_connection())
                .map_err(|e| e.to_string())?;
            to_json(json!({ "ok": true }))
        }

        "run_webdav_sync" => {
            let saved: Value = st
                .core
                .library
                .get_setting("webdav_sync_config")
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_else(|| json!({}));
            let cfg = if payload.get("url").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty()) {
                payload.clone()
            } else {
                saved.clone()
            };
            let url = cfg.get("url").and_then(Value::as_str).unwrap_or("").trim().to_string();
            if url.is_empty() {
                return Err(loc(
                    &st,
                    "尚未配置 WebDAV 同步地址",
                    "WebDAV sync URL is not configured",
                    "WebDAV 同期 URL が設定されていません",
                )
                .into());
            }
            let username = cfg
                .get("username")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let password = cfg
                .get("password")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let remote_path = cfg
                .get("remotePath")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("maai-sync.json")
                .trim_start_matches('/')
                .to_string();
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("sync");

            let client = WebDavClient::new(&url, username, password).map_err(|e| e.to_string())?;
            let mut updated_books = 0usize;
            let mut merged_bookmarks = 0usize;

            if mode == "sync" || mode == "pull" {
                if let Some(remote_bytes) = st
                    .rt
                    .block_on(client.get_bytes(&remote_path))
                    .map_err(|e| e.to_string())?
                {
                    let remote_text = String::from_utf8(remote_bytes)
                        .map_err(|e| format!("Invalid UTF-8 in remote sync file: {e}"))?;
                    let (ub, mb) = st
                        .core
                        .library
                        .merge_sync_snapshot_json(&remote_text)
                        .map_err(|e| e.to_string())?;
                    updated_books = ub;
                    merged_bookmarks = mb;
                }
            }

            if mode == "sync" || mode == "push" {
                let snapshot = st
                    .core
                    .library
                    .export_sync_snapshot_json()
                    .map_err(|e| e.to_string())?;
                st.rt
                    .block_on(client.put_bytes(
                        &remote_path,
                        snapshot.into_bytes(),
                        "application/json; charset=utf-8",
                    ))
                    .map_err(|e| e.to_string())?;
            }

            let synced_at = maai_core::library::now_ms();
            let mut next_cfg = saved.as_object().cloned().unwrap_or_default();
            if let Some(obj) = cfg.as_object() {
                for (k, v) in obj {
                    if k != "mode" {
                        next_cfg.insert(k.clone(), v.clone());
                    }
                }
            }
            next_cfg.insert("lastSyncAt".into(), json!(synced_at));
            if let Ok(s) = serde_json::to_string(&next_cfg) {
                let _ = st.core.library.set_setting("webdav_sync_config", &s);
            }

            to_json(json!({
                "ok": true,
                "mode": mode,
                "updatedBooks": updated_books,
                "mergedBookmarks": merged_bookmarks,
                "syncedAt": synced_at,
                "config": next_cfg,
            }))
        }

        "save_library_prefs" => {
            let s = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
            st.core
                .library
                .set_setting("library_prefs", &s)
                .map_err(|e| e.to_string())?;
            to_json(json!({ "ok": true }))
        }

        "update_book_layout" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or("missing bookId")?;
            let read_dir = payload.get("readDirection").and_then(Value::as_str);
            let spread_offset = payload.get("spreadOffset").and_then(Value::as_i64).map(|v| v as i32);
            let auto_spread = payload.get("autoSpread").and_then(Value::as_bool);
            st.core
                .library
                .update_book_layout(book_id, read_dir, spread_offset, auto_spread)
                .map_err(|e| e.to_string())?;
            to_json(json!({ "ok": true }))
        }

        "batch_update_books" => {
            let ids: Vec<String> = payload
                .get("ids")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default();
            let series = payload.get("series").and_then(Value::as_str);
            let author = payload.get("author").and_then(Value::as_str);
            let add_tags: Vec<String> = payload
                .get("addTags")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default();
            let remove_tags: Vec<String> = payload
                .get("removeTags")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default();
            let updated = st
                .core
                .library
                .batch_update_books(&ids, series, author, &add_tags, &remove_tags)
                .map_err(|e| e.to_string())?;
            to_json(json!({ "updated": updated }))
        }

        "batch_delete_books" => {
            let ids: Vec<String> = payload
                .get("ids")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default();
            let mut private_paths = Vec::new();
            for id in &ids {
                if let Ok(Some(b)) = st.core.library.get_book(id) {
                    private_paths.push(b.source_path);
                }
                st.core.evict_local_session(id);
            }
            let deleted = st
                .core
                .library
                .batch_delete_books(&ids)
                .map_err(|e| e.to_string())?;
            for p in private_paths {
                cleanup_private_import_if_owned(&st.data_dir, &p);
            }
            to_json(json!({ "deleted": deleted }))
        }

        "organize_files" => {
            let ops: Vec<OrganizeOp> = serde_json::from_value(
                payload.get("ops").cloned().unwrap_or_else(|| json!([])),
            )
            .map_err(|e| format!("invalid organize ops: {e}"))?;
            let results = st.rt.block_on(maai_core::organize::execute_library_organize(
                ops,
                Some(true),
                None,
            ))?;
            for item in &results {
                if item.ok {
                    st.core.evict_local_session(&item.comic_id);
                    let _ = st
                        .core
                        .library
                        .update_book_source_path(&item.comic_id, &item.new_path);
                }
            }
            to_json(results)
        }

        "write_comic_info" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or("missing bookId")?;
            let book = st
                .core
                .library
                .get_book(book_id)
                .map_err(|e| e.to_string())?
                .ok_or("book not found")?;
            let meta = ComicInfoMeta {
                title: Some(book.title.clone()),
                series: book.series.clone(),
                writer: book.author.clone(),
                penciller: None,
                summary: book.summary.clone(),
                genre: None,
                tags: if book.tags.is_empty() {
                    None
                } else {
                    Some(book.tags.join(", "))
                },
                year: book.year,
                number: None,
                language_iso: None,
                page_count: if book.page_count > 0 {
                    Some(book.page_count)
                } else {
                    None
                },
                manga: Some(if book.read_direction == "ltr" {
                    "No".into()
                } else {
                    "YesAndRightToLeft".into()
                }),
            };
            let out_path = maai_core::comic_info::write_comic_info(book.source_path, meta)?;
            to_json(json!({ "path": out_path }))
        }

        "reveal_in_explorer" => {
            let raw_path = payload.get("path").and_then(Value::as_str).ok_or("missing path")?;
            let p = Path::new(raw_path);
            if !p.exists() {
                return Err(loc(
                    &st,
                    "源文件或目录不存在",
                    "Source file or folder does not exist",
                    "ソースファイルまたはフォルダーが見つかりません",
                )
                .into());
            }
            #[cfg(target_os = "windows")]
            {
                let win_path = raw_path.replace('/', "\\");
                if p.is_dir() {
                    let _ = std::process::Command::new("explorer.exe")
                        .arg(&win_path)
                        .spawn();
                } else {
                    let _ = std::process::Command::new("explorer.exe")
                        .arg(format!("/select,{win_path}"))
                        .spawn();
                }
            }
            #[cfg(target_os = "macos")]
            {
                let _ = std::process::Command::new("open").args(["-R", raw_path]).spawn();
            }
            #[cfg(target_os = "linux")]
            {
                let dir = p.parent().unwrap_or(p);
                let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
            }
            #[cfg(any(target_os = "android", target_os = "ios"))]
            {
                Err(loc(
                    &st,
                    "移动端不支持打开系统文件管理器定位",
                    "Revealing local files is not supported on mobile",
                    "モバイルではファイル場所の表示に対応していません",
                )
                .into())
            }
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                to_json(json!({ "ok": true }))
            }
        }

        "add_watched_folder_path" => {
            let raw_path = payload
                .get("path")
                .and_then(Value::as_str)
                .ok_or("missing path")?;
            let dir = decode_file_uri(raw_path);
            if !dir.is_dir() {
                return Err(loc(
                    &st,
                    "所选路径不是有效文件夹",
                    "Selected path is not a valid folder",
                    "選択されたパスは有効なフォルダーではありません",
                )
                .into());
            }
            let dir_str = dir.to_string_lossy().to_string();
            let mut folders = load_watched_folders(&st.core);
            if !folders.iter().any(|f| f.eq_ignore_ascii_case(&dir_str)) {
                folders.push(dir_str.clone());
                let s = serde_json::to_string(&folders).map_err(|e| e.to_string())?;
                st.core
                    .library
                    .set_setting("watched_folders", &s)
                    .map_err(|e| e.to_string())?;
                rebuild_watchers(&st);
            }
            let imported = st
                .core
                .library
                .import_local_path(&dir)
                .map_err(|e| e.to_string())?;
            to_json(json!({
                "cancelled": false,
                "folders": folders,
                "importedCount": imported.len(),
            }))
        }

        "remove_watched_folder" => {
            let target = payload.get("path").and_then(Value::as_str).ok_or("missing path")?;
            let mut folders = load_watched_folders(&st.core);
            folders.retain(|f| !f.eq_ignore_ascii_case(target));
            let s = serde_json::to_string(&folders).map_err(|e| e.to_string())?;
            st.core
                .library
                .set_setting("watched_folders", &s)
                .map_err(|e| e.to_string())?;
            rebuild_watchers(&st);
            to_json(json!({ "folders": folders }))
        }

        "rescan_watched_folders" => {
            let folders = load_watched_folders(&st.core);
            let mut total = 0usize;
            for dir in &folders {
                let p = Path::new(dir);
                if p.exists() {
                    if let Ok(list) = st.core.library.import_local_path(p) {
                        total += list.len();
                    }
                }
            }
            to_json(json!({ "importedCount": total }))
        }

        "prewarm_pages" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).unwrap_or("").to_string();
            let remote_sid = payload.get("remoteSessionId").and_then(Value::as_str).map(str::to_string);
            let pages: Vec<usize> = payload
                .get("pages")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_u64).map(|n| n as usize).collect())
                .unwrap_or_default();
            let max_width = payload.get("maxWidth").and_then(Value::as_u64).unwrap_or(0) as u32;
            let max_height = payload.get("maxHeight").and_then(Value::as_u64).unwrap_or(0) as u32;
            let smart = payload.get("smart").and_then(Value::as_bool).unwrap_or(false);
            let is_webtoon = payload.get("webtoon").and_then(Value::as_bool).unwrap_or(false);
            let auto_crop = payload.get("autoCrop").and_then(Value::as_bool).unwrap_or(false);
            let sharpen = payload.get("sharpen").and_then(Value::as_bool).unwrap_or(false);
            let sharp_strength = if sharpen {
                payload.get("sharpenStrength").and_then(Value::as_f64).unwrap_or(1.0) as f32
            } else {
                0.0
            };
            let sharp_radius = payload.get("sharpenRadius").and_then(Value::as_u64).unwrap_or(1).clamp(1, 3) as u32;
            let sharp_threshold = payload.get("sharpenThreshold").and_then(Value::as_u64).unwrap_or(6).min(40) as u8;

            if (!book_id.is_empty() || remote_sid.is_some()) && !pages.is_empty() {
                let epoch = st.prewarm_gen.fetch_add(1, Ordering::SeqCst) + 1;
                let st_clone = Arc::clone(&st);
                let sem = Arc::clone(&st.prewarm_sem);
                st.rt.spawn(async move {
                    let Ok(_permit) = sem.acquire_owned().await else {
                        return;
                    };
                    if st_clone.prewarm_gen.load(Ordering::SeqCst) != epoch {
                        return;
                    }
                    let _ = tokio::task::spawn_blocking(move || {
                        let (session, is_pdf) = if let Some(sid) = remote_sid.as_deref() {
                            match st_clone.core.get_remote_session(sid) {
                                Some(s) => (s, false),
                                None => return,
                            }
                        } else {
                            let Ok(Some(book)) = st_clone.core.library.get_book(&book_id) else {
                                return;
                            };
                            let Ok(s) = get_or_open_local_session(
                                &st_clone,
                                &book_id,
                                Path::new(&book.source_path),
                            ) else {
                                return;
                            };
                            (s, book.format.eq_ignore_ascii_case("pdf"))
                        };

                        let total = session.page_count();
                        let needs_enhance = auto_crop || sharp_strength > 0.02;
                        let cap = if is_pdf || needs_enhance { 2 } else { 6 };
                        let delivery_opts = PageDeliveryOpts {
                            max_width,
                            max_height,
                            format: String::new(),
                            quality: 88,
                            auto_crop,
                            sharpen_strength: sharp_strength,
                            sharpen_radius: sharp_radius,
                            sharpen_threshold: sharp_threshold,
                            smart,
                            slice_index: None,
                            slice_height: 2400,
                            split_half: None,
                        };
                        for idx in pages.into_iter().take(cap) {
                            if st_clone.prewarm_gen.load(Ordering::SeqCst) != epoch {
                                break;
                            }
                            if idx >= total {
                                continue;
                            }
                            let mut opts = delivery_opts.clone();
                            // In webtoon mode, proactively slice upcoming ultra-tall strips onto disk in 1 pass
                            if is_webtoon && !needs_enhance {
                                if let Some((ow, oh)) = session.probe_page_dimensions(idx) {
                                    if oh > 4096 && (oh as f32) > (ow as f32) * 2.2 {
                                        opts.max_width = 1440;
                                        opts.slice_index = Some(0);
                                        opts.slice_height = 2400;
                                    }
                                }
                            }
                            // Pre-transcode viewport JPEG / slices (or pass-through raw bytes) into L2c/L3 cache
                            let _ = st_clone
                                .core
                                .render_page_for_delivery(&session, idx, &opts);
                        }
                    })
                    .await;
                });
            }
            to_json(json!({ "ok": true }))
        }

        "scrape_missing_covers" => {
            let groups = payload
                .get("groups")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut matched = 0usize;
            let total = groups.len();
            for g in groups {
                let name = g.get("name").and_then(Value::as_str).unwrap_or("").trim();
                let book_ids: Vec<String> = g
                    .get("bookIds")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                    .unwrap_or_default();
                if name.is_empty() || book_ids.is_empty() {
                    continue;
                }
                if let Ok(candidates) = st
                    .rt
                    .block_on(maai_core::metadata::search_manga_metadata(
                        name.to_string(),
                        "bangumi".to_string(),
                    ))
                {
                    if let Some(cover_url) = candidates.into_iter().find_map(|c| c.cover_url) {
                        let cover_id = format!("series-{}", book_ids[0]);
                        if st
                            .rt
                            .block_on(maai_core::metadata::save_metadata_cover_for_comics(
                                &st.core.library,
                                cover_url,
                                cover_id,
                                book_ids,
                            ))
                            .is_ok()
                        {
                            matched += 1;
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(320));
            }
            to_json(json!({ "matched": matched, "total": total }))
        }

        _ => Err(format!("unknown action: {action}")),
    }
}

fn to_json<T: serde::Serialize>(value: T) -> Result<String, String> {
    serde_json::to_string(&value).map_err(|e| e.to_string())
}
