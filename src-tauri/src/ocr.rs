use serde::Serialize;
use std::{
    fs,
    io,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const OCR_IDLE_TIMEOUT_MS: u64 = 15 * 60 * 1000;
static LAST_OCR_ACTIVITY_MS: AtomicU64 = AtomicU64::new(0);
static REAPER_STARTED: AtomicBool = AtomicBool::new(false);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn touch_ocr_activity() {
    LAST_OCR_ACTIVITY_MS.store(now_epoch_ms(), Ordering::Relaxed);
}

fn ensure_idle_reaper() {
    if REAPER_STARTED
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
        .is_err()
    {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(60));
        interval.tick().await;
        loop {
            interval.tick().await;
            if crate::translation::active_local_ocr_requests() > 0 {
                touch_ocr_activity();
                continue;
            }
            let last = LAST_OCR_ACTIVITY_MS.load(Ordering::Relaxed);
            if last == 0 || now_epoch_ms().saturating_sub(last) < OCR_IDLE_TIMEOUT_MS {
                continue;
            }
            let has_running = child()
                .lock()
                .ok()
                .and_then(|mut guard| {
                    guard
                        .as_mut()
                        .and_then(|(proc, _)| proc.try_wait().ok().map(|status| status.is_none()))
                })
                .unwrap_or(false);
            if has_running {
                stop_owned_ocr();
            }
        }
    });
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrRuntimeStatus {
    pub installed: bool,
    pub source: String,
    pub path: String,
    pub removable: bool,
}

enum ResolvedRuntime {
    Standalone { root: PathBuf, source: &'static str, removable: bool },
    DevPython { dev_root: PathBuf, python: PathBuf },
}

fn child() -> &'static Mutex<Option<(Child, u16)>> {
    static CHILD: OnceLock<Mutex<Option<(Child, u16)>>> = OnceLock::new();
    CHILD.get_or_init(|| Mutex::new(None))
}

fn local_port(endpoint: &str) -> Result<u16, String> {
    let url = reqwest::Url::parse(endpoint).map_err(|_| "OCR 地址无效。")?;
    if url.scheme() != "http"
        || !matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "" | "/" | "/ocr")
    {
        return Err("自动启动仅支持本机 HTTP OCR 地址。".into());
    }
    let port = url.port_or_known_default().filter(|port| *port > 0).ok_or("OCR 端口无效。")?;
    Ok(port)
}

fn is_valid_runtime_dir(dir: &Path) -> bool {
    dir.join("mangareader-ocr.exe").is_file() && dir.join("models").join("manifest.json").is_file()
}

fn appdata_runtime_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|_| "无法定位 OCR 数据目录。")?.join("ocr").join("runtime"))
}

fn resolve_runtime(app: &tauri::AppHandle) -> Result<Option<ResolvedRuntime>, String> {
    let appdata = appdata_runtime_dir(app)?;
    if is_valid_runtime_dir(&appdata) {
        return Ok(Some(ResolvedRuntime::Standalone { root: appdata, source: "appdata", removable: true }));
    }
    if let Ok(resource_root) = app.path().resource_dir() {
        let bundled = resource_root.join("ocr-runtime");
        if is_valid_runtime_dir(&bundled) {
            return Ok(Some(ResolvedRuntime::Standalone { root: bundled, source: "bundled", removable: false }));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let portable = dir.join("ocr-runtime");
            if is_valid_runtime_dir(&portable) {
                return Ok(Some(ResolvedRuntime::Standalone { root: portable, source: "portable", removable: false }));
            }
        }
    }
    if cfg!(debug_assertions) {
        let dev_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../ocr");
        let python = dev_root.join(".venv/Scripts/python.exe");
        if python.is_file() {
            return Ok(Some(ResolvedRuntime::DevPython { dev_root, python }));
        }
    }
    Ok(None)
}

