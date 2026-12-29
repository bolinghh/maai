"""Preprocess manga images for RapidOCR: long-strip slicing, small-crop padding, inversion, and gamma."""
import math
from types import SimpleNamespace
import cv2
import numpy as np
import ocr_ctd
import ocr_manga_ocr


def _has_detections(result):
    boxes = getattr(result, "boxes", None)
    txts = getattr(result, "txts", None)
    return boxes is not None and len(boxes) > 0 and bool(txts)


def _aabb(points):
    pts = np.asarray(points, dtype=np.float32)
    return float(np.min(pts[:, 0])), float(np.min(pts[:, 1])), float(np.max(pts[:, 0])), float(np.max(pts[:, 1]))


def _bbox_conflict(a, b):
    ax1, ay1, ax2, ay2 = _aabb(a)
    bx1, by1, bx2, by2 = _aabb(b)
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    if ix2 <= ix1 or iy2 <= iy1:
        return False
    inter = (ix2 - ix1) * (iy2 - iy1)
    area_a = max(1e-6, (ax2 - ax1) * (ay2 - ay1))
    area_b = max(1e-6, (bx2 - bx1) * (by2 - by1))
    iou = inter / max(1e-6, area_a + area_b - inter)
    return iou >= 0.50 or (inter / min(area_a, area_b)) >= 0.75


def dedupe_detections(detections):
    """Deduplicate detections across overlapping tiles, preferring non-truncated higher-confidence boxes."""
    if not detections:
        return []

    def priority(item):
        pts, text, score, edge_margin = item
        x1, y1, x2, y2 = _aabb(pts)
        area = max(1.0, (x2 - x1) * (y2 - y1))
        return (edge_margin >= 8.0, min(float(edge_margin), 24.0), float(score) * area, len(text))

    kept = []
    for cand in sorted(detections, key=priority, reverse=True):
        if any(_bbox_conflict(cand[0], existing[0]) for existing in kept):
            continue
        kept.append(cand)
    return kept


def _to_result(detections):
    if not detections:
        return SimpleNamespace(boxes=None, txts=[], scores=[])
    boxes = np.asarray([np.asarray(item[0], dtype=np.float32) for item in detections], dtype=np.float32)
    txts = [item[1] for item in detections]
    scores = [float(item[2]) for item in detections]
    return SimpleNamespace(boxes=boxes, txts=txts, scores=scores)


def _compute_tiles(length, tile_size, overlap):
    if length <= 0:
        return []
    if length <= tile_size:
        return [(0, length)]
    step = max(1, tile_size - overlap)
    tiles = []
    pos = 0
    while pos < length:
        end = min(length, pos + tile_size)
        start = max(0, end - tile_size)
        tiles.append((start, end))
        if end >= length:
            break
        pos += step
    return tiles


def _call_engine(engine, rgb, manga_ocr_runtime=None):
    arr = np.ascontiguousarray(rgb)
    if hasattr(engine, "load_img"):
        arr = np.ascontiguousarray(cv2.cvtColor(arr, cv2.COLOR_RGB2BGR))
    det_only = False
    if manga_ocr_runtime is not None:
        # Skip RapidOCR PP-OCR recognition pass when MangaOCR will recognize every crop.
        try:
            res = engine(arr, use_det=True, use_cls=False, use_rec=False)
            det_only = True
        except TypeError:
            res = engine(arr)
    else:
        res = engine(arr)
    if manga_ocr_runtime is None:
        return res
    boxes = getattr(res, "boxes", None)
    if boxes is None or len(boxes) == 0:
        return res
    orig_txts = getattr(res, "txts", None) or [""] * len(boxes)
    orig_scores = getattr(res, "scores", None) or [0.95] * len(boxes)
    try:
        items = []
        crops = []
        for pts, orig_txt, orig_score in zip(boxes, orig_txts, orig_scores):
            box_arr = np.asarray(pts, dtype=np.float32)
            crop = ocr_manga_ocr.crop_axis_aligned(rgb, box_arr)
            if crop is None:
                continue
            items.append((box_arr, str(orig_txt or "").strip(), float(orig_score or 0.95)))
            crops.append(crop)
        if not crops:
            return engine(arr) if det_only else res
        if hasattr(manga_ocr_runtime, "recognize_crops"):
            texts = manga_ocr_runtime.recognize_crops(crops)
        else:
            texts = [manga_ocr_runtime.recognize_crop(c) for c in crops]
        kept_boxes, kept_txts, kept_scores = [], [], []
        for (box_arr, orig_txt, orig_score), txt in zip(items, texts):
            if txt:
                kept_boxes.append(box_arr)
                kept_txts.append(txt)
                kept_scores.append(max(0.95, orig_score))
            elif orig_txt:
                kept_boxes.append(box_arr)
                kept_txts.append(orig_txt)
                kept_scores.append(orig_score)
        if kept_boxes:
            return SimpleNamespace(boxes=np.asarray(kept_boxes, dtype=np.float32), txts=kept_txts, scores=kept_scores)
    except Exception:
        pass
    return engine(arr) if det_only else res


