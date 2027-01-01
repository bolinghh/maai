use std::{net::SocketAddr, path::Path, sync::Arc};

use axum::{
    body::Bytes,
    extract::{Path as AxumPath, Query, Request, State},
    http::{header, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use mdns_sd::{ServiceDaemon, ServiceInfo};
use serde::Deserialize;
use tokio::sync::oneshot;
use tower_http::cors::CorsLayer;

use maai_core::{
    archive::BookSession,
    library::ProgressSyncItem,
    remote::lan::{LanPagesResponse, LanServerInfo},
    Core, PageDeliveryOpts,
};

pub const MDNS_SERVICE_TYPE: &str = "_maai._tcp.local.";

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub bind_addr: SocketAddr,
    pub server_name: String,
    pub server_id: String,
    /// Optional Bearer pairing token (empty = open on LAN).
    pub token: String,
    pub advertise_mdns: bool,
}

impl Default for ServerConfig {
    fn default() -> Self {
        let hostname = std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .unwrap_or_else(|_| "Maai-Server".into());
        Self {
            bind_addr: SocketAddr::from(([0, 0, 0, 0], 17890)),
            server_name: hostname,
            server_id: uuid::Uuid::new_v4().to_string(),
            token: uuid::Uuid::new_v4().simple().to_string()[..12].to_string(),
            advertise_mdns: true,
        }
    }
}

#[derive(Clone)]
struct AppState {
    core: Arc<Core>,
    cfg: Arc<ServerConfig>,
}

/// Handle to a running embedded or standalone `maai-server`.
/// Dropping or calling `stop()` cleanly shuts down the HTTP server and unregisters mDNS.
pub struct ServerHandle {
    pub addr: SocketAddr,
    pub token: String,
    pub server_name: String,
    shutdown_tx: Option<oneshot::Sender<()>>,
    mdns: Option<(ServiceDaemon, String)>,
}

impl ServerHandle {
    /// Pairing URI that mobile clients can scan via QR code or enter manually.
    pub fn pairing_uri(&self, local_ip: &str) -> String {
        format!(
            "maai://connect?url=http://{}:{}&token={}&name={}",
            local_ip,
            self.addr.port(),
            self.token,
            url_encode_simple(&self.server_name)
        )
    }

    pub fn stop(mut self) {
        self.stop_inner();
    }

    fn stop_inner(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        if let Some((daemon, fullname)) = self.mdns.take() {
            let _ = daemon.unregister(&fullname);
            let _ = daemon.shutdown();
        }
    }
}

impl Drop for ServerHandle {
    fn drop(&mut self) {
        self.stop_inner();
    }
}

/// Start `maai-server` on the current Tokio runtime.
/// Used both by desktop ("one-click LAN share" & embedded loopback stream) and standalone NAS Docker binary.
pub async fn start_server(core: Arc<Core>, cfg: ServerConfig) -> Result<ServerHandle, String> {
    let listener = tokio::net::TcpListener::bind(cfg.bind_addr)
        .await
        .map_err(|e| format!("failed to bind {}: {e}", cfg.bind_addr))?;
    let actual_addr = listener
        .local_addr()
        .map_err(|e| format!("local_addr error: {e}"))?;

    let cfg_arc = Arc::new(cfg.clone());
    let state = AppState {
        core,
        cfg: Arc::clone(&cfg_arc),
    };

    let authed_routes = Router::new()
        .route("/api/v1/info", get(handle_info))
        .route("/api/v1/library", get(handle_library))
        .route("/api/v1/books/{id}/pages", get(handle_book_pages))
        .route("/api/v1/books/{id}/page/{index}", get(handle_book_page))
        .route("/api/v1/books/{id}/thumb/{index}", get(handle_book_thumb))
        .route("/api/v1/books/{id}/cover", get(handle_book_cover))
        .route("/api/v1/remote/{sid}/page/{index}", get(handle_remote_page))
        .route("/api/v1/remote/{sid}/thumb/{index}", get(handle_remote_thumb))
        .route("/api/v1/sync/progress", post(handle_sync_progress))
        .layer(middleware::from_fn_with_state(state.clone(), auth_middleware));

    let app = Router::new()
        .route("/health", get(|| async { "ok" }))
        .merge(authed_routes)
        .layer(CorsLayer::permissive())
        .with_state(state);

    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

    tokio::spawn(async move {
        let server = axum::serve(listener, app).with_graceful_shutdown(async {
            let _ = shutdown_rx.await;
        });
        if let Err(e) = server.await {
            tracing::error!("maai-server exited with error: {e}");
        }
    });

    let mdns = if cfg.advertise_mdns {
        start_mdns(&cfg.server_name, &cfg.server_id, actual_addr.port())
    } else {
        None
    };

    Ok(ServerHandle {
        addr: actual_addr,
        token: cfg.token,
        server_name: cfg.server_name,
        shutdown_tx: Some(shutdown_tx),
        mdns,
    })
}

fn start_mdns(name: &str, server_id: &str, port: u16) -> Option<(ServiceDaemon, String)> {
    let daemon = ServiceDaemon::new().ok()?;
    let instance = format!("Maai-{name}");
    let host_label = format!("{}.local.", sanitize_host(name));
    let props = [("id", server_id), ("name", name), ("ver", env!("CARGO_PKG_VERSION"))];
    let info = ServiceInfo::new(
        MDNS_SERVICE_TYPE,
        &instance,
        &host_label,
        "",
        port,
        &props[..],
    )
    .ok()?
    .enable_addr_auto();
    let fullname = info.get_fullname().to_string();
    daemon.register(info).ok()?;
    Some((daemon, fullname))
}

async fn auth_middleware(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let expected = &state.cfg.token;
    if !expected.is_empty() {
        let header_ok = req
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .is_some_and(|tok| tok == expected);

        let query_ok = req
            .uri()
            .query()
            .is_some_and(|q| q.split('&').any(|pair| pair == format!("token={expected}")));

        if !header_ok && !query_ok {
            return (StatusCode::UNAUTHORIZED, "Invalid or missing pairing token").into_response();
        }
    }
    next.run(req).await
}

async fn handle_info(State(state): State<AppState>) -> Json<LanServerInfo> {
    let count = state.core.library.count_books().unwrap_or(0);
    Json(LanServerInfo {
        server_id: state.cfg.server_id.clone(),
        name: state.cfg.server_name.clone(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        book_count: count,
    })
}

#[derive(Deserialize)]
struct LibraryQuery {
    q: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
}

async fn handle_library(
    State(state): State<AppState>,
    Query(query): Query<LibraryQuery>,
) -> Result<Json<Vec<maai_core::library::BookRecord>>, (StatusCode, String)> {
    let books = state
        .core
        .library
        .list_books(
            query.q.as_deref(),
            query.limit.unwrap_or(500).min(2000),
            query.offset.unwrap_or(0),
        )
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(books))
}

fn get_or_open_session(state: &AppState, book_id: &str) -> Result<Arc<BookSession>, (StatusCode, String)> {
    if let Some(hit) = state.core.sessions.get(book_id) {
        return Ok(hit);
    }
    let book = state
        .core
        .library
        .get_book(book_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| (StatusCode::NOT_FOUND, "book not found".into()))?;
    state
        .core
        .get_or_open_local_session(book_id, Path::new(&book.source_path))
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn handle_book_pages(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<LanPagesResponse>, (StatusCode, String)> {
    let id_clone = id.clone();
    let st = state.clone();
    let session = tokio::task::spawn_blocking(move || get_or_open_session(&st, &id_clone))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))??;
    Ok(Json(LanPagesResponse {
        book_id: id,
        title: session.title.clone(),
        pages: session.pages(),
    }))
}

#[derive(Deserialize, Default)]
struct PageQuery {
    /// Target max width (e.g. `1600` for double-page spread, `2200` for single page). 0 or omitted = original.
    w: Option<u32>,
    /// Target max height (used in smart viewport delivery for normal aspect pages).
    h: Option<u32>,
    /// Output format: `webp` | `jpeg` | `png`.
    fmt: Option<String>,
    /// Quality 50..=95.
    q: Option<u8>,
    /// Auto-crop solid margins (`1` = on).
    crop: Option<u8>,
    /// Luminance USM sharpen strength (`0.0..=3.0`).
    sharp: Option<f32>,
    /// USM blur radius (`1..=3`).
    srad: Option<u32>,
    /// USM screentone noise threshold (`0..=40`).
    sthr: Option<u8>,
    /// Smart viewport mode (`1`): zero-touch pass-through when already viewport-sized & <= 3 MB;
    /// fast RGB-direct SIMD downscale only when oversized or heavy.
    smart: Option<u8>,
    /// 0-based vertical tile index for ultra-tall stitched webtoon strips.
    slice: Option<u32>,
    /// Tile height in scaled pixels (default 2400).
    #[serde(rename = "sliceH")]
    slice_h: Option<u32>,
    /// Optional horizontal spread half split (`left` or `right`).
    half: Option<String>,
}

fn render_session_page(
    core: &Core,
    session: &BookSession,
    index: usize,
    query: &PageQuery,
) -> Result<(Arc<[u8]>, String), (StatusCode, String)> {
    let split_half = match query.half.as_deref() {
        Some("left") | Some("1") => Some(1),
        Some("right") | Some("2") => Some(2),
        _ => None,
    };
    let opts = PageDeliveryOpts {
        max_width: query.w.unwrap_or(0),
        max_height: query.h.unwrap_or(0),
        format: query.fmt.clone().unwrap_or_default(),
        quality: query.q.unwrap_or(88),
        auto_crop: query.crop.unwrap_or(0) != 0,
        sharpen_strength: query.sharp.unwrap_or(0.0),
        sharpen_radius: query.srad.unwrap_or(1),
        sharpen_threshold: query.sthr.unwrap_or(6),
        smart: query.smart.unwrap_or(0) != 0,
        slice_index: query.slice,
        slice_height: query.slice_h.unwrap_or(2400),
        split_half,
    };
    core.render_page_for_delivery(session, index, &opts)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

fn image_response(bytes: Arc<[u8]>, mime: String, cache_control: &'static str) -> Response {
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, cache_control.to_string()),
        ],
        Bytes::from_owner(bytes),
    )
        .into_response()
}