fn status_from_app(app: &tauri::AppHandle) -> Result<OcrRuntimeStatus, String> {
    match resolve_runtime(app)? {
        Some(ResolvedRuntime::Standalone { root, source, removable }) => Ok(OcrRuntimeStatus {
            installed: true,
            source: source.into(),
            path: root.to_string_lossy().into_owned(),
            removable,
        }),
        Some(ResolvedRuntime::DevPython { dev_root, .. }) => Ok(OcrRuntimeStatus {
            installed: true,
            source: "dev".into(),
            path: dev_root.to_string_lossy().into_owned(),
            removable: false,
        }),
        None => Ok(OcrRuntimeStatus {
            installed: false,
            source: "none".into(),
            path: appdata_runtime_dir(app)?.to_string_lossy().into_owned(),
            removable: false,
        }),
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let to = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&entry.path(), &to)?;
        } else if file_type.is_file() {
            fs::copy(entry.path(), &to)?;
        }
    }
    Ok(())
}

fn locate_runtime_inside(dir: &Path) -> Option<PathBuf> {
    if is_valid_runtime_dir(dir) {
        return Some(dir.to_path_buf());
    }
    let nested = dir.join("ocr-runtime");
    if is_valid_runtime_dir(&nested) {
        return Some(nested);
    }
    if let Ok(mut entries) = fs::read_dir(dir) {
        let mut subdirs = Vec::new();
        while let Some(Ok(entry)) = entries.next() {
            if entry.path().is_dir() {
                subdirs.push(entry.path());
            }
        }
        if subdirs.len() == 1 && is_valid_runtime_dir(&subdirs[0]) {
            return Some(subdirs.remove(0));
        }
    }
    None
}

fn extract_zip_safely(zip_path: &Path, target_dir: &Path) -> Result<(), String> {
    let file = fs::File::open(zip_path).map_err(|e| format!("无法打开扩展包文件：{e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|_| "所选文件不是有效的 ZIP 扩展包。")?;
    if archive.len() > 20_000 {
        return Err("扩展包内文件数量异常，已中止解压。".into());
    }
    fs::create_dir_all(target_dir).map_err(|e| format!("无法创建临时目录：{e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| format!("读取压缩包条目失败：{e}"))?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err("扩展包含不安全路径，已拒绝导入。".into());
        };
        let out_path = target_dir.join(rel);
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| format!("创建目录失败：{e}"))?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
            }
            let mut out_file = fs::File::create(&out_path).map_err(|e| format!("写入文件失败：{e}"))?;
            io::copy(&mut entry, &mut out_file).map_err(|e| format!("解压文件失败：{e}"))?;
        }
    }
    Ok(())
}

