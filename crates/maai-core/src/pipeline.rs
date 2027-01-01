use std::io::Cursor;

use fast_image_resize::{
    images::Image as FirImage, FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer,
};
use image::{codecs::jpeg::JpegEncoder, DynamicImage, ExtendedColorType, ImageFormat, RgbaImage};
use rayon::prelude::*;
use zune_jpeg::{
    zune_core::{bytestream::ZCursor, colorspace::ColorSpace, options::DecoderOptions},
    JpegDecoder,
};

use crate::error::{MaaiError, Result};

/// Decoded RGBA8 frame ready for direct texture upload or encoding.
#[derive(Debug, Clone)]
pub struct DecodedFrame {
    pub width: u32,
    pub height: u32,
    pub orig_width: u32,
    pub orig_height: u32,
    /// Tightly packed RGBA8 pixel data (`width * height * 4` bytes).
    pub rgba: Vec<u8>,
}

/// Crop rectangle in pixels.
#[derive(Debug, Clone, Copy)]
pub struct CropRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct DecodeRequest {
    /// Target max width in pixels (0 = keep original resolution).
    pub target_width: u32,
    /// Maximum texture dimension guard (prevents GPU texture limit overflow on ultra-tall webtoons).
    pub max_dimension: u32,
    /// Auto-crop solid margins.
    pub auto_crop: bool,
    /// Optional horizontal split crop before resize/enhance (`Some(1)` = left half, `Some(2)` = right half).
    pub split_half: Option<u8>,
    /// High-quality Lanczos3 downscaling (disable during rapid key-repeat scrubbing for <5ms frames).
    pub high_quality: bool,
}

impl Default for DecodeRequest {
    fn default() -> Self {
        Self {
            target_width: 0,
            max_dimension: 8192,
            auto_crop: false,
            split_half: None,
            high_quality: true,
        }
    }
}

/// Ultra-fast header-only image dimension probe (microseconds, zero pixel decode).
pub fn probe_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    imagesize::blob_size(bytes)
        .ok()
        .map(|s| (s.width as u32, s.height as u32))
}

/// Zero-allocation detector for animated GIF, animated WebP (`VP8X` animation bit / `ANIM`),
/// and APNG (`acTL` chunk with > 1 frame before `IDAT`) so animated pages pass through untouched.
pub fn is_animated_image(bytes: &[u8]) -> bool {
    if bytes.len() < 16 {
        return false;
    }
    // 1. Animated WebP: RIFF <size> WEBP ... VP8X (flag bit 0x02) or ANIM chunk
    if &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let mut pos = 12usize;
        let limit = bytes.len().min(512);
        while pos + 8 <= limit {
            let tag = &bytes[pos..pos + 4];
            let chunk_size = u32::from_le_bytes([
                bytes[pos + 4],
                bytes[pos + 5],
                bytes[pos + 6],
                bytes[pos + 7],
            ]) as usize;
            if tag == b"ANIM" {
                return true;
            }
            if tag == b"VP8X" && pos + 9 <= bytes.len() {
                if (bytes[pos + 8] & 0x02) != 0 {
                    return true;
                }
            }
            let padded = chunk_size + (chunk_size & 1);
            pos = pos.saturating_add(8).saturating_add(padded);
        }
        return false;
    }
    // 2. APNG: PNG signature + `acTL` chunk before `IDAT` with num_frames > 1
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        let mut pos = 8usize;
        let limit = bytes.len().min(65536);
        while pos + 12 <= limit {
            let len = u32::from_be_bytes([
                bytes[pos],
                bytes[pos + 1],
                bytes[pos + 2],
                bytes[pos + 3],
            ]) as usize;
            let ctype = &bytes[pos + 4..pos + 8];
            if ctype == b"acTL" && pos + 12 <= bytes.len() {
                let num_frames = u32::from_be_bytes([
                    bytes[pos + 8],
                    bytes[pos + 9],
                    bytes[pos + 10],
                    bytes[pos + 11],
                ]);
                return num_frames > 1;
            }
            if ctype == b"IDAT" || ctype == b"IEND" {
                return false;
            }
            pos = pos.saturating_add(12).saturating_add(len);
        }
        return false;
    }
    // 3. Animated GIF: GIF87a / GIF89a containing >= 2 Image Descriptors (`0x2C`)
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        let packed = bytes[10];
        let mut pos = 13usize;
        if (packed & 0x80) != 0 {
            let gct_size = 3usize * (1usize << ((packed & 0x07) + 1));
            pos = pos.saturating_add(gct_size);
        }
        let mut frames = 0u32;
        while pos < bytes.len() {
            match bytes[pos] {
                0x2C => {
                    // Image Descriptor
                    frames += 1;
                    if frames >= 2 {
                        return true;
                    }
                    if pos + 10 >= bytes.len() {
                        break;
                    }
                    let ipacked = bytes[pos + 9];
                    pos += 10;
                    if (ipacked & 0x80) != 0 {
                        let lct_size = 3usize * (1usize << ((ipacked & 0x07) + 1));
                        pos = pos.saturating_add(lct_size);
                    }
                    // LZW minimum code size byte
                    pos = pos.saturating_add(1);
                    while pos < bytes.len() {
                        let sub_len = bytes[pos] as usize;
                        pos += 1;
                        if sub_len == 0 {
                            break;
                        }
                        pos = pos.saturating_add(sub_len);
                    }
                }
                0x21 => {
                    // Extension block
                    pos = pos.saturating_add(2);
                    while pos < bytes.len() {
                        let sub_len = bytes[pos] as usize;
                        pos += 1;
                        if sub_len == 0 {
                            break;
                        }
                        pos = pos.saturating_add(sub_len);
                    }
                }
                0x3B => break, // Trailer
                _ => break,
            }
        }
    }
    false
}

