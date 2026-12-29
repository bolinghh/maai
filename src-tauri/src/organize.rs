use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Component, Path, PathBuf},
};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeOp {
    pub comic_id: String,
    pub old_path: String,
    pub new_path: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeResultItem {
    pub comic_id: String,
    pub old_path: String,
    pub new_path: String,
    pub ok: bool,
    pub error: Option<String>,
}

fn validate_absolute_no_traversal(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("路径必须是绝对路径".into());
    }
    for comp in path.components() {
        if matches!(comp, Component::ParentDir) {
            return Err("路径包含非法上级跳转 (..)".into());
        }
    }
    Ok(())
}

fn same_path_ci(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        a.to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .eq_ignore_ascii_case(b.to_string_lossy().replace('/', "\\").trim_end_matches('\\'))
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目标目录失败：{e}"))?;
    let entries = fs::read_dir(src).map_err(|e| format!("读取源目录失败：{e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("遍历源目录失败：{e}"))?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        let ft = entry.file_type().map_err(|e| format!("读取文件类型失败：{e}"))?;
        if ft.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if ft.is_file() {
            fs::copy(&src_path, &dst_path).map_err(|e| format!("复制文件失败：{e}"))?;
        }
    }
    Ok(())
}

fn move_entry(old_path: &Path, new_path: &Path, is_dir: bool) -> Result<(), String> {
    validate_absolute_no_traversal(old_path)?;
    validate_absolute_no_traversal(new_path)?;
    if !old_path.exists() {
        return Err("源文件或目录不存在".into());
    }
    if same_path_ci(old_path, new_path) {
        // Case-only rename on Windows: rename via temp hop if exact spelling differs
        if old_path.to_string_lossy() == new_path.to_string_lossy() {
            return Ok(());
        }
        let tmp = old_path.with_file_name(format!(
            ".__maai_case_tmp_{}_{}",
            std::process::id(),
            old_path
                .file_name()
                .and_then(|v| v.to_str())
                .unwrap_or("item")
        ));
        fs::rename(old_path, &tmp).map_err(|e| format!("大小写重命名失败：{e}"))?;
        if let Err(err) = fs::rename(&tmp, new_path) {
            let _ = fs::rename(&tmp, old_path);
            return Err(format!("大小写重命名失败：{err}"));
        }
        return Ok(());
    }
    if new_path.exists() {
        return Err("目标路径已存在同名文件或目录，已跳过以防覆盖".into());
    }
    if is_dir && new_path.starts_with(old_path) {
        return Err("不能将目录移动到其自身内部".into());
    }
    if let Some(parent) = new_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败：{e}"))?;
    }
    match fs::rename(old_path, new_path) {
        Ok(()) => Ok(()),
        Err(rename_err) => {
            // Cross-device move fallback (Windows ERROR_NOT_SAME_DEVICE = 17, Unix EXDEV = 18)
            let is_cross_device = matches!(rename_err.raw_os_error(), Some(17) | Some(18));
            if !is_cross_device {
                return Err(format!("移动/重命名失败：{rename_err}"));
            }
            if is_dir {
                if let Err(copy_err) = copy_dir_recursive(old_path, new_path) {
                    let _ = fs::remove_dir_all(new_path);
                    return Err(copy_err);
                }
                fs::remove_dir_all(old_path)
                    .map_err(|e| format!("已复制到目标位置，但清理旧目录失败：{e}"))?;
            } else {
                let src_len = fs::metadata(old_path).map(|m| m.len()).unwrap_or(0);
                let copied = fs::copy(old_path, new_path)
                    .map_err(|e| format!("跨盘复制文件失败：{e}"))?;
                if copied != src_len {
                    let _ = fs::remove_file(new_path);
                    return Err("跨盘复制校验失败，已回滚".into());
                }
                fs::remove_file(old_path)
                    .map_err(|e| format!("已复制到目标位置，但删除旧文件失败：{e}"))?;
            }
            Ok(())
        }
    }
}

fn try_prune_empty_parents(start: Option<&Path>, stop_at: Option<&Path>) {
    let mut cur = start.map(Path::to_path_buf);
    for _ in 0..3 {
        let Some(dir) = cur else { break };
        if let Some(stop) = stop_at {
            if same_path_ci(&dir, stop) {
                break;
            }
        }
        let is_empty = fs::read_dir(&dir)
            .ok()
            .and_then(|mut it| it.next().map(|_| false).or(Some(true)))
            .unwrap_or(false);
        if !is_empty {
            break;
        }
        if fs::remove_dir(&dir).is_err() {
            break;
        }
        cur = dir.parent().map(Path::to_path_buf);
    }
}

#[tauri::command]
pub async fn execute_library_organize(
    ops: Vec<OrganizeOp>,
    prune_empty_dirs: Option<bool>,
    keep_root: Option<String>,
) -> Result<Vec<OrganizeResultItem>, String> {
    let should_prune = prune_empty_dirs.unwrap_or(false);
    let stop_root = keep_root.filter(|s| !s.trim().is_empty()).map(PathBuf::from);
    tokio::task::spawn_blocking(move || {
        let mut results = Vec::with_capacity(ops.len());
        for op in ops {
            let old_p = PathBuf::from(&op.old_path);
            let new_p = PathBuf::from(&op.new_path);
            let old_parent = old_p.parent().map(Path::to_path_buf);
            match move_entry(&old_p, &new_p, op.is_dir) {
                Ok(()) => {
                    if should_prune {
                        try_prune_empty_parents(old_parent.as_deref(), stop_root.as_deref());
                    }
                    results.push(OrganizeResultItem {
                        comic_id: op.comic_id,
                        old_path: op.old_path,
                        new_path: op.new_path,
                        ok: true,
                        error: None,
                    });
                }
                Err(err) => {
                    results.push(OrganizeResultItem {
                        comic_id: op.comic_id,
                        old_path: op.old_path,
                        new_path: op.new_path,
                        ok: false,
                        error: Some(err),
                    });
                }
            }
        }
        results
    })
    .await
    .map_err(|_| "整理任务异常中止".to_string())
}

#[tauri::command]
pub async fn undo_library_organize(ops: Vec<OrganizeOp>) -> Result<Vec<OrganizeResultItem>, String> {
    tokio::task::spawn_blocking(move || {
        let mut results = Vec::with_capacity(ops.len());
        for op in ops.into_iter().rev() {
            let cur_p = PathBuf::from(&op.new_path);
            let orig_p = PathBuf::from(&op.old_path);
            let cur_parent = cur_p.parent().map(Path::to_path_buf);
            match move_entry(&cur_p, &orig_p, op.is_dir) {
                Ok(()) => {
                    try_prune_empty_parents(cur_parent.as_deref(), None);
                    results.push(OrganizeResultItem {
                        comic_id: op.comic_id,
                        old_path: op.new_path,
                        new_path: op.old_path,
                        ok: true,
                        error: None,
                    });
                }
                Err(err) => {
                    results.push(OrganizeResultItem {
                        comic_id: op.comic_id,
                        old_path: op.new_path,
                        new_path: op.old_path,
                        ok: false,
                        error: Some(err),
                    });
                }
            }
        }
        results
    })
    .await
    .map_err(|_| "撤销整理任务异常中止".to_string())
}