def _strip_ranges(h, w):
    vertical = h >= w
    if vertical:
        tile_h = min(h, max(int(w * 2.0), 1280), 1600)
        overlap = min(240, max(80, int(tile_h * 0.18)))
        while len(_compute_tiles(h, tile_h, overlap)) > 20 and tile_h < h:
            tile_h = min(h, int(tile_h * 1.25))
            overlap = min(240, max(80, int(tile_h * 0.18)))
        return True, _compute_tiles(h, tile_h, overlap)
    tile_w = min(w, max(int(h * 2.0), 1280), 1600)
    overlap = min(240, max(80, int(tile_w * 0.18)))
    while len(_compute_tiles(w, tile_w, overlap)) > 20 and tile_w < w:
        tile_w = min(w, int(tile_w * 1.25))
        overlap = min(240, max(80, int(tile_w * 0.18)))
    return False, _compute_tiles(w, tile_w, overlap)


def _collect_tile_detections(res, start, end, vertical, h, w, detections):
    if not _has_detections(res):
        return
    for pts, txt, score in zip(res.boxes, res.txts, res.scores):
        if not str(txt).strip():
            continue
        arr = np.asarray(pts, dtype=np.float32).copy()
        if arr.ndim != 2 or arr.shape[0] < 3 or arr.shape[1] != 2:
            continue
        if vertical:
            arr[:, 1] += start
            margins = []
            if start > 0:
                margins.append(float(np.min(arr[:, 1]) - start))
            if end < h:
                margins.append(float(end - np.max(arr[:, 1])))
        else:
            arr[:, 0] += start
            margins = []
            if start > 0:
                margins.append(float(np.min(arr[:, 0]) - start))
            if end < w:
                margins.append(float(end - np.max(arr[:, 0])))
        arr[:, 0] = np.clip(arr[:, 0], 0.0, float(w))
        arr[:, 1] = np.clip(arr[:, 1], 0.0, float(h))
        bw = float(np.max(arr[:, 0]) - np.min(arr[:, 0]))
        bh = float(np.max(arr[:, 1]) - np.min(arr[:, 1]))
        if bw < 1.0 or bh < 1.0:
            continue
        edge_margin = min(margins) if margins else 1e9
        detections.append((arr, str(txt), float(score), edge_margin))