/// Decode compressed image bytes to RGBA8 using SIMD-accelerated `zune-jpeg` for JPEGs
/// and `image 0.25` (with `fdeflate` PNG / WebP / GIF / BMP / TIFF) for all other formats.
pub fn decode_rgba(bytes: &[u8]) -> Result<RgbaImage> {
    if is_jpeg(bytes) {
        if let Ok(img) = decode_jpeg_simd(bytes) {
            return Ok(img);
        }
    }
    let dyn_img = image::load_from_memory(bytes)
        .map_err(|e| MaaiError::Decode(format!("failed to decode image: {e}")))?;
    Ok(dyn_img.to_rgba8())
}

fn is_jpeg(bytes: &[u8]) -> bool {
    bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF
}

fn decode_jpeg_simd(bytes: &[u8]) -> Result<RgbaImage> {
    let options = DecoderOptions::default().jpeg_set_out_colorspace(ColorSpace::RGBA);
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(bytes), options);
    let pixels = decoder
        .decode()
        .map_err(|e| MaaiError::Decode(format!("zune-jpeg decode failed: {e:?}")))?;
    let info = decoder
        .info()
        .ok_or_else(|| MaaiError::Decode("missing jpeg info".into()))?;
    RgbaImage::from_raw(info.width as u32, info.height as u32, pixels)
        .ok_or_else(|| MaaiError::Decode("rgba buffer size mismatch".into()))
}

/// Fast RGB-only decode (3 bytes/px, avoids RGBA allocation + `to_rgb8` copy for viewport JPEG downscaling).
pub fn decode_rgb(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>)> {
    if is_jpeg(bytes) {
        if let Ok(rgb) = decode_jpeg_rgb_simd(bytes) {
            return Ok(rgb);
        }
    }
    let dyn_img = image::load_from_memory(bytes)
        .map_err(|e| MaaiError::Decode(format!("failed to decode image: {e}")))?;
    let rgb = dyn_img.to_rgb8();
    let (w, h) = rgb.dimensions();
    Ok((w, h, rgb.into_raw()))
}

