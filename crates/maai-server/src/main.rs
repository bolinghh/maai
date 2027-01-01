use std::{net::SocketAddr, path::PathBuf};

use maai_core::{Core, CoreConfig};
use maai_server::{start_server, ServerConfig};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "maai_server=info,maai_core=info".into()),
        )
        .init();

    let port: u16 = std::env::var("MAAI_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(17890);
    let data_dir = PathBuf::from(std::env::var("MAAI_DATA_DIR").unwrap_or_else(|_| "/data".into()));
    let cache_dir =
        PathBuf::from(std::env::var("MAAI_CACHE_DIR").unwrap_or_else(|_| "/cache".into()));
    let books_dir = std::env::var("MAAI_BOOKS_DIR").ok().map(PathBuf::from);
    let token = std::env::var("MAAI_TOKEN").unwrap_or_default();
    let server_name = std::env::var("MAAI_NAME").unwrap_or_else(|_| "Maai-NAS".into());

    let core = Core::open(CoreConfig::desktop_default(data_dir, cache_dir))?;

    if let Some(dir) = books_dir {
        tracing::info!("Scanning books directory: {}", dir.display());
        match core.library.import_local_path(&dir) {
            Ok(imported) => tracing::info!("Indexed {} books", imported.len()),
            Err(e) => tracing::warn!("Initial scan error: {e}"),
        }
    }

    let cfg = ServerConfig {
        bind_addr: SocketAddr::from(([0, 0, 0, 0], port)),
        server_name,
        token,
        advertise_mdns: std::env::var("MAAI_MDNS").map(|v| v != "0").unwrap_or(true),
        ..ServerConfig::default()
    };

    let handle = start_server(core, cfg).await?;
    tracing::info!(
        "maai-server listening on http://{} (token={})",
        handle.addr,
        if handle.token.is_empty() {
            "<open>"
        } else {
            &handle.token
        }
    );

    tokio::signal::ctrl_c().await?;
    handle.stop();
    Ok(())
}