async fn handle_book_page(
    State(state): State<AppState>,
    AxumPath((id, index)): AxumPath<(String, usize)>,
    Query(query): Query<PageQuery>,
) -> Result<Response, (StatusCode, String)> {
    let st = state.clone();
    let (bytes, mime) = tokio::task::spawn_blocking(move || {
        let session = get_or_open_session(&st, &id)?;
        render_session_page(&st.core, &session, index, &query)
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))??;

    // Avoid duplicating full-resolution manga pages into client HTTP disk caches
    Ok(image_response(bytes, mime, "no-store"))
}

async fn handle_book_thumb(
    State(state): State<AppState>,
    AxumPath((id, index)): AxumPath<(String, usize)>,
) -> Result<Response, (StatusCode, String)> {
    let st = state.clone();
    let q = PageQuery {
        w: Some(320),
        fmt: Some("jpeg".into()),
        q: Some(78),
        ..PageQuery::default()
    };
    let (bytes, mime) = tokio::task::spawn_blocking(move || {
        let session = get_or_open_session(&st, &id)?;
        render_session_page(&st.core, &session, index, &q)
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))??;

    Ok(image_response(bytes, mime, "public, max-age=86400"))
}

async fn handle_remote_page(
    State(state): State<AppState>,
    AxumPath((sid, index)): AxumPath<(String, usize)>,
    Query(query): Query<PageQuery>,
) -> Result<Response, (StatusCode, String)> {
    let st = state.clone();
    let (bytes, mime) = tokio::task::spawn_blocking(move || {
        let session = st
            .core
            .get_remote_session(&sid)
            .ok_or_else(|| (StatusCode::NOT_FOUND, "remote session expired or not found".into()))?;
        render_session_page(&st.core, &session, index, &query)
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))??;

    Ok(image_response(bytes, mime, "no-store"))
}