fn decode_jpeg_rgb_simd(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>)> {
    let options = DecoderOptions::default().jpeg_set_out_colorspace(ColorSpace::RGB);
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(bytes), options);
    let pixels = decoder
        .decode()
        .map_err(|e| MaaiError::Decode(format!("zune-jpeg rgb decode failed: {e:?}")))?;
    let info = decoder
        .info()
        .ok_or_else(|| MaaiError::Decode("missing jpeg info".into()))?;
    let expected = (info.width as usize)
        .saturating_mul(info.height as usize)
        .saturating_mul(3);
    if pixels.len() != expected {
        return Err(MaaiError::Decode("rgb buffer size mismatch".into()));
    }
    Ok((info.width as u32, info.height as u32, pixels))
}

fn resize_rgb_simd(
    src_w: u32,
    src_h: u32,
    src_rgb: Vec<u8>,
    dst_w: u32,
    dst_h: u32,
) -> Result<Vec<u8>> {
    if dst_w == src_w && dst_h == src_h {
        return Ok(src_rgb);
    }
    let src = FirImage::from_vec_u8(src_w, src_h, src_rgb, PixelType::U8x3)
        .map_err(|e| MaaiError::Decode(format!("fir rgb src error: {e}")))?;
    let mut dst = FirImage::new(dst_w, dst_h, PixelType::U8x3);
    let mut resizer = Resizer::new();
    // CatmullRom is 2-3x faster than Lanczos3 on huge scans while keeping ink lines crisp
    let filter = if (src_w as u64) * (src_h as u64) > 6_000_000 || src_w > dst_w.saturating_mul(2) {
        FilterType::CatmullRom
    } else {
        FilterType::Lanczos3
    };
    resizer
        .resize(
            &src,
            &mut dst,
            &ResizeOptions::new().resize_alg(ResizeAlg::Convolution(filter)),
        )
        .map_err(|e| MaaiError::Decode(format!("fir rgb resize error: {e}")))?;
    Ok(dst.into_vec())
}

fn encode_rgb_jpeg(rgb: &[u8], w: u32, h: u32, quality: u8) -> Result<Vec<u8>> {
    let mut out = Cursor::new(Vec::with_capacity(64 * 1024));
    let mut enc = JpegEncoder::new_with_quality(&mut out, quality.clamp(50, 95));
    enc.encode(rgb, w, h, ExtendedColorType::Rgb8)
        .map_err(|e| MaaiError::Decode(format!("jpeg encode error: {e}")))?;
    Ok(out.into_inner())
}

fn crop_half_rgb(src_rgb: Vec<u8>, w: u32, h: u32, right_half: bool) -> (u32, u32, Vec<u8>) {
    if w < 4 || h == 0 {
        return (w, h, src_rgb);
    }
    let mid = w / 2;
    let (x0, crop_w) = if right_half { (mid, w - mid) } else { (0, mid) };
    let src_stride = (w as usize) * 3;
    let dst_stride = (crop_w as usize) * 3;
    let x_off = (x0 as usize) * 3;
    let mut out = vec![0u8; dst_stride * (h as usize)];
    for y in 0..(h as usize) {
        let s_start = y * src_stride + x_off;
        let d_start = y * dst_stride;
        out[d_start..d_start + dst_stride]
            .copy_from_slice(&src_rgb[s_start..s_start + dst_stride]);
    }
    (crop_w, h, out)
}

/// Ultra-fast RGB-direct viewport downscaler for huge scans (saves 25%+ RAM and skips RGBA conversion).
/// Preserves horizontal width on ultra-tall webtoon strips (`h > w * 3`) instead of crushing width.
pub fn transcode_viewport_fast(
    bytes: &[u8],
    max_width: u32,
    max_height: u32,
    quality: u8,
) -> Result<(Vec<u8>, &'static str)> {
    transcode_viewport_split(bytes, max_width, max_height, None, quality)
}

