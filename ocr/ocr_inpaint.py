"""Optional local-ROI LaMa ONNX inpainting for textured bubbles and borderless manga text."""
import cv2
import numpy as np
import ocr_providers

_LAMA_CACHE = ocr_providers.PackSessionCache("lama")
unload_lama_session = _LAMA_CACHE.unload
get_lama_session = _LAMA_CACHE.get


def _resolve_lama_inputs(session, img_in, msk_in):
    inputs = session.get_inputs()
    feed = {}
    for inp in inputs:
        name = inp.name
        shape = getattr(inp, "shape", None) or []
        lower = name.lower()
        if "mask" in lower or (len(shape) == 4 and shape[1] == 1):
            feed[name] = msk_in
        elif "image" in lower or "img" in lower or (len(shape) == 4 and shape[1] == 3):
            feed[name] = img_in
    if len(feed) != len(inputs) and len(inputs) >= 2:
        feed = {inputs[0].name: img_in, inputs[1].name: msk_in}
    return feed


def inpaint_roi_lama(rgb, mask, patch_bounds=None, session=None, roi_origin=None):
    """Run 512x512 LaMa ONNX on a square context ROI around mask; return RGB crop matching patch_bounds.

    When `roi_origin=(ox, oy)` is supplied, `mask` is in local ROI coordinates anchored at `(ox, oy)`
    so callers never have to allocate or scan a full-page mask per bubble.
    """
    session = session or get_lama_session()
    if session is None:
        return None

    page_h, page_w = rgb.shape[:2]
    ox, oy = roi_origin if roi_origin is not None else (0, 0)
    bin_mask = (mask > 0).astype(np.uint8)
    ys, xs = np.where(bin_mask > 0)
    if not len(xs):
        return None

    mx1, my1, mx2, my2 = ox + int(xs.min()), oy + int(ys.min()), ox + int(xs.max()) + 1, oy + int(ys.max()) + 1
    if patch_bounds is not None:
        bx1, by1, bx2, by2 = patch_bounds
        ux1, uy1, ux2, uy2 = min(mx1, bx1), min(my1, by1), max(mx2, bx2), max(my2, by2)
    else:
        ux1, uy1, ux2, uy2 = mx1, my1, mx2, my2

    bw, bh = max(1, ux2 - ux1), max(1, uy2 - uy1)
    pad = max(48, int(max(bw, bh) * 0.50))
    side = min(max(page_w, page_h), max(bw + 2 * pad, bh + 2 * pad, 256))
    cx, cy = (ux1 + ux2) // 2, (uy1 + uy2) // 2

    wx1 = max(0, min(cx - side // 2, page_w - side))
    wy1 = max(0, min(cy - side // 2, page_h - side))
    wx2 = min(page_w, max(ux2, wx1 + side))
    wy2 = min(page_h, max(uy2, wy1 + side))
    wx1 = min(wx1, ux1)
    wy1 = min(wy1, uy1)

    crop_rgb = np.ascontiguousarray(rgb[wy1:wy2, wx1:wx2])
    ch, cw = crop_rgb.shape[:2]
    if roi_origin is None:
        crop_mask = np.ascontiguousarray(bin_mask[wy1:wy2, wx1:wx2])
    else:
        crop_mask = np.zeros((ch, cw), dtype=np.uint8)
        mh, mw = bin_mask.shape[:2]
        ix1, iy1 = max(wx1, ox), max(wy1, oy)
        ix2, iy2 = min(wx2, ox + mw), min(wy2, oy + mh)
        if ix2 > ix1 and iy2 > iy1:
            crop_mask[iy1 - wy1:iy2 - wy1, ix1 - wx1:ix2 - wx1] = bin_mask[iy1 - oy:iy2 - oy, ix1 - ox:ix2 - ox]
    sq = max(ch, cw)
    if ch != sq or cw != sq:
        sq_rgb = cv2.copyMakeBorder(crop_rgb, 0, sq - ch, 0, sq - cw, cv2.BORDER_REFLECT_101)
        sq_mask = cv2.copyMakeBorder(crop_mask, 0, sq - ch, 0, sq - cw, cv2.BORDER_CONSTANT, value=0)
    else:
        sq_rgb = crop_rgb
        sq_mask = crop_mask

    interp_img = cv2.INTER_AREA if sq > 512 else cv2.INTER_LINEAR
    resized_rgb = cv2.resize(sq_rgb, (512, 512), interpolation=interp_img)
    if sq > 512:
        resized_mask = (cv2.resize(sq_mask.astype(np.float32), (512, 512), interpolation=cv2.INTER_AREA) > 0.05).astype(np.float32)
    else:
        resized_mask = cv2.resize(sq_mask, (512, 512), interpolation=cv2.INTER_NEAREST).astype(np.float32)

    img_in = np.ascontiguousarray(resized_rgb.transpose(2, 0, 1)[None], dtype=np.float32) / 255.0
    msk_in = np.ascontiguousarray(resized_mask[None, None], dtype=np.float32)

    out = session.run(None, _resolve_lama_inputs(session, img_in, msk_in))[0]
    out_arr = np.asarray(out, dtype=np.float32)
    if out_arr.ndim == 4:
        out_arr = out_arr[0]
    if out_arr.shape[0] == 3 and out_arr.ndim == 3:
        out_hwc = out_arr.transpose(1, 2, 0)
    else:
        out_hwc = out_arr
    if float(np.max(out_hwc)) <= 1.5:
        out_hwc = out_hwc * 255.0
    out_u8 = np.clip(np.round(out_hwc), 0, 255).astype(np.uint8)

    restored_sq = cv2.resize(out_u8, (sq, sq), interpolation=cv2.INTER_LINEAR if sq > 512 else cv2.INTER_AREA)
    restored_crop = restored_sq[:ch, :cw].astype(np.float32)

    hard = crop_mask.astype(np.float32)
    soft = cv2.GaussianBlur(hard, (5, 5), 0)
    alpha = np.maximum(hard, soft)[..., None]
    composited = np.clip(np.round(restored_crop * alpha + crop_rgb.astype(np.float32) * (1.0 - alpha)), 0, 255).astype(np.uint8)

    if patch_bounds is not None:
        rx1, ry1, rx2, ry2 = patch_bounds
        return np.ascontiguousarray(composited[ry1 - wy1:ry2 - wy1, rx1 - wx1:rx2 - wx1])
    return composited


def clean_white_balloon_residue(image, mask, polygons):
    """Remove isolated LaMa artifacts inside masked text polygons on uniformly white paper."""
    if image is None or mask is None or not polygons:
        return image
    height, width = image.shape[:2]
    if height < 7 or width < 7 or mask.shape[:2] != (height, width):
        return image

    mask_bin = mask > 0
    ring_kernel = np.ones((7, 7), dtype=np.uint8)
    for points in polygons:
        pts = np.round(np.asarray(points, dtype=np.float32)).astype(np.int32)
        if pts.ndim != 2 or pts.shape[0] < 3:
            continue
        x, y, w, h = cv2.boundingRect(pts)
        if w < 1 or h < 1 or x < 3 or y < 3 or x + w + 3 > width or y + h + 3 > height:
            continue
        rect = np.s_[y - 3:y + h + 3, x - 3:x + w + 3]
        tile = image[rect]
        inside = np.zeros(tile.shape[:2], dtype=np.uint8)
        cv2.fillPoly(inside, [pts - np.array([x - 3, y - 3], dtype=np.int32)], 1)
        if not np.any(inside):
            continue
        ring = cv2.dilate(inside, ring_kernel) > inside
        if not np.any(ring):
            continue
        color = np.median(tile[ring], axis=0)
        if float(np.min(color)) < 245.0:
            continue
        low = np.clip(color - 8.0, 0.0, 255.0)
        high = np.clip(color + 8.0, 0.0, 255.0)
        flat = cv2.inRange(tile, low, high) != 0
        if float(flat[ring].mean()) < 0.98 or float(flat[inside != 0].mean()) < 0.85:
            continue

        # Preserve connected artwork and every pixel outside the replacement mask.
        if not np.any((inside != 0) & ~flat):
            continue
        _, labels, stats, _ = cv2.connectedComponentsWithStats((~flat).astype(np.uint8))
        limit = min(w, h)
        small = (stats[:, cv2.CC_STAT_WIDTH] <= limit) & (stats[:, cv2.CC_STAT_HEIGHT] <= limit)
        small[0] = False
        small[labels[(inside == 0) | (~mask_bin[rect])]] = False
        if np.any(small):
            tile[small[labels]] = np.clip(np.round(color), 0, 255).astype(np.uint8)
    return image