async fn handle_remote_thumb(
    State(state): State<AppState>,
    AxumPath((sid, index)): AxumPath<(String, usize)>,
) -> Result<Response, (StatusCode, String)> {
    let st = state.clone();
    let q = PageQuery {
        w: Some(320),
        fmt: Some("jpeg".into()),
        q: Some(78),
        ..PageQuery::default()
    };
    let (bytes, mime) = tokio::task::spawn_blocking(move || {
        let session = st
            .core
            .get_remote_session(&sid)
            .ok_or_else(|| (StatusCode::NOT_FOUND, "remote session expired or not found".into()))?;
        render_session_page(&st.core, &session, index, &q)
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))??;

    Ok(image_response(bytes, mime, "public, max-age=86400"))
}

async fn handle_book_cover(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Result<Response, (StatusCode, String)> {
    let st = state.clone();
    let (bytes, mime) = tokio::task::spawn_blocking(move || -> Result<(Arc<[u8]>, String), (StatusCode, String)> {
        let book = st
            .core
            .library
            .get_book(&id)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or_else(|| (StatusCode::NOT_FOUND, "book not found".into()))?;

        if let Some(cover_id) = book.cover_id.as_deref() {
            let ram_key = format!("cover:{cover_id}:{}", book.cover_rev);
            if let Some(hit) = st.core.cache.get_encoded(&ram_key) {
                let mime = maai_core::library::sniff_image_mime(&hit).to_string();
                return Ok((hit, mime));
            }
            if let Some(path) = st.core.library.cover_path(cover_id) {
                if let Ok(bytes) = std::fs::read(&path) {
                    let mime = maai_core::library::sniff_image_mime(&bytes).to_string();
                    let arc: Arc<[u8]> = Arc::from(bytes);
                    st.core.cache.put_encoded(ram_key, Arc::clone(&arc));
                    return Ok((arc, mime));
                }
            }
        }

        // First-page fallback cover: open transiently without polluting reader `sessions` or `raw_ram`
        let reuse = st.core.sessions.get(&id);
        let session = match reuse.as_ref() {
            Some(s) => Arc::clone(s),
            None => st
                .core
                .open_local_book(Path::new(&book.source_path), None)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?,
        };
        let q = PageQuery {
            w: Some(320),
            fmt: Some("jpeg".into()),
            q: Some(78),
            ..PageQuery::default()
        };
        let (arc, mime) = render_session_page(&st.core, &session, 0, &q)?;
        if reuse.is_none() {
            st.core.cache.evict_raw(&session.book_key, 0);
        }
        let cover_id = format!("auto-{id}");
        if let Ok(rev) = st.core.library.write_cover_bytes(&cover_id, &arc) {
            let _ = st.core.library.update_comics_cover_meta(&[id], Some(&cover_id), rev);
        }
        Ok((arc, mime))
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))??;

    Ok(image_response(bytes, mime, "public, max-age=86400"))
}

async fn handle_sync_progress(
    State(state): State<AppState>,
    Json(items): Json<Vec<ProgressSyncItem>>,
) -> Result<Json<Vec<ProgressSyncItem>>, (StatusCode, String)> {
    let merged = state
        .core
        .library
        .merge_progress(&items)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(merged))
}

fn sanitize_host(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(32)
        .collect();
    if cleaned.is_empty() {
        "maai-server".into()
    } else {
        cleaned
    }
}

fn url_encode_simple(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}