def _slice_and_recognize_impl(engine, rgb, ctd_session=None, manga_ocr_runtime=None):
    h, w = rgb.shape[:2]
    if h < 1 or w < 1:
        res = _to_result([])
        if ctd_session is not None:
            res.raw_mask = np.zeros((max(0, h), max(0, w)), dtype=np.uint8)
            res.detector = "ctd"
        return res
    vertical, ranges = _strip_ranges(h, w)
    full_mask = np.zeros((h, w), dtype=np.uint8) if ctd_session is not None else None
    detections = []

    for start, end in ranges:
        tile = np.ascontiguousarray(rgb[start:end, :] if vertical else rgb[:, start:end])
        if ctd_session is not None:
            res, tile_mask = ocr_ctd.recognize_with_ctd(engine, tile, session=ctd_session, manga_ocr_runtime=manga_ocr_runtime)
            if tile_mask is not None:
                if vertical:
                    full_mask[start:end, :] = np.maximum(full_mask[start:end, :], tile_mask)
                else:
                    full_mask[:, start:end] = np.maximum(full_mask[:, start:end], tile_mask)
        else:
            res = _call_engine(engine, tile, manga_ocr_runtime=manga_ocr_runtime)
        _collect_tile_detections(res, start, end, vertical, h, w, detections)

    result = _to_result(dedupe_detections(detections))
    if ctd_session is not None:
        result.raw_mask = full_mask
        result.detector = "ctd"
    return result


def slice_and_recognize(engine, rgb, manga_ocr_runtime=None):
    """Slice extreme-aspect-ratio webtoon/horizontal strips into overlapping tiles and merge detections."""
    return _slice_and_recognize_impl(engine, rgb, ctd_session=None, manga_ocr_runtime=manga_ocr_runtime)


def _slice_and_recognize_ctd(engine, rgb, session, manga_ocr_runtime=None):
    return _slice_and_recognize_impl(engine, rgb, ctd_session=session, manga_ocr_runtime=manga_ocr_runtime)


def pad_small_image(rgb, min_side=400):
    """Pad small cropped selections with their median outer border color to avoid detector distortion."""
    h, w = rgb.shape[:2]
    target_w = max(w, min_side)
    target_h = max(h, min_side)
    pad_left = (target_w - w) // 2
    pad_right = target_w - w - pad_left
    pad_top = (target_h - h) // 2
    pad_bottom = target_h - h - pad_top
    samples = [rgb[:2, :].reshape(-1, 3), rgb[-2:, :].reshape(-1, 3), rgb[:, :2].reshape(-1, 3), rgb[:, -2:].reshape(-1, 3)]
    border_pixels = np.concatenate(samples, axis=0)
    border_color = tuple(int(v) for v in np.median(border_pixels, axis=0))
    padded = cv2.copyMakeBorder(rgb, pad_top, pad_bottom, pad_left, pad_right, cv2.BORDER_CONSTANT, value=border_color)
    return np.ascontiguousarray(padded), pad_left, pad_top


def unpad_result(result, pad_x, pad_y, width, height):
    """Map padded-crop detections back to original crop coordinates and discard border artifacts."""
    if not _has_detections(result):
        return SimpleNamespace(boxes=None, txts=[], scores=[])
    boxes, txts, scores = [], [], []
    for pts, txt, score in zip(result.boxes, result.txts, result.scores):
        arr = np.asarray(pts, dtype=np.float32).copy()
        arr[:, 0] = np.clip(arr[:, 0] - pad_x, 0.0, float(width))
        arr[:, 1] = np.clip(arr[:, 1] - pad_y, 0.0, float(height))
        bw = float(np.max(arr[:, 0]) - np.min(arr[:, 0]))
        bh = float(np.max(arr[:, 1]) - np.min(arr[:, 1]))
        area = float(cv2.contourArea(arr))
        if bw < 1.0 or bh < 1.0 or area <= 1.0:
            continue
        boxes.append(arr)
        txts.append(txt)
        scores.append(float(score))
    if not boxes:
        return SimpleNamespace(boxes=None, txts=[], scores=[])
    return SimpleNamespace(boxes=np.asarray(boxes, dtype=np.float32), txts=txts, scores=scores)


def gamma_correct(rgb):
    """Apply contrast-boosting gamma LUT to washed-out pale scans; returns None when not needed."""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    mean = float(np.mean(gray))
    std = float(np.std(gray))
    if not (110.0 <= mean <= 245.0 and std < 28.0):
        return None
    gamma = float(np.clip(math.log(0.5) / math.log(max(mean, 2.0) / 255.0), 0.4, 2.5))
    lut = np.clip(np.round(np.power(np.arange(256, dtype=np.float32) / 255.0, gamma) * 255.0), 0, 255).astype(np.uint8)
    return np.ascontiguousarray(cv2.LUT(rgb, lut))