/// Fast RGB-direct viewport downscaler with optional horizontal half-page split (`Some(1)` = left, `Some(2)` = right).
pub fn transcode_viewport_split(
    bytes: &[u8],
    max_width: u32,
    max_height: u32,
    split_half: Option<u8>,
    quality: u8,
) -> Result<(Vec<u8>, &'static str)> {
    let (mut orig_w, mut orig_h, mut src_rgb) = decode_rgb(bytes)?;
    if let Some(half) = split_half {
        if half == 1 || half == 2 {
            (orig_w, orig_h, src_rgb) = crop_half_rgb(src_rgb, orig_w, orig_h, half == 2);
        }
    }
    let is_tall_strip = orig_h > orig_w.saturating_mul(3);
    let (dst_w, dst_h) = if is_tall_strip {
        compute_target_dims(orig_w, orig_h, max_width, 8192)
    } else {
        compute_viewport_dims(orig_w, orig_h, max_width, max_height)
    };
    let resized = resize_rgb_simd(orig_w, orig_h, src_rgb, dst_w, dst_h)?;
    let jpeg = encode_rgb_jpeg(&resized, dst_w, dst_h, quality)?;
    Ok((jpeg, "image/jpeg"))
}

/// Decode a tall stitched webtoon strip ONCE, resize horizontally to `target_width` (if wider),
/// and split into compact JPEG tiles of height `tile_height` (default 2400px).
/// Returns `(tile_jpegs, scaled_width, scaled_height)`.
pub fn slice_tall_image_to_jpegs(
    bytes: &[u8],
    target_width: u32,
    tile_height: u32,
    quality: u8,
) -> Result<(Vec<Vec<u8>>, u32, u32)> {
    let (orig_w, orig_h, src_rgb) = decode_rgb(bytes)?;
    let (dst_w, dst_h) = if target_width > 0 && orig_w > target_width {
        let scale = target_width as f64 / orig_w as f64;
        (
            target_width.max(1),
            ((orig_h as f64 * scale).round() as u32).max(1),
        )
    } else {
        (orig_w, orig_h)
    };
    let resized = resize_rgb_simd(orig_w, orig_h, src_rgb, dst_w, dst_h)?;
    let step = tile_height.clamp(1024, 4096);
    let row_bytes = (dst_w as usize) * 3;
    let mut tiles = Vec::with_capacity((dst_h as usize).div_ceil(step as usize));
    let mut y = 0u32;
    while y < dst_h {
        let h = (dst_h - y).min(step);
        let start = (y as usize) * row_bytes;
        let end = ((y + h) as usize) * row_bytes;
        tiles.push(encode_rgb_jpeg(&resized[start..end], dst_w, h, quality)?);
        y += h;
    }
    Ok((tiles, dst_w, dst_h))
}

/// Full MangaMeeya-style CPU decode + optional auto-crop + SIMD Lanczos3/Bilinear resize pipeline.
pub fn decode_and_prepare(bytes: &[u8], req: DecodeRequest) -> Result<DecodedFrame> {
    let mut rgba = decode_rgba(bytes)?;
    let (orig_width, orig_height) = rgba.dimensions();

    if let Some(half) = req.split_half {
        if (half == 1 || half == 2) && orig_width >= 4 {
            let mid = orig_width / 2;
            let (x0, cw) = if half == 2 { (mid, orig_width - mid) } else { (0, mid) };
            rgba = image::imageops::crop_imm(&rgba, x0, 0, cw, orig_height).to_image();
        }
    }

    if req.auto_crop {
        if let Some(crop) = detect_margin_crop(&rgba) {
            rgba = image::imageops::crop_imm(&rgba, crop.x, crop.y, crop.width, crop.height)
                .to_image();
        }
    }

    let (cur_w, cur_h) = rgba.dimensions();
    let (dst_w, dst_h) = compute_target_dims(cur_w, cur_h, req.target_width, req.max_dimension);

    if dst_w == cur_w && dst_h == cur_h {
        return Ok(DecodedFrame {
            width: cur_w,
            height: cur_h,
            orig_width,
            orig_height,
            rgba: rgba.into_raw(),
        });
    }

    let resized = resize_rgba_simd(rgba, dst_w, dst_h, req.high_quality)?;
    Ok(DecodedFrame {
        width: dst_w,
        height: dst_h,
        orig_width,
        orig_height,
        rgba: resized,
    })
}

