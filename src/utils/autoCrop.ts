export interface AutoCropBox {
  x: number
  y: number
  width: number
  height: number
  naturalWidth: number
  naturalHeight: number
  cropped: boolean
}

let sharedSampleCanvas: HTMLCanvasElement | null = null
let sharedSampleCtx: CanvasRenderingContext2D | null = null

function getSampleContext(width: number, height: number): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null
  if (!sharedSampleCanvas) {
    sharedSampleCanvas = document.createElement('canvas')
    sharedSampleCtx = sharedSampleCanvas.getContext('2d', { willReadFrequently: true })
  }
  if (!sharedSampleCtx) return null
  if (sharedSampleCanvas.width !== width) sharedSampleCanvas.width = width
  if (sharedSampleCanvas.height !== height) sharedSampleCanvas.height = height
  return sharedSampleCtx
}

/**
 * Measures scan borders at <=384px thumbnail resolution in ~2ms using a reusable scratch canvas.
 * Does NOT allocate or re-encode a full-resolution image.
 */
export function detectAutoCropBoxFromSource(
  source: CanvasImageSource,
  naturalWidth: number,
  naturalHeight: number,
): AutoCropBox {
  const uncropped: AutoCropBox = {
    x: 0,
    y: 0,
    width: naturalWidth,
    height: naturalHeight,
    naturalWidth,
    naturalHeight,
    cropped: false,
  }
  if (naturalWidth <= 4 || naturalHeight <= 4) return uncropped

  const sampleScale = Math.min(1, 384 / Math.max(naturalWidth, naturalHeight))
  const sw = Math.max(1, Math.round(naturalWidth * sampleScale))
  const sh = Math.max(1, Math.round(naturalHeight * sampleScale))
  const context = getSampleContext(sw, sh)
  if (!context) return uncropped

  try {
    context.clearRect(0, 0, sw, sh)
    context.drawImage(source, 0, 0, sw, sh)
    const pixels = context.getImageData(0, 0, sw, sh).data
    const corners = [
      [0, 0],
      [sw - 1, 0],
      [0, sh - 1],
      [sw - 1, sh - 1],
    ]
    const border = [0, 1, 2].map((channel) =>
      Math.round(corners.reduce((sum, [x, y]) => sum + pixels[(y! * sw + x!) * 4 + channel]!, 0) / corners.length),
    )
    const different = (x: number, y: number) => {
      const at = (y * sw + x) * 4
      return (
        Math.abs(pixels[at]! - border[0]!) +
          Math.abs(pixels[at + 1]! - border[1]!) +
          Math.abs(pixels[at + 2]! - border[2]!) >
        54
      )
    }
    const rowHasInk = (y: number) => {
      let hits = 0
      const need = Math.max(2, sw * 0.004)
      for (let x = 0; x < sw; x += 2) {
        if (different(x, y) && ++hits >= need) return true
      }
      return false
    }
    const columnHasInk = (x: number) => {
      let hits = 0
      const need = Math.max(2, sh * 0.004)
      for (let y = 0; y < sh; y += 2) {
        if (different(x, y) && ++hits >= need) return true
      }
      return false
    }
    let top = 0
    let bottom = sh - 1
    let left = 0
    let right = sw - 1
    while (top < bottom && !rowHasInk(top)) top++
    while (bottom > top && !rowHasInk(bottom)) bottom--
    while (left < right && !columnHasInk(left)) left++
    while (right > left && !columnHasInk(right)) right--

    const padding = 2
    left = Math.max(0, left - padding)
    top = Math.max(0, top - padding)
    right = Math.min(sw - 1, right + padding)
    bottom = Math.min(sh - 1, bottom + padding)

    const sourceX = Math.max(0, Math.min(naturalWidth - 1, Math.round(left / sampleScale)))
    const sourceY = Math.max(0, Math.min(naturalHeight - 1, Math.round(top / sampleScale)))
    const sourceWidth = Math.max(1, Math.min(naturalWidth - sourceX, Math.round((right - left + 1) / sampleScale)))
    const sourceHeight = Math.max(1, Math.min(naturalHeight - sourceY, Math.round((bottom - top + 1) / sampleScale)))

    if (sourceWidth >= naturalWidth * 0.98 && sourceHeight >= naturalHeight * 0.98) {
      return uncropped
    }
    return {
      x: sourceX,
      y: sourceY,
      width: sourceWidth,
      height: sourceHeight,
      naturalWidth,
      naturalHeight,
      cropped: true,
    }
  } catch {
    return uncropped
  }
}

export function detectAutoCropBoxFromImage(img: HTMLImageElement): AutoCropBox {
  return detectAutoCropBoxFromSource(img, img.naturalWidth, img.naturalHeight)
}

/** Materializes a cropped image URL for offline export / background headless OCR tasks. */
export async function autoCropFileToUrl(file: File, lossless = false): Promise<string> {
  const bitmap = await createImageBitmap(file)
  try {
    const box = detectAutoCropBoxFromSource(bitmap, bitmap.width, bitmap.height)
    if (!box.cropped) return URL.createObjectURL(file)
    const output = document.createElement('canvas')
    output.width = box.width
    output.height = box.height
    output.getContext('2d')!.drawImage(bitmap, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height)
    const blob = await new Promise<Blob>((resolve, reject) =>
      output.toBlob((value) => (value ? resolve(value) : reject(new Error('裁边输出失败'))), lossless ? 'image/png' : 'image/webp', 0.92),
    )
    output.width = 0
    output.height = 0
    return URL.createObjectURL(blob)
  } finally {
    bitmap.close()
  }
}