fn install_pack_sync(source_path: &Path, target_dir: &Path) -> Result<(), String> {
    let parent = target_dir.parent().ok_or("无效的目标安装目录。")?;
    fs::create_dir_all(parent).map_err(|e| format!("无法创建 OCR 目录：{e}"))?;
    let staging = parent.join("runtime.staging");
    let extract_tmp = parent.join("runtime.extract");
    let backup = parent.join("runtime.old");
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_dir_all(&extract_tmp);
    let _ = fs::remove_dir_all(&backup);

    let ready_dir = if source_path.is_file() {
        extract_zip_safely(source_path, &extract_tmp)?;
        let Some(found) = locate_runtime_inside(&extract_tmp) else {
            let _ = fs::remove_dir_all(&extract_tmp);
            return Err("压缩包内未找到有效的 OCR 运行时（缺少 mangareader-ocr.exe 或 models/manifest.json）。".into());
        };
        if found == extract_tmp {
            extract_tmp.clone()
        } else {
            fs::rename(&found, &staging).or_else(|_| copy_dir_recursive(&found, &staging)).map_err(|e| format!("整理扩展包文件失败：{e}"))?;
            let _ = fs::remove_dir_all(&extract_tmp);
            staging.clone()
        }
    } else if source_path.is_dir() {
        let Some(found) = locate_runtime_inside(source_path) else {
            return Err("所选目录不是有效的 ocr-runtime（缺少 mangareader-ocr.exe 或 models/manifest.json）。".into());
        };
        if found == target_dir {
            return Ok(());
        }
        copy_dir_recursive(&found, &staging).map_err(|e| format!("复制 OCR 运行时失败：{e}"))?;
        staging.clone()
    } else {
        return Err("所选 OCR 扩展包路径不存在。".into());
    };

    if !is_valid_runtime_dir(&ready_dir) {
        let _ = fs::remove_dir_all(&ready_dir);
        return Err("OCR 扩展包校验失败，请确认文件完整。".into());
    }

    stop_owned_ocr();
    let had_old = target_dir.exists();
    if had_old {
        fs::rename(target_dir, &backup).map_err(|e| {
            let _ = fs::remove_dir_all(&ready_dir);
            format!("无法替换现有 OCR 运行时（请确认没有占用进程）：{e}")
        })?;
    }
    if let Err(e) = fs::rename(&ready_dir, target_dir) {
        if had_old {
            let _ = fs::rename(&backup, target_dir);
        }
        let _ = fs::remove_dir_all(&ready_dir);
        return Err(format!("安装 OCR 运行时失败：{e}"));
    }
    if had_old {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok(())
}

#[tauri::command]
pub fn get_ocr_runtime_status(app: tauri::AppHandle) -> Result<OcrRuntimeStatus, String> {
    status_from_app(&app)
}

#[tauri::command]
pub async fn install_ocr_runtime_pack(app: tauri::AppHandle, path: String) -> Result<OcrRuntimeStatus, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("请选择 OCR 扩展包（.zip）或 ocr-runtime 目录。".into());
    }
    let source = PathBuf::from(trimmed);
    let target = appdata_runtime_dir(&app)?;
    tokio::task::spawn_blocking(move || install_pack_sync(&source, &target))
        .await
        .map_err(|_| "导入 OCR 扩展包任务异常中止。".to_string())??;
    status_from_app(&app)
}

#[tauri::command]
pub async fn remove_ocr_runtime_pack(app: tauri::AppHandle) -> Result<OcrRuntimeStatus, String> {
    let target = appdata_runtime_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        stop_owned_ocr();
        if target.exists() {
            fs::remove_dir_all(&target).map_err(|e| format!("卸载 OCR 扩展包失败：{e}"))?;
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|_| "卸载 OCR 扩展包任务异常中止。".to_string())??;
    status_from_app(&app)
}

fn start_process(app: &tauri::AppHandle, port: u16) -> Result<(), String> {
    let mut running = child().lock().map_err(|_| "无法检查 OCR 进程。")?;
    if let Some((process, active_port)) = running.as_mut() {
        if process.try_wait().map_err(|_| "无法检查 OCR 进程。")?.is_none() {
            return if *active_port == port {
                Ok(())
            } else {
                Err(format!("OCR 已在本机 {active_port} 端口运行，请使用原地址或重新启动应用后更换端口。"))
            };
        }
    }
    let data_root = app.path().app_data_dir().map_err(|_| "无法定位 OCR 数据目录。")?.join("ocr");
    let resolved = resolve_runtime(app)?;
    let mut command = match resolved {
        Some(ResolvedRuntime::Standalone { root, .. }) => {
            let bundled = root.join("mangareader-ocr.exe");
            let mut command = Command::new(bundled);
            command.current_dir(&root).env("MANGAREADER_OCR_BUNDLED_MODELS", root.join("models"));
            command
        }
        Some(ResolvedRuntime::DevPython { dev_root, python }) => {
            let mut command = Command::new(python);
            command.arg(dev_root.join("ocr_server.py")).current_dir(&dev_root).env("MANGAREADER_OCR_BUNDLED_MODELS", dev_root.join("models"));
            command
        }
        None => {
            return Err(if cfg!(debug_assertions) {
                "开发环境尚未准备 OCR，请运行 ocr/setup-ocr.cmd，或在“翻译服务设置”中导入独立 OCR 扩展包。".into()
            } else {
                "尚未安装本地 OCR 运行时。请在“翻译服务设置”中导入独立 OCR 扩展包（.zip 或 ocr-runtime 目录），或使用含 OCR 的离线完整版安装包。".into()
            });
        }
    };
    let listener = std::net::TcpListener::bind(("127.0.0.1", port)).map_err(|_| format!("本机 {port} 端口已被其他程序占用，请修改 OCR 地址的端口后重试。"))?;
    drop(listener);
    command.arg("--port").arg(port.to_string()).env("MANGAREADER_OCR_MODELS", data_root.join("models")).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    *running = Some((command.spawn().map_err(|_| "无法启动 OCR，请检查 OCR 运行时或重新导入扩展包。")?, port));
    touch_ocr_activity();
    ensure_idle_reaper();
    Ok(())
}

