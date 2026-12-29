// 渲染 PDF 首页为封面缩略图(dataURL), 用于书架展示。
// 失败(损坏/不支持)返回 undefined, 不阻断导入流程。
export async function pdfCover(source: File | string, maxW = 360): Promise<string | undefined> {
  let doc: any = null
  let page: any = null
  let canvas: HTMLCanvasElement | null = null
  try {
    const { openPdfLoadingTask } = await import('../services/pdfDocument')
    doc = await (await openPdfLoadingTask(typeof source === 'string' ? { url: source } : { data: await source.arrayBuffer() })).promise
    page = await doc.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(1, maxW / base.width)
    const vp = page.getViewport({ scale })
    canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(vp.width))
    canvas.height = Math.max(1, Math.round(vp.height))
    const ctx = canvas.getContext('2d')!
    await page.render({ canvasContext: ctx, viewport: vp }).promise
    return canvas.toDataURL('image/jpeg', 0.76)
  } catch {
    return undefined
  } finally {
    try { page?.cleanup?.() } catch { /* ignore */ }
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
    try { doc?.destroy?.() } catch { /* ignore */ }
  }
}
