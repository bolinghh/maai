"""Registry, status reporting, and verified downloader for optional ONNX enhancement packs."""
import gc
import hashlib
import json
import os
import threading
from pathlib import Path
import requests


def get_optional_dir():
    override = os.environ.get("MANGAREADER_OCR_OPTIONAL_MODELS")
    if override:
        return Path(override)
    base = os.environ.get("MANGAREADER_OCR_MODELS", str(Path(__file__).resolve().parent / "models"))
    return Path(base) / "optional"


OPTIONAL_PACKS = {
    "ctd": {
        "id": "ctd",
        "name": "漫画文字检测器 (CTD)",
        "description": "提升竖排、手写体、拟声词及无边框文字的检测召回率，并提供像素级文字掩码。",
        "filename": "comictextdetector.pt.onnx",
        "bytes": 94_669_756,
        "sha256": "1a86ace74961413cbd650002e7bb4dcec4980ffa21b2f19b86933372071d718f",
        "urls": [
            "https://huggingface.co/dreMaz/mit_models/resolve/main/comictextdetector.pt.onnx",
            "https://github.com/zyddnys/manga-image-translator/releases/download/beta-0.3/comictextdetector.pt.onnx",
            "https://hf-mirror.com/dreMaz/mit_models/resolve/main/comictextdetector.pt.onnx",
        ],
    },
    "lama": {
        "id": "lama",
        "name": "复杂背景修复模型 (LaMa)",
        "description": "仅对复杂网点或画面背景文字区域进行局部 AI 去字修复（512×512 CPU 推理）。",
        "filename": "lama_fp32.onnx",
        "bytes": 208_044_816,
        "sha256": "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6",
        "urls": [
            "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
            "https://hf-mirror.com/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
        ],
    },
    "manga_ocr": {
        "id": "manga_ocr",
        "name": "日漫专用识别模型 (MangaOCR)",
        "description": "专为日本漫画竖排、手写体及花体字优化的本地 ViT+Transformer 识别模型（约 111 MB）。",
        "bytes": 86_967_767 + 29_627_936 + 24_072,
        "files": [
            {
                "key": "encoder",
                "filename": "encoder_model_quantized.onnx",
                "bytes": 86_967_767,
                "sha256": "ddd1af56963093795705fa38da6ce7e6567d1658e7c7359db7e13fcd37dbf279",
                "urls": [
                    "https://huggingface.co/onnx-community/manga-ocr-base-ONNX/resolve/main/onnx/encoder_model_quantized.onnx",
                    "https://hf-mirror.com/onnx-community/manga-ocr-base-ONNX/resolve/main/onnx/encoder_model_quantized.onnx",
                ],
            },
            {
                "key": "decoder",
                "filename": "decoder_model_quantized.onnx",
                "bytes": 29_627_936,
                "sha256": "2e7177d2b0a59f1c612b694ed70c13971bee765cc2b2bc7bc9376e4753652f27",
                "urls": [
                    "https://huggingface.co/onnx-community/manga-ocr-base-ONNX/resolve/main/onnx/decoder_model_quantized.onnx",
                    "https://hf-mirror.com/onnx-community/manga-ocr-base-ONNX/resolve/main/onnx/decoder_model_quantized.onnx",
                ],
            },
            {
                "key": "vocab",
                "filename": "vocab.txt",
                "bytes": 24_072,
                "sha256": None,
                "urls": [
                    "https://huggingface.co/kha-white/manga-ocr-base/resolve/main/vocab.txt",
                    "https://hf-mirror.com/kha-white/manga-ocr-base/resolve/main/vocab.txt",
                ],
            },
        ],
    },
}

PACK_LOCK = threading.Lock()
PACK_STATUS = {}
_UNLOAD_CALLBACKS = {}


def register_unload_callback(pack_id, fn):
    with PACK_LOCK:
        _UNLOAD_CALLBACKS[pack_id] = fn


def unload_all_optional_packs():
    with PACK_LOCK:
        callbacks = list(_UNLOAD_CALLBACKS.values())
    unloaded = False
    for fn in callbacks:
        try:
            fn()
            unloaded = True
        except Exception:
            pass
    if unloaded:
        gc.collect()


def _pack_file_specs(pack_id):
    if pack_id not in OPTIONAL_PACKS:
        raise ValueError(f"Unsupported optional pack: {pack_id}")
    spec = OPTIONAL_PACKS[pack_id]
    if "files" in spec:
        return [
            (entry["key"], get_optional_dir() / pack_id / entry["filename"], entry)
            for entry in spec["files"]
        ]
    return [("main", get_optional_dir() / spec["filename"], spec)]