/// SIMD-accelerated RGBA8 resize.
/// Uses Lanczos3 (high quality, anti-moiré for B&W manga screentones) or Bilinear (fast scrubbing).
pub fn resize_rgba_simd(
    src_img: RgbaImage,
    dst_w: u32,
    dst_h: u32,
    high_quality: bool,
) -> Result<Vec<u8>> {
    let (src_w, src_h) = src_img.dimensions();
    let src = FirImage::from_vec_u8(src_w, src_h, src_img.into_raw(), PixelType::U8x4)
        .map_err(|e| MaaiError::Decode(format!("fir src error: {e}")))?;
    let mut dst = FirImage::new(dst_w, dst_h, PixelType::U8x4);
    let mut resizer = Resizer::new();
    let alg = if high_quality {
        ResizeAlg::Convolution(FilterType::Lanczos3)
    } else {
        ResizeAlg::Convolution(FilterType::Bilinear)
    };
    resizer
        .resize(&src, &mut dst, &ResizeOptions::new().resize_alg(alg))
        .map_err(|e| MaaiError::Decode(format!("fir resize error: {e}")))?;
    Ok(dst.into_vec())
}

/// Generate a fast JPEG/WebP thumbnail or resized/enhanced transcode (used by `maai-server` & cover queue).
pub fn transcode_resized(
    bytes: &[u8],
    max_width: u32,
    max_height: u32,
    format: &str,
    quality: u8,
) -> Result<(Vec<u8>, &'static str)> {
    transcode_enhanced(bytes, max_width, max_height, false, 0.0, 1, 0, format, quality)
}