def _recognize_array(engine, rgb, manga_ocr_runtime=None):
    h, w = rgb.shape[:2]
    aspect = max(w, h) / max(1, min(w, h))
    if aspect >= 2.8 and max(w, h) > 1600:
        return slice_and_recognize(engine, rgb, manga_ocr_runtime=manga_ocr_runtime)
    if min(w, h) < 400:
        padded, pad_x, pad_y = pad_small_image(rgb, 400)
        return unpad_result(_call_engine(engine, padded, manga_ocr_runtime=manga_ocr_runtime), pad_x, pad_y, w, h)
    return _call_engine(engine, rgb, manga_ocr_runtime=manga_ocr_runtime)


def _recognize_ctd_array(engine, rgb, session, manga_ocr_runtime=None):
    h, w = rgb.shape[:2]
    aspect = max(w, h) / max(1, min(w, h))
    if aspect >= 2.8 and max(w, h) > 1600:
        return _slice_and_recognize_ctd(engine, rgb, session, manga_ocr_runtime=manga_ocr_runtime)
    if min(w, h) < 400:
        padded, pad_x, pad_y = pad_small_image(rgb, 400)
        res, padded_mask = ocr_ctd.recognize_with_ctd(engine, padded, session=session, manga_ocr_runtime=manga_ocr_runtime)
        unpadded = unpad_result(res, pad_x, pad_y, w, h)
        unpadded.raw_mask = np.ascontiguousarray(padded_mask[pad_y:pad_y + h, pad_x:pad_x + w])
        unpadded.detector = "ctd"
        return unpadded
    res, raw_mask = ocr_ctd.recognize_with_ctd(engine, np.ascontiguousarray(rgb), session=session, manga_ocr_runtime=manga_ocr_runtime)
    res.raw_mask = raw_mask
    res.detector = "ctd"
    return res


def run_ocr_with_preprocessing(engine, image, detector="auto", execution_provider="auto", language="ja", recognizer="auto"):
    """Run OCR with optional CTD ONNX detection, MangaOCR recognition, strip slicing, padding, and dark-invert/gamma retries."""
    rgb = np.asarray(image)
    manga_ocr_runtime = None
    if language == "ja" and recognizer in ("auto", "manga_ocr"):
        manga_ocr_runtime = ocr_manga_ocr.get_manga_ocr_session(execution_provider=execution_provider)
    ctd_raw_mask = None
    if detector in ("auto", "ctd") and hasattr(engine, "crop_text_regions") and hasattr(engine, "recognize_txt"):
        session = ocr_ctd.get_ctd_session(execution_provider=execution_provider)
        if session is not None:
            ctd_res = _recognize_ctd_array(engine, rgb, session, manga_ocr_runtime=manga_ocr_runtime)
            ctd_raw_mask = getattr(ctd_res, "raw_mask", None)
            if _has_detections(ctd_res):
                return ctd_res

    result = _recognize_array(engine, rgb, manga_ocr_runtime=manga_ocr_runtime)
    if _has_detections(result):
        if ctd_raw_mask is not None:
            result.raw_mask = ctd_raw_mask
        return result
    gray_mean = float(np.mean(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)))
    if gray_mean < 110.0:
        inverted = 255 - rgb
        retry = _recognize_array(engine, inverted, manga_ocr_runtime=manga_ocr_runtime)
        if _has_detections(retry):
            if ctd_raw_mask is not None:
                retry.raw_mask = ctd_raw_mask
            return retry
    else:
        corrected = gamma_correct(rgb)
        if corrected is not None:
            retry = _recognize_array(engine, corrected, manga_ocr_runtime=manga_ocr_runtime)
            if _has_detections(retry):
                if ctd_raw_mask is not None:
                    retry.raw_mask = ctd_raw_mask
                return retry
    return result