def pack_path(pack_id):
    if pack_id not in OPTIONAL_PACKS:
        raise ValueError(f"Unsupported optional pack: {pack_id}")
    spec = OPTIONAL_PACKS[pack_id]
    if "files" in spec:
        return get_optional_dir() / pack_id
    return get_optional_dir() / spec["filename"]


def pack_file_paths(pack_id):
    return {key: path for key, path, _ in _pack_file_specs(pack_id)}


def is_pack_installed(pack_id):
    try:
        return all(path.is_file() and path.stat().st_size == entry["bytes"] for _, path, entry in _pack_file_specs(pack_id))
    except OSError:
        return False


def _stamp_path(path):
    return path.with_name(f".{path.name}.verified")


def _write_verified_stamp(path, expected_sha):
    try:
        st = path.stat()
        payload = json.dumps({"size": st.st_size, "mtime_ns": st.st_mtime_ns, "sha256": expected_sha})
        stamp = _stamp_path(path)
        stamp.write_text(payload, encoding="utf-8")
    except OSError:
        pass


def _check_verified_stamp(path, expected_bytes, expected_sha):
    try:
        st = path.stat()
        if st.st_size != expected_bytes:
            return False
        stamp = _stamp_path(path)
        if not stamp.is_file():
            return False
        meta = json.loads(stamp.read_text(encoding="utf-8"))
        return (
            isinstance(meta, dict)
            and meta.get("size") == st.st_size
            and meta.get("mtime_ns") == st.st_mtime_ns
            and meta.get("sha256") == expected_sha
        )
    except (OSError, ValueError, TypeError):
        return False


def _verify_file_sha256(path, expected_bytes, expected_sha):
    if not path.is_file() or path.stat().st_size != expected_bytes:
        return False
    if expected_sha is None:
        return expected_bytes > 0
    if _check_verified_stamp(path, expected_bytes, expected_sha):
        return True
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        while True:
            chunk = stream.read(1024 * 1024)
            if not chunk:
                break
            hasher.update(chunk)
    matched = hasher.hexdigest() == expected_sha
    if matched:
        _write_verified_stamp(path, expected_sha)
    return matched


def verify_pack_sha256(pack_id):
    try:
        return all(_verify_file_sha256(path, entry["bytes"], entry.get("sha256")) for _, path, entry in _pack_file_specs(pack_id))
    except OSError:
        return False


def optional_packs_status():
    result = {}
    with PACK_LOCK:
        snapshot = {k: dict(v) for k, v in PACK_STATUS.items()}
    for pack_id, spec in OPTIONAL_PACKS.items():
        installed = is_pack_installed(pack_id)
        entry = snapshot.get(pack_id, {})
        state = entry.get("state")
        if installed:
            state = "ready"
            stage = entry.get("stage") if entry.get("state") == "ready" else "已安装"
            downloaded = spec["bytes"]
        elif state in ("downloading", "error"):
            stage = entry.get("stage", "下载中…" if state == "downloading" else "下载失败")
            downloaded = int(entry.get("downloadedBytes", 0))
        else:
            state = "not_installed"
            stage = "未安装"
            downloaded = 0
        result[pack_id] = {
            "id": spec["id"],
            "name": spec["name"],
            "description": spec["description"],
            "bytes": spec["bytes"],
            "installed": installed,
            "state": state,
            "stage": stage,
            "downloadedBytes": downloaded,
            "totalBytes": spec["bytes"],
        }
    return result