/// Full Rust image enhancement pipeline: decode -> optional split half -> optional auto-crop -> optional Lanczos3 resize
/// -> optional luminance-preserving Unsharp Mask (USM) with screentone noise protection -> encode.
#[allow(clippy::too_many_arguments)]
pub fn transcode_enhanced(
    bytes: &[u8],
    max_width: u32,
    max_height: u32,
    auto_crop: bool,
    sharpen_strength: f32,
    sharpen_radius: u32,
    sharpen_threshold: u8,
    format: &str,
    quality: u8,
) -> Result<(Vec<u8>, &'static str)> {
    transcode_enhanced_split(
        bytes,
        max_width,
        max_height,
        auto_crop,
        None,
        sharpen_strength,
        sharpen_radius,
        sharpen_threshold,
        format,
        quality,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn transcode_enhanced_split(
    bytes: &[u8],
    max_width: u32,
    max_height: u32,
    auto_crop: bool,
    split_half: Option<u8>,
    sharpen_strength: f32,
    sharpen_radius: u32,
    sharpen_threshold: u8,
    format: &str,
    quality: u8,
) -> Result<(Vec<u8>, &'static str)> {
    let frame = decode_and_prepare(
        bytes,
        DecodeRequest {
            target_width: max_width,
            max_dimension: if max_height > 0 { max_height.max(max_width).max(256) } else { 8192 },
            auto_crop,
            split_half,
            high_quality: true,
        },
    )?;

    let mut rgba = RgbaImage::from_raw(frame.width, frame.height, frame.rgba)
        .ok_or_else(|| MaaiError::Decode("invalid rgba buffer".into()))?;

    if sharpen_strength > 0.02 {
        apply_unsharp_mask(
            &mut rgba,
            sharpen_strength.clamp(0.0, 3.5),
            sharpen_radius.clamp(1, 3),
            sharpen_threshold,
        );
    }

    let dyn_img = DynamicImage::ImageRgba8(rgba);

    match format.to_ascii_lowercase().as_str() {
        "webp" => {
            let mut out = Cursor::new(Vec::with_capacity(64 * 1024));
            dyn_img
                .write_to(&mut out, ImageFormat::WebP)
                .map_err(|e| MaaiError::Decode(format!("webp encode error: {e}")))?;
            Ok((out.into_inner(), "image/webp"))
        }
        "png" => {
            let mut out = Cursor::new(Vec::with_capacity(128 * 1024));
            dyn_img
                .write_to(&mut out, ImageFormat::Png)
                .map_err(|e| MaaiError::Decode(format!("png encode error: {e}")))?;
            Ok((out.into_inner(), "image/png"))
        }
        _ => {
            let rgb = dyn_img.to_rgb8();
            let mut out = Cursor::new(Vec::with_capacity(48 * 1024));
            let mut enc = JpegEncoder::new_with_quality(&mut out, quality.clamp(50, 95));
            enc.encode_image(&rgb)
                .map_err(|e| MaaiError::Decode(format!("jpeg encode error: {e}")))?;
            Ok((out.into_inner(), "image/jpeg"))
        }
    }
}

/// Fast parallel separable luminance-channel Unsharp Mask (USM) with screentone threshold protection.
/// Sharpens ink lines and dialogue text without color fringing or amplifying manga halftone dots.
pub fn apply_unsharp_mask(img: &mut RgbaImage, strength: f32, radius: u32, threshold: u8) {
    let (w_u32, h_u32) = img.dimensions();
    let w = w_u32 as usize;
    let h = h_u32 as usize;
    if w < 8 || h < 8 {
        return;
    }
    let rad = radius.clamp(1, 3) as usize;
    let raw = img.as_mut();
    let n = w * h;
    let win = (2 * rad + 1) as u32;

    // 1. Parallel luminance extraction (0..=255)
    let mut lum = vec![0u16; n];
    lum.par_chunks_mut(w)
        .zip(raw.par_chunks_exact(w * 4))
        .for_each(|(lum_row, px_row)| {
            for (l, px) in lum_row.iter_mut().zip(px_row.chunks_exact(4)) {
                *l = ((px[0] as u32 * 77 + px[1] as u32 * 150 + px[2] as u32 * 29) >> 8) as u16;
            }
        });

    // 2. Parallel horizontal box blur
    let mut tmp = vec![0u16; n];
    tmp.par_chunks_mut(w)
        .zip(lum.par_chunks_exact(w))
        .for_each(|(dst_row, src_row)| {
            let mut acc: u32 = 0;
            for dx in -(rad as isize)..=(rad as isize) {
                let cx = dx.clamp(0, (w - 1) as isize) as usize;
                acc += src_row[cx] as u32;
            }
            for x in 0..w {
                dst_row[x] = (acc / win) as u16;
                let rem_x = (x as isize - rad as isize).max(0) as usize;
                let add_x = (x + rad + 1).min(w - 1);
                acc = acc + src_row[add_x] as u32 - src_row[rem_x] as u32;
            }
        });

    // 3. Parallel vertical blur + direct in-place RGB sharpening (eliminates 3rd full-image buffer)
    let thr = threshold as i32;
    let tmp_ref: &[u16] = &tmp;
    let lum_ref: &[u16] = &lum;
    let h_max = (h - 1) as isize;
    raw.par_chunks_exact_mut(w * 4)
        .enumerate()
        .for_each(|(y, px_row)| {
            let lum_row = &lum_ref[y * w..(y + 1) * w];
            let y_i = y as isize;
            // Collect row slices within vertical window (only 3..=7 slices)
            let mut rows: [&[u16]; 7] = [&[]; 7];
            let count = 2 * rad + 1;
            for (k, dy) in (-(rad as isize)..=(rad as isize)).enumerate() {
                let cy = (y_i + dy).clamp(0, h_max) as usize;
                rows[k] = &tmp_ref[cy * w..(cy + 1) * w];
            }
            for x in 0..w {
                let mut sum: u32 = 0;
                for r in &rows[..count] {
                    sum += r[x] as u32;
                }
                let blurred = (sum / win) as i32;
                let diff = lum_row[x] as i32 - blurred;
                if diff.abs() <= thr {
                    continue;
                }
                let delta = ((diff as f32) * strength).round() as i32;
                let off = x * 4;
                px_row[off] = (px_row[off] as i32 + delta).clamp(0, 255) as u8;
                px_row[off + 1] = (px_row[off + 1] as i32 + delta).clamp(0, 255) as u8;
                px_row[off + 2] = (px_row[off + 2] as i32 + delta).clamp(0, 255) as u8;
            }
        });
}

/// Fast solid-border auto-crop detector for scanned manga pages (white or black margins).
pub fn detect_margin_crop(img: &RgbaImage) -> Option<CropRect> {
    let (w, h) = img.dimensions();
    if w < 120 || h < 120 {
        return None;
    }

    // Sample corner luminance to determine background (white paper vs black border)
    let corner = img.get_pixel(2, 2);
    let bg_luma = luma(corner.0);
    if bg_luma > 35 && bg_luma < 215 {
        return None;
    }
    let is_border = |px: [u8; 4]| (luma(px) as i16 - bg_luma as i16).abs() <= 24;

    let step_x = (w / 96).max(1);
    let step_y = (h / 96).max(1);
    let max_crop_x = w / 5;
    let max_crop_y = h / 5;

    let mut top = 0u32;
    while top < max_crop_y {
        let mut content = 0u32;
        let mut x = 0;
        while x < w {
            if !is_border(img.get_pixel(x, top).0) {
                content += 1;
                if content >= 3 {
                    break;
                }
            }
            x += step_x;
        }
        if content >= 3 {
            break;
        }
        top += 2;
    }

    let mut bottom = h - 1;
    while bottom > h - max_crop_y {
        let mut content = 0u32;
        let mut x = 0;
        while x < w {
            if !is_border(img.get_pixel(x, bottom).0) {
                content += 1;
                if content >= 3 {
                    break;
                }
            }
            x += step_x;
        }
        if content >= 3 {
            break;
        }
        bottom = bottom.saturating_sub(2);
    }

    let mut left = 0u32;
    while left < max_crop_x {
        let mut content = 0u32;
        let mut y = top;
        while y <= bottom {
            if !is_border(img.get_pixel(left, y).0) {
                content += 1;
                if content >= 3 {
                    break;
                }
            }
            y += step_y;
        }
        if content >= 3 {
            break;
        }
        left += 2;
    }

    let mut right = w - 1;
    while right > w - max_crop_x {
        let mut content = 0u32;
        let mut y = top;
        while y <= bottom {
            if !is_border(img.get_pixel(right, y).0) {
                content += 1;
                if content >= 3 {
                    break;
                }
            }
            y += step_y;
        }
        if content >= 3 {
            break;
        }
        right = right.saturating_sub(2);
    }

    // Add a tiny breathing margin (4px) and reject insignificant crops
    let pad = 4u32;
    let x = left.saturating_sub(pad);
    let y = top.saturating_sub(pad);
    let x2 = (right + pad).min(w - 1);
    let y2 = (bottom + pad).min(h - 1);
    let cw = x2.saturating_sub(x) + 1;
    let ch = y2.saturating_sub(y) + 1;

    if cw < w / 2 || ch < h / 2 || (w - cw < 12 && h - ch < 12) {
        return None;
    }
    Some(CropRect {
        x,
        y,
        width: cw,
        height: ch,
    })
}

fn luma(px: [u8; 4]) -> u8 {
    ((px[0] as u32 * 77 + px[1] as u32 * 150 + px[2] as u32 * 29) >> 8) as u8
}

fn compute_viewport_dims(w: u32, h: u32, max_width: u32, max_height: u32) -> (u32, u32) {
    let mut scale = 1.0f64;
    if max_width > 0 && w > max_width {
        scale = scale.min(max_width as f64 / w as f64);
    }
    if max_height > 0 && h > max_height {
        scale = scale.min(max_height as f64 / h as f64);
    }
    if scale >= 0.999 {
        return (w, h);
    }
    let nw = ((w as f64 * scale).round() as u32).max(1);
    let nh = ((h as f64 * scale).round() as u32).max(1);
    (nw, nh)
}

fn compute_target_dims(w: u32, h: u32, target_width: u32, max_dimension: u32) -> (u32, u32) {
    let mut scale = 1.0f64;
    if target_width > 0 && w > target_width {
        scale = scale.min(target_width as f64 / w as f64);
    }
    if max_dimension > 0 {
        if w > max_dimension {
            scale = scale.min(max_dimension as f64 / w as f64);
        }
        if h > max_dimension {
            scale = scale.min(max_dimension as f64 / h as f64);
        }
    }
    if scale >= 0.999 {
        return (w, h);
    }
    let nw = ((w as f64 * scale).round() as u32).max(1);
    let nh = ((h as f64 * scale).round() as u32).max(1);
    (nw, nh)
}