fn start_gate() -> &'static tokio::sync::Mutex<()> {
    static GATE: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    GATE.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn health_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .no_proxy()
                .timeout(std::time::Duration::from_secs(2))
                .build()
                .map_err(|_| "无法检测 OCR 服务。".to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

#[tauri::command]
pub async fn start_local_ocr(app: tauri::AppHandle, endpoint: String) -> Result<(), String> {
    let port = local_port(&endpoint)?;
    let _gate = start_gate().lock().await;
    let client = health_client()?;
    let url = format!("http://127.0.0.1:{port}/health");
    // Reuse a compatible manually started service without taking ownership of it.
    if let Ok(response) = client.get(&url).send().await {
        if let Ok(value) = response.json::<serde_json::Value>().await {
            if value["ok"] == true && value["protocolVersion"].as_u64().unwrap_or(0) >= 2 && value["typesettingGeometry"] == true {
                touch_ocr_activity();
                return Ok(());
            }
        }
    }
    start_process(&app, port)?;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
    let mut attempt = 0u32;
    while tokio::time::Instant::now() < deadline {
        if let Ok(response) = client.get(&url).send().await {
            if let Ok(value) = response.json::<serde_json::Value>().await {
                if value["ok"] == true && value["protocolVersion"].as_u64().unwrap_or(0) >= 2 && value["typesettingGeometry"] == true {
                    touch_ocr_activity();
                    return Ok(());
                }
            }
        }
        {
            let mut running = child().lock().map_err(|_| "无法检查 OCR 进程。")?;
            if let Some((process, _)) = running.as_mut() {
                if process.try_wait().map_err(|_| "无法检查 OCR 进程。")?.is_some() {
                    return Err("OCR 启动失败，请检查 OCR 运行时或重新导入扩展包。".into());
                }
            }
        }
        attempt = attempt.saturating_add(1);
        let poll_ms = if attempt <= 20 { 50 } else { 200 };
        tokio::time::sleep(std::time::Duration::from_millis(poll_ms)).await;
    }
    stop_owned_ocr();
    Err("OCR 启动超时，请稍后重试。".into())
}

pub fn stop_owned_ocr() {
    if let Ok(mut value) = child().lock() {
        if let Some((mut process, _port)) = value.take() {
            let _ = process.kill();
            let _ = process.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn launcher_accepts_only_local_root_addresses_with_a_valid_port() {
        assert_eq!(local_port("http://127.0.0.1:8876").unwrap(), 8876);
        assert_eq!(local_port("http://localhost:8877/ocr").unwrap(), 8877);
        for endpoint in [
            "http://127.0.0.1:0",
            "https://example.com",
            "http://127.0.0.1.attacker.com:8876",
            "http://user:secret@localhost:8876",
            "http://localhost:8876/arbitrary-script",
            "http://localhost:8876?command=run",
        ] {
            assert!(local_port(endpoint).is_err());
        }
    }
}