def download_pack(pack_id):
    if pack_id not in OPTIONAL_PACKS:
        raise ValueError(f"Unsupported optional pack: {pack_id}")
    spec = OPTIONAL_PACKS[pack_id]
    if is_pack_installed(pack_id):
        with PACK_LOCK:
            PACK_STATUS[pack_id] = {
                "state": "ready",
                "stage": "已安装",
                "downloadedBytes": spec["bytes"],
            }
        return {"state": "ready", "installed": True}

    with PACK_LOCK:
        current = PACK_STATUS.get(pack_id, {})
        if current.get("state") == "downloading":
            return {"state": "downloading", "installed": False}
        PACK_STATUS[pack_id] = {
            "state": "downloading",
            "stage": "正在连接下载源…",
            "downloadedBytes": 0,
        }

    def worker():
        specs = _pack_file_specs(pack_id)
        total = spec["bytes"]
        total_mb = total / (1024 * 1024)
        completed_base = 0
        last_error = "下载失败，请检查网络连接后重试"

        for _, dest, entry in specs:
            dest.parent.mkdir(parents=True, exist_ok=True)
            entry_bytes = entry["bytes"]
            if _verify_file_sha256(dest, entry_bytes, entry.get("sha256")):
                completed_base += entry_bytes
                continue
            downloaded_ok = False
            for url in entry["urls"]:
                tmp = dest.with_name(f"{entry['filename']}.tmp.{os.getpid()}.{threading.get_ident()}")
                try:
                    with requests.get(
                        url,
                        stream=True,
                        timeout=(15, 60),
                        allow_redirects=True,
                        headers={"User-Agent": "MangaReader-OCR/2"},
                    ) as response:
                        response.raise_for_status()
                        hasher = hashlib.sha256()
                        written = 0
                        with tmp.open("wb") as handle:
                            for chunk in response.iter_content(chunk_size=256 * 1024):
                                if not chunk:
                                    continue
                                written += len(chunk)
                                if written > entry_bytes:
                                    raise ValueError("Downloaded file exceeds expected size")
                                handle.write(chunk)
                                hasher.update(chunk)
                                total_written = completed_base + written
                                pct = min(99, int(total_written * 100 / max(1, total)))
                                done_mb = total_written / (1024 * 1024)
                                with PACK_LOCK:
                                    PACK_STATUS[pack_id] = {
                                        "state": "downloading",
                                        "stage": f"下载中 {pct}% ({done_mb:.1f} / {total_mb:.1f} MB)",
                                        "downloadedBytes": total_written,
                                    }
                    expected_sha = entry.get("sha256")
                    if written != entry_bytes or (expected_sha is not None and hasher.hexdigest() != expected_sha):
                        raise ValueError("Model checksum or size mismatch")
                    os.replace(tmp, dest)
                    _write_verified_stamp(dest, expected_sha)
                    completed_base += entry_bytes
                    downloaded_ok = True
                    break
                except Exception:
                    last_error = "下载或校验失败，请检查网络或代理后重试"
                    try:
                        if tmp.exists():
                            tmp.unlink()
                    except OSError:
                        pass
            if not downloaded_ok:
                with PACK_LOCK:
                    PACK_STATUS[pack_id] = {
                        "state": "error",
                        "stage": last_error,
                        "downloadedBytes": 0,
                    }
                return

        with PACK_LOCK:
            PACK_STATUS[pack_id] = {
                "state": "ready",
                "stage": "已安装",
                "downloadedBytes": total,
            }

    threading.Thread(target=worker, daemon=True).start()
    return {"state": "downloading", "installed": False}


def delete_pack(pack_id):
    if pack_id not in OPTIONAL_PACKS:
        raise ValueError(f"Unsupported optional pack: {pack_id}")
    with PACK_LOCK:
        if PACK_STATUS.get(pack_id, {}).get("state") == "downloading":
            raise ValueError("Pack is currently downloading")
        unload_fn = _UNLOAD_CALLBACKS.get(pack_id)

    if unload_fn is not None:
        unload_fn()
    gc.collect()

    for _, target, entry in _pack_file_specs(pack_id):
        try:
            if target.exists():
                target.unlink()
            stamp = _stamp_path(target)
            if stamp.exists():
                stamp.unlink()
        except OSError as exc:
            raise ValueError(f"Failed to remove model file: {exc}") from exc
        parent = target.parent
        if parent.is_dir():
            prefix = entry["filename"] + ".tmp."
            for entry_file in parent.iterdir():
                if entry_file.is_file() and entry_file.name.startswith(prefix):
                    try:
                        entry_file.unlink()
                    except OSError:
                        pass
    pack_dir = pack_path(pack_id)
    if pack_dir.is_dir():
        try:
            if not any(pack_dir.iterdir()):
                pack_dir.rmdir()
        except OSError:
            pass

    with PACK_LOCK:
        PACK_STATUS.pop(pack_id, None)
    return {"state": "not_installed", "installed": False}


def manage_optional_pack(pack_id, action="download"):
    if action == "download":
        return download_pack(pack_id)
    if action == "delete":
        return delete_pack(pack_id)
    raise ValueError(f"Unsupported pack action: {action}")
