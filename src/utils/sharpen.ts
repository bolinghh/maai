// 锐化的主线程入口:
//   - sharpenImageData(): 在 Worker 中跑 USM(零拷贝 transfer), 失败则主线程同步兜底
//   - sharpenFileToUrl(): 解码文件 -> USM -> 返回 blob URL(调用方负责 revoke)
//
// 性能说明见 sharpenCore.ts。Worker 化后, 大图/高 dpr PDF 的锐化计算不再阻塞主线程,
// 翻页与滚动更顺滑; 若运行环境不支持 Worker(极老 WebView), 自动回退到主线程同步计算。

import { unsharpMask, type SharpenOptions } from './sharpenCore'
import { renderWebGLSharpenToCanvas, type PixelCropRegion } from './webglSharpen'

let worker: Worker | null = null
let workerOk = true
let seq = 0
const pending = new Map<number, { resolve: (d: ImageData) => void; reject: (e: unknown) => void }>()

function getWorker(): Worker | null {
  if (!workerOk) return null
  if (worker) return worker
  if (typeof Worker === 'undefined') {
    workerOk = false
    return null
  }
  try {
    worker = new Worker(new URL('./sharpen.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<{ id: number; buffer: ArrayBuffer; width: number; height: number }>) => {
      const p = pending.get(e.data.id)
      if (!p) return
      pending.delete(e.data.id)
      p.resolve(new ImageData(new Uint8ClampedArray(e.data.buffer), e.data.width, e.data.height))
    }
    worker.onerror = () => {
      // Worker 不可用 -> 标记失败, 后续回退主线程; 已派发的任务按失败处理(调用方兜底用原图)
      workerOk = false
      worker = null
      pending.forEach((p) => p.reject(new Error('sharpen worker error')))
      pending.clear()
    }
  } catch {
    workerOk = false
    worker = null
  }
  return worker
}

/**
 * 对 ImageData 做 USM。优先走 Worker; Worker 不可用时在主线程同步算。
 * 注意: 走 Worker 时入参的像素 buffer 会被 transfer 走(主线程侧 detached),
 *      因此调用方在 await 之后不应再使用传入的 ImageData。
 */
export async function sharpenImageData(data: ImageData, opts: SharpenOptions): Promise<ImageData> {
  const w = getWorker()
  if (!w) return unsharpMask(data, opts) // 同步兜底
  return new Promise<ImageData>((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    try {
      w.postMessage(
        { id, buffer: data.data.buffer, width: data.width, height: data.height, opts },
        [data.data.buffer],
      )
    } catch {
      pending.delete(id)
      // transfer 失败(理论上不会) -> 主线程兜底
      resolve(unsharpMask(data, opts))
    }
  }).catch(() => unsharpMask(data, opts)) // Worker 出错 -> 主线程兜底
}

/**
 * 对可见或离屏 Canvas 原地执行 USM 锐化：优先使用共享单例 WebGL2 GPU 着色器（<1ms、零 CPU 像素回读），
 * 若运行环境无 WebGL2（如无头测试或禁用硬件加速）则无缝回退至 Worker / CPU 实现。
 */
export async function sharpenCanvasInPlace(cv: HTMLCanvasElement, opts: SharpenOptions): Promise<void> {
  if (cv.width === 0 || cv.height === 0) return
  if (renderWebGLSharpenToCanvas(cv, cv, opts)) return
  const ctx = cv.getContext('2d')
  if (!ctx) return
  const img = ctx.getImageData(0, 0, cv.width, cv.height)
  const out = await sharpenImageData(img, opts)
  ctx.putImageData(out, 0, 0)
}

/**
 * 将已解码的图像（支持可选像素裁剪框）锐化绘制到目标 Canvas：优先走 WebGL2 GPU 直出，失败回退至 Worker。
 */
export async function sharpenImageToCanvas(
  img: HTMLImageElement,
  targetCanvas: HTMLCanvasElement,
  opts: SharpenOptions,
  crop?: PixelCropRegion | null,
): Promise<boolean> {
  if (!img.naturalWidth || !img.naturalHeight) return false
  if (renderWebGLSharpenToCanvas(img, targetCanvas, opts, crop)) return true
  const sx = crop ? Math.max(0, Math.round(crop.x)) : 0
  const sy = crop ? Math.max(0, Math.round(crop.y)) : 0
  const sw = crop ? Math.max(1, Math.min(img.naturalWidth - sx, Math.round(crop.width))) : img.naturalWidth
  const sh = crop ? Math.max(1, Math.min(img.naturalHeight - sy, Math.round(crop.height))) : img.naturalHeight
  targetCanvas.width = sw
  targetCanvas.height = sh
  const ctx = targetCanvas.getContext('2d')
  if (!ctx) return false
  try {
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh)
    const src = ctx.getImageData(0, 0, sw, sh)
    const dst = await sharpenImageData(src, opts)
    ctx.putImageData(dst, 0, 0)
    return true
  } catch {
    return false
  }
}

/** 从文件解码 -> USM -> 返回 blob URL (调用方负责 revoke) */
export async function sharpenFileToUrl(file: File, opts: SharpenOptions): Promise<string> {
  const bmp = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  try {
    if (!renderWebGLSharpenToCanvas(bmp, canvas, opts)) {
      canvas.width = bmp.width
      canvas.height = bmp.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(bmp, 0, 0)
      const src = ctx.getImageData(0, 0, bmp.width, bmp.height)
      const dst = await sharpenImageData(src, opts)
      ctx.putImageData(dst, 0, 0)
    }
  } finally {
    bmp.close()
  }
  return await new Promise<string>((resolve, reject) => {
    canvas.toBlob((b) => {
      canvas.width = 0
      canvas.height = 0
      if (b) resolve(URL.createObjectURL(b))
      else reject(new Error('sharpen: toBlob failed'))
    }, 'image/webp', 0.92)
  })
}
