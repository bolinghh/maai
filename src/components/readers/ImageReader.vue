<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import type { Comic, ReaderFile, ReaderUiState } from '../../types'
import { useImagePageUrls } from '../../composables/useImagePageUrls'
import { useReaderCore } from '../../composables/useReaderCore'
import { useReadingSettings } from '../../stores/settings'
import { useTranslationSettings } from '../../stores/translation'
import { detectPagePanels } from '../../services/translation'
import { detectAutoCropBoxFromImage, detectAutoCropBoxFromSource, type AutoCropBox } from '../../utils/autoCrop'
import { pagedIndexFromWebtoon, webtoonWindow, FenwickTree } from '../../utils/readerState'
import TranslationLayer from '../TranslationLayer.vue'
import SharpenCanvas from './SharpenCanvas.vue'
import type { TranslationActivation, TranslationLayerState, TranslationRect, TranslationSelection } from '../../types/translation'
import { encodeTranslationFrame, frameFromBlob, normalizeRect, throwIfAborted } from '../../utils/translationImage'

const props = defineProps<{ comic: Comic; files: ReaderFile[]; initialPage?: number | null; translation?: TranslationLayerState; loupeActive?: boolean; stageFilter?: string; topbarVisible?: boolean }>()
const emit = defineEmits<{
  (e: 'progress', p: { position: number; total: number }): void
  (e: 'ui-state', state: ReaderUiState): void
  (e: 'translation-select', value: TranslationActivation): void
  (e: 'translation-region', value: TranslationSelection): void
  (e: 'translation-typeset-move', value: { pageIndex: number; blockId: string; layoutRect: TranslationRect }): void
  (e: 'translation-block-delete', value: { pageIndex: number; blockId: string }): void
  (e: 'translation-block-edit-done'): void
}>()

// 按需创建/回收 blob URL: 不一次性为所有图片 createObjectURL, 只在使用范围内持有,
// 避免整本(尤其文件夹里上千张)图片 URL 与解码常驻内存。翻页=可见+邻页; 滚动=窗口±10。
const total = props.files.length
type PageFrame = { index: number; url: string }
const pageBuffers = shallowRef<PageFrame[][]>([[], []])
const activeBuffer = ref(0)
const bufferImages = [new Map<number, HTMLImageElement>(), new Map<number, HTMLImageElement>()]
const webtoonImages = new Map<number, HTMLImageElement>()
const cropBoxes = reactive(new Map<number, AutoCropBox>())
const preloadImages = new Map<number, { url: string; image: HTMLImageElement; ready: Promise<void> }>()
const pageLoading = ref(false)
const loadingHint = ref(false)
const pageError = ref('')
let loadingHintTimer: number | undefined
let pageGeneration = 0
let disposed = false
function holdsUrl(url: string) { return pageBuffers.value.some((pages) => pages.some((page) => page.url === url)) }
const pageSources = useImagePageUrls({
  files: () => props.files, disposed: () => disposed,
  holdsUrl, inActiveRange,
  onRelease: index => { preloadImages.delete(index); loadedPages.delete(index) },
  onClear: () => preloadImages.clear(),
})
const { urlCache, urlFor, ensurePageUrl, releaseUrl, releaseAllUrls, flushRetiredUrls } = pageSources

function activeCrop(index: number): AutoCropBox | null {
  if (!props.comic.autoCrop) return null
  const box = cropBoxes.get(index)
  return box?.cropped ? box : null
}

function croppedImgStyle(index: number): Record<string, string> | undefined {
  const crop = activeCrop(index)
  if (!crop) return undefined
  return {
    position: 'absolute',
    maxWidth: 'none',
    maxHeight: 'none',
    width: `${(crop.naturalWidth / crop.width) * 100}%`,
    height: `${(crop.naturalHeight / crop.height) * 100}%`,
    left: `${(-crop.x / crop.width) * 100}%`,
    top: `${(-crop.y / crop.height) * 100}%`,
  }
}

function getBufferImage(slot: number, index: number): HTMLImageElement | null {
  return bufferImages[slot]?.get(index) || null
}

function setWebtoonImage(page: number, el: unknown) {
  const next = (el as HTMLImageElement | null) || undefined
  if (webtoonImages.get(page) === next) return
  if (next) webtoonImages.set(page, next)
  else webtoonImages.delete(page)
}

function getWebtoonImage(index: number): HTMLImageElement | null {
  return webtoonImages.get(index) || null
}
const settings = useReadingSettings()
const translationSettings = useTranslationSettings()

// ---- 分镜引导阅读 (Guided Panel View) ----
const panelGuide = ref(false)
const panelIndex = ref(0)
const currentPanels = ref<TranslationRect[]>([])
const panelCache = new Map<string, TranslationRect[]>()
let panelAbort: AbortController | null = null
let pendingPanelTail = false

// ---- 阅读状态 ----
const {
  lib, idx, currentIndex, readMode, mode, dir, fit, rotation, spreadOffset,
  scale, webtoonScale, tx, ty, dragging,
  alignDoubleBase, emitProgress: emitCoreProgress, resetZoom, setDir, cycleFit: coreCycleFit,
  onDown, onMove, onUp, onTouchStart, onTouchMove, onTouchEnd,
} = useReaderCore({
  comic: () => props.comic,
  initialPage: () => props.initialPage,
  onProgress: (p) => emit('progress', p),
  onUiState: (state) => emit('ui-state', {
    ...state,
    panelGuide: panelGuide.value,
    panelProgress: panelGuide.value && currentPanels.value.length > 0
      ? { current: Math.min(panelIndex.value + 1, currentPanels.value.length), total: currentPanels.value.length }
      : null,
  }),
  onSwipeNext: () => next(),
  onSwipePrev: () => prev(),
  pinchInWebtoon: true,
  onWebtoonPinchEnd: () => {
    const anchor = currentIndex.value
    nextTick(() => { syncColW(); nextTick(() => alignPageToTop(anchor, jumpGeneration)) })
  },
})
idx.value = Math.min(idx.value, Math.max(0, total - 1))
currentIndex.value = idx.value
const emitProgress = () => emitCoreProgress(total)
const cycleFit = () => coreCycleFit()
// ---- 跨页大图自动合并 (opt-in, 仅双页模式) ----
const autoSpread = computed(() => props.comic.autoSpread === true)
const WIDE_RATIO = 1.35
const widePages = reactive(new Set<number>())
let spreadLayout: number[] = []
let spreadLayoutKey = ''
function rebuildSpreadLayout() {
  const key = `${total}|${spreadOffset.value}|${[...widePages].sort((a, b) => a - b).join(',')}`
  if (key === spreadLayoutKey) return
  spreadLayoutKey = key
  const layout = new Array<number>(total)
  let i = 0
  while (i < total) {
    layout[i] = i
    if (spreadOffset.value === 1 && i === 0) { i += 1; continue } // 封面单独一摊
    if (widePages.has(i)) { i += 1; continue } // 宽页独占
    if (i + 1 < total && !widePages.has(i + 1)) { layout[i + 1] = i; i += 2 }
    else i += 1
  }
  spreadLayout = layout
}
function alignDouble(index: number) {
  if (autoSpread.value) {
    rebuildSpreadLayout()
    return spreadLayout[Math.min(Math.max(0, index), total - 1)] ?? index
  }
  return alignDoubleBase(index)
}
const fitClass = computed(() => {
  if (fit.value === 'height') return 'max-h-[92vh]'
  if (fit.value === 'actual') return ''
  return 'max-h-[92vh] max-w-full' // width: contain
})
const webtoonColStyle = computed(() => {
  if (readMode.value !== 'webtoon') return {}
  return { maxWidth: Math.round(1000 * webtoonScale.value) + 'px' }
})

const visibleIdx = computed(() => {
  if (readMode.value === 'webtoon') return [idx.value]
  if (mode.value !== 'double') return [idx.value]
  if (spreadOffset.value === 1 && idx.value === 0) return [0]
  if (autoSpread.value) {
    const base = alignDouble(idx.value)
    if (widePages.has(base)) return [base] // 宽页独占一屏
    const b = base + 1
    const pair = dir.value === 'rtl' ? [b, base] : [base, b]
    return pair.filter((i) => i < total && !widePages.has(i))
  }
  const a = idx.value
  const b = idx.value + 1
  // 双页铺开方向: ltr 左页小号、右页大号(从左往右); rtl 反之(漫画从右往左)
  return dir.value === 'rtl'
    ? [b, a].filter((i) => i < total)
    : [a, b].filter((i) => i < total)
})

// ---- 轻量实时锐化 (WebGL2 单例 GPU 着色器 + Worker 兜底) ----
// 直接基于当前可见页已解码的图像渲染到轻量 Canvas, 零 PNG/Blob 重编码与零额外 Blob 缓存。
const rootEl = ref<HTMLElement | null>(null)
function ensureSharpened(_i: number) {}
function cancelSharpenWork() {}
function syncPageSharpen() {}

function clamp() {
  const max = total - (mode.value === 'double' ? Math.min(2, total) : 1)
  idx.value = Math.min(Math.max(0, idx.value), Math.max(0, max))
  if (mode.value === 'double' && total === 1) idx.value = 0
}

function syncPanelUiState() {
  emit('ui-state', {
    readMode: readMode.value,
    pageMode: mode.value,
    pageDir: dir.value,
    fit: fit.value,
    zoom: readMode.value === 'webtoon' ? webtoonScale.value : scale.value,
    panelGuide: panelGuide.value,
    panelProgress: panelGuide.value && currentPanels.value.length > 0
      ? { current: Math.min(panelIndex.value + 1, currentPanels.value.length), total: currentPanels.value.length }
      : null,
  })
}

const panelStatus = ref<'loading' | 'empty' | 'error' | ''>('')

async function loadPanelsForCurrentPage(jumpToLast = false) {
  panelAbort?.abort()
  if (!panelGuide.value || readMode.value !== 'page' || mode.value !== 'single') {
    currentPanels.value = []
    panelIndex.value = 0
    panelStatus.value = ''
    syncPanelUiState()
    return
  }
  const page = idx.value
  const cacheKey = `${page}:${dir.value}:${!!props.comic.autoCrop}`
  const cached = panelCache.get(cacheKey)
  if (cached) {
    currentPanels.value = cached
    panelIndex.value = jumpToLast && cached.length ? cached.length - 1 : 0
    panelStatus.value = cached.length ? '' : 'empty'
    syncPanelUiState()
    return
  }
  const control = new AbortController()
  panelAbort = control
  panelStatus.value = 'loading'
  try {
    const frame = await capturePage(page, control.signal)
    if (control.signal.aborted || disposed || idx.value !== page || !panelGuide.value) return
    const panels = await detectPagePanels(frame, translationSettings.ocrEndpoint, dir.value, control.signal)
    if (control.signal.aborted || disposed || idx.value !== page || !panelGuide.value) return
    panelCache.set(cacheKey, panels)
    currentPanels.value = panels
    panelIndex.value = jumpToLast && panels.length ? panels.length - 1 : 0
    panelStatus.value = panels.length ? '' : 'empty'
    syncPanelUiState()
  } catch {
    if (!control.signal.aborted) {
      currentPanels.value = []
      panelIndex.value = 0
      panelStatus.value = 'error'
      syncPanelUiState()
    }
  }
}

function togglePanelGuide() {
  panelGuide.value = !panelGuide.value
  if (panelGuide.value) {
    if (readMode.value === 'webtoon') {
      readMode.value = 'page'
      lib.setReadMode(props.comic.id, 'page')
    }
    if (mode.value === 'double') {
      mode.value = 'single'
      lib.setPageMode(props.comic.id, 'single')
    }
    resetZoom()
    void loadPanelsForCurrentPage(false)
  } else {
    panelAbort?.abort()
    currentPanels.value = []
    panelIndex.value = 0
    panelStatus.value = ''
  }
  syncPanelUiState()
}

const activePanelRect = computed<TranslationRect | null>(() => {
  if (!panelGuide.value || readMode.value !== 'page' || mode.value !== 'single' || !currentPanels.value.length) return null
  return currentPanels.value[Math.min(panelIndex.value, currentPanels.value.length - 1)] || null
})

const spreadTransformStyle = computed(() => {
  if (panelGuide.value && activePanelRect.value && scale.value === 1) return undefined
  return {
    transform: `translate(${tx.value}px, ${ty.value}px) scale(${scale.value})`,
    transition: dragging.value ? 'none' : 'transform .25s cubic-bezier(.16,1,.3,1)',
  }
})

function pageTransformStyle(pageIndex: number) {
  if (panelGuide.value && activePanelRect.value && pageIndex === idx.value && scale.value === 1) {
    const p = activePanelRect.value
    const img = bufferImages[activeBuffer.value].get(pageIndex)
    const box = rootEl.value
    if (img && box && img.clientWidth > 0 && img.clientHeight > 0 && box.clientWidth > 0 && box.clientHeight > 0) {
      const pw = img.clientWidth * p.width
      const ph = img.clientHeight * p.height
      const targetScale = Math.min(3.2, Math.max(1, Math.min((box.clientWidth * 0.88) / Math.max(1, pw), (box.clientHeight * 0.88) / Math.max(1, ph))))
      const offsetX = (0.5 - (p.x + p.width / 2)) * img.clientWidth * targetScale
      const offsetY = (0.5 - (p.y + p.height / 2)) * img.clientHeight * targetScale
      return {
        transform: `translate(${Math.round(offsetX)}px, ${Math.round(offsetY)}px) scale(${targetScale.toFixed(3)}) rotate(${rotation.value}deg)`,
        transition: 'transform .32s cubic-bezier(.16,1,.3,1)',
      }
    }
  }
  return rotation.value ? { transform: `rotate(${rotation.value}deg)` } : undefined
}

// ---- 导航(两种模式统一出口) ----
function next() {
  if (readMode.value === 'webtoon') {
    scrollEl.value?.scrollBy({ top: scrollEl.value.clientHeight * 0.9, behavior: 'smooth' })
    return
  }
  if (panelGuide.value && mode.value === 'single' && currentPanels.value.length > 0 && panelIndex.value < currentPanels.value.length - 1) {
    panelIndex.value++
    syncPanelUiState()
    return
  }
  pendingPanelTail = false
  if (mode.value === 'double') {
    if (autoSpread.value) {
      const maxShown = Math.max(...visibleIdx.value)
      if (maxShown >= total - 1) return
      idx.value = alignDouble(Math.min(maxShown + 1, total - 1))
    } else if (spreadOffset.value === 1 && idx.value === 0) {
      idx.value = Math.min(1, total - 1)
    } else {
      const lastBase = alignDouble(total - 1)
      idx.value = Math.min(idx.value + 2, lastBase)
    }
  } else {
    idx.value = Math.min(idx.value + 1, total - 1)
  }
  currentIndex.value = idx.value
  resetZoom()
  emitProgress()
  prefetch()
  gcUrls()
}
function prev() {
  if (readMode.value === 'webtoon') {
    scrollEl.value?.scrollBy({ top: -scrollEl.value.clientHeight * 0.9, behavior: 'smooth' })
    return
  }
  if (panelGuide.value && mode.value === 'single' && currentPanels.value.length > 0 && panelIndex.value > 0) {
    panelIndex.value--
    syncPanelUiState()
    return
  }
  pendingPanelTail = panelGuide.value && idx.value > 0
  if (mode.value === 'double') {
    if (autoSpread.value) {
      const minShown = Math.min(...visibleIdx.value)
      if (minShown <= 0) return
      idx.value = alignDouble(Math.max(0, minShown - 1))
    } else if (spreadOffset.value === 1 && idx.value <= 1) {
      idx.value = 0
    } else {
      idx.value = Math.max(idx.value - 2, 0)
    }
  } else {
    idx.value = Math.max(idx.value - 1, 0)
  }
  currentIndex.value = idx.value
  resetZoom()
  emitProgress()
  prefetch()
  gcUrls()
}
function goTo(n: number) {
  const i = Math.min(Math.max(0, n - 1), total - 1)
  if (readMode.value === 'webtoon') {
    void jumpToWebtoon(i, 'jump')
  } else {
    idx.value = mode.value === 'double' ? alignDouble(i) : i
    currentIndex.value = i
    resetZoom()
    emitProgress()
    gcUrls()
  }
}
function zoom(d: number) {
  if (readMode.value === 'webtoon') {
    setWebtoonZoom(d)
  } else {
    scale.value = Math.min(4, Math.max(0.4, Math.round((scale.value + d) * 10) / 10))
    if (scale.value === 1) {
      tx.value = 0
      ty.value = 0
    }
  }
}
function setMode(target: 'single' | 'double') {
  if (mode.value === target) return
  const wasLeft = idx.value
  mode.value = target
  idx.value = target === 'double' ? alignDouble(wasLeft) : wasLeft
  clamp()
  currentIndex.value = idx.value
  resetZoom()
  emitProgress()
  lib.setPageMode(props.comic.id, mode.value)
}
function toggleReadMode() {
  const nextMode = readMode.value === 'webtoon' ? 'page' : 'webtoon'
  readMode.value = nextMode
  lib.setReadMode(props.comic.id, nextMode)
  if (nextMode === 'webtoon') {
    resetZoom()
    nextTick(() => void jumpToWebtoon(currentIndex.value, 'mode-switch'))
  } else {
    jumpGeneration++
    pendingAnchor = null
    cancelSharpenWork()
    idx.value = mode.value === 'double' ? alignDouble(currentIndex.value) : pagedIndexFromWebtoon(currentIndex.value, mode.value, total)
    clamp()
    currentIndex.value = idx.value
    emitProgress()
    syncPageSharpen()
    gcUrls()
  }
}

// ---- pan (paged, zoomed) + 滑动手势 (仅触屏/笔) ----
function onImgLoad(i: number, e?: Event) {
  loadedPages.add(i)
  failedPages.delete(i)
  if (!e) return
  const img = e.target as HTMLImageElement
  recordImageSize(i, img)
}
function recordImageSize(i: number, img: HTMLImageElement) {
  if (!img.naturalWidth || !img.naturalHeight) return
  if (props.comic.autoCrop && !cropBoxes.has(i)) {
    cropBoxes.set(i, detectAutoCropBoxFromImage(img))
  }
  const crop = activeCrop(i)
  const baseW = crop ? crop.width : img.naturalWidth
  const baseH = crop ? crop.height : img.naturalHeight
  const quarterTurn = rotation.value === 90 || rotation.value === 270
  const dispW = quarterTurn ? baseH : baseW
  const dispH = quarterTurn ? baseW : baseH
  decodedBytes[i] = Math.max(1, img.naturalWidth * img.naturalHeight * 4)
  // 跨页自动合并: 记录"横向宽页"(翻页/滚动模式都记, 切模式后立即可用)
  if (autoSpread.value) {
    const wide = dispW / dispH > WIDE_RATIO
    if (wide && !widePages.has(i)) widePages.add(i)
    else if (!wide && widePages.has(i)) widePages.delete(i)
  }
  if (readMode.value === 'webtoon') {
    // 用真实宽高比更新该页稳定高度; 视口上方页面高度变化时补偿 scrollTop, 避免画面跳动
    refreshPageHeight(i, dispW, dispH, img.clientWidth)
    updateWindow(currentIndex.value)
  }
}
function onImgError(i: number) {
  failedPages.add(i)
  loadedPages.delete(i)
  if (pendingAnchor === i) pendingAnchor = null
}

function neighborPages() {
  const visible = visibleIdx.value
  const first = Math.min(...visible), last = Math.max(...visible)
  const step = mode.value === 'double' ? 2 : 1
  return Array.from({ length: step }, (_, offset) => [last + offset + 1, first - offset - 1])
    .flat().filter((page) => page >= 0 && page < total)
}
async function predecodePage(index: number) {
  const url = await ensurePageUrl(index)
  if (!url || disposed || !inActiveRange(index)) return
  let entry = preloadImages.get(index)
  if (!entry || entry.url !== url) {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.src = url
    const ready = image.decode().then(() => {
      if (preloadImages.get(index)?.image === image) recordImageSize(index, image)
    })
    entry = { url, image, ready }
    preloadImages.set(index, entry)
  }
  await entry.ready
}
// Hold decoded neighbors in a bounded window, including both pages of a spread.
function prefetch() {
  for (const page of neighborPages()) {
    void predecodePage(page).catch(() => {})
    ensureSharpened(page)
  }
}

// ---- webtoon virtual window ----
const scrollEl = ref<HTMLElement | null>(null)
const colEl = ref<HTMLElement | null>(null)
let scrollRaf = 0
let jumpGeneration = 0
let ignoreScrollUntil = 0
let pendingAnchor: number | null = null
let resizeObserver: ResizeObserver | null = null
let settleTimer: number | undefined
const WEBTOON_WINDOW_MAX = 10
const WEBTOON_WINDOW_MIN = 2
const IMAGE_MEMORY_BUDGET = 192 * 1024 * 1024
const UNKNOWN_PAGE_BYTES = 12 * 1024 * 1024
const WINDOW_SHIFT_EDGE = 3
const GAP = 4
const DEFAULT_ASPECT = 1.414
const winLo = ref(0)
const winHi = ref(0)
const aspects = ref<number[]>(new Array(total).fill(0))
const decodedBytes = new Array<number>(total).fill(0)
const colW = ref(1000)
const loadedPages = reactive(new Set<number>())
const failedPages = reactive(new Set<number>())
const renderIndices = computed(() => Array.from(
  { length: Math.max(0, winHi.value - winLo.value + 1) },
  (_, offset) => winLo.value + offset,
))

function syncColW() {
  const el = colEl.value
  const width = el ? el.clientWidth || 1000 : colW.value
  if (width === colW.value) return
  colW.value = width
  // 列宽变化 -> 每页高度整体重算, 重建前缀和树
  rebuildHeightIndex()
}
function pageHeight(i: number) {
  return Math.max(80, Math.round(colW.value * (aspects.value[i] || DEFAULT_ASPECT)))
}
// 每页高度前缀和树: 单点更新 O(log n)。窗口上方/下方占位高度改由前缀和/区间和求得,
// 取代原先每次对区间线性累加(O(n)) —— 大书(数千页)下每张图加载不再触发 O(n) 全量重算。
const heightTree = new FenwickTree(total)
const heightVersion = ref(0)
function rebuildHeightIndex() {
  const values = new Float64Array(total)
  for (let i = 0; i < total; i++) values[i] = pageHeight(i)
  heightTree.reset(values)
  heightVersion.value++
}
// 占位高度 = 页高前缀和 + 页间 GAP 数, 与逐页累加语义完全一致(仅复杂度从 O(n) 降到 O(log n))
const topSpacerHeight = computed(() => {
  void heightVersion.value
  const count = Math.min(Math.max(0, winLo.value), total)
  if (!count) return 0
  return heightTree.prefix(count) + GAP * (count - 1)
})
const bottomSpacerHeight = computed(() => {
  void heightVersion.value
  const from = Math.min(Math.max(0, winHi.value + 1), total)
  const count = total - from
  if (count <= 0) return 0
  return heightTree.range(from, total) + GAP * count
})
function pageStyle(i: number) {
  return { height: pageHeight(i) + 'px', width: '100%' }
}
function inActiveRange(i: number) {
  if (readMode.value === 'webtoon') return i >= winLo.value && i <= winHi.value
  return visibleIdx.value.includes(i) || neighborPages().includes(i)
    || pageBuffers.value.some((pages) => pages.some((page) => page.index === i))
}
function gcUrls() {
  urlCache.forEach((_, index) => {
    if (!inActiveRange(index)) releaseUrl(index)
  })
  flushRetiredUrls()
}
function ensureWindowSources() {
  const center = currentIndex.value
  const indices = renderIndices.value.slice().sort((a, b) => Math.abs(a - center) - Math.abs(b - center))
  for (const index of indices) ensurePageUrl(index).catch(() => failedPages.add(index))
}
function updateWindow(center: number) {
  let radius = WEBTOON_WINDOW_MIN
  let used = decodedBytes[center] || UNKNOWN_PAGE_BYTES
  for (let next = 1; next <= WEBTOON_WINDOW_MAX; next++) {
    const before = center - next >= 0 ? (decodedBytes[center - next] || UNKNOWN_PAGE_BYTES) : 0
    const after = center + next < total ? (decodedBytes[center + next] || UNKNOWN_PAGE_BYTES) : 0
    if (next > WEBTOON_WINDOW_MIN && used + before + after > IMAGE_MEMORY_BUDGET) break
    used += before + after
    radius = next
  }
  const { lo: nextLo, hi: nextHi } = webtoonWindow(center, total, radius)
  if (nextLo === winLo.value && nextHi === winHi.value) {
    ensureWindowSources()
    return
  }
  winLo.value = nextLo
  winHi.value = nextHi
  gcUrls()
  ensureWindowSources()
}
function setScrollTop(el: HTMLElement, top: number) {
  // Programmatic jumps must be instant. Smooth scrolling emits a long stream of
  // intermediate events that can be mistaken for user scrolling and move the
  // virtual window away from the requested page.
  ignoreScrollUntil = performance.now() + 120
  el.scrollTop = Math.max(0, top)
}
function targetElement(index: number) {
  return colEl.value?.querySelector<HTMLElement>(`[data-page-index="${index}"]`) || null
}
function alignPageToTop(index: number, generation: number) {
  if (generation !== jumpGeneration) return
  const scroller = scrollEl.value
  const page = targetElement(index)
  if (!scroller || !page) return
  const delta = page.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  setScrollTop(scroller, scroller.scrollTop + delta)
}
async function jumpToWebtoon(targetIndex: number, _reason: 'initial' | 'jump' | 'mode-switch') {
  const target = Math.min(Math.max(0, targetIndex), Math.max(0, total - 1))
  const generation = ++jumpGeneration
  pendingAnchor = target
  currentIndex.value = target
  cancelSharpenWork()
  updateWindow(target)
  emitProgress()
  await nextTick()
  syncColW()
  rebuildHeightIndex()
  alignPageToTop(target, generation)
  await ensurePageUrl(target).catch(() => {
    failedPages.add(target)
    return ''
  })
  if (generation !== jumpGeneration) return
  await nextTick()
  alignPageToTop(target, generation)
  requestAnimationFrame(() => requestAnimationFrame(() => alignPageToTop(target, generation)))
  clearTimeout(settleTimer)
  settleTimer = window.setTimeout(() => alignPageToTop(target, generation), 180)
}
function refreshPageHeight(i: number, nw: number, nh: number, _rw: number) {
  if (!nw || !nh) return
  const nextAspect = nh / nw
  if (Math.abs(nextAspect - aspects.value[i]) < 1e-4) {
    if (pendingAnchor === i) {
      alignPageToTop(i, jumpGeneration)
      pendingAnchor = null
    }
    return
  }
  const oldHeight = pageHeight(i)
  const scroller = scrollEl.value
  const oldTop = targetElement(i)?.getBoundingClientRect().top ?? 0
  aspects.value[i] = nextAspect
  // 单页高度变化 -> 前缀和树单点更新(O(log n)), 并触发占位高度重算
  heightTree.add(i, pageHeight(i) - oldHeight)
  heightVersion.value++
  nextTick(() => {
    if (!scroller) return
    if (pendingAnchor === i) {
      alignPageToTop(i, jumpGeneration)
      pendingAnchor = null
      return
    }
    // A page above the viewport changed height; preserve the current visual content.
    if (oldTop < scroller.getBoundingClientRect().top) {
      setScrollTop(scroller, scroller.scrollTop + pageHeight(i) - oldHeight)
    }
  })
}
function currentPageFromDom() {
  const scroller = scrollEl.value
  if (!scroller || total <= 0) return currentIndex.value
  // O(log N) binary search over heightTree prefix sums instead of 21x forced DOM layout queries per rAF.
  const probeY = scroller.scrollTop + 12
  let lo = 0
  let hi = total - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    // Include 4px flex gap + 8px top padding approximated per page
    const bottom = heightTree.prefix(mid + 1) + (mid + 1) * 4 + 8
    if (bottom <= probeY) lo = mid + 1
    else hi = mid
  }
  return lo
}

function onDoubleClickZoom() {
  if (readMode.value === 'webtoon') return
  if (scale.value > 1.05) {
    resetZoom()
  } else {
    scale.value = 2
  }
}
function computeWebtoonIndex() {
  const index = currentPageFromDom()
  if (index !== currentIndex.value) {
    currentIndex.value = index
    emitProgress()
  }
  if (index - winLo.value <= WINDOW_SHIFT_EDGE || winHi.value - index <= WINDOW_SHIFT_EDGE) updateWindow(index)
}
function onScroll() {
  if (readMode.value !== 'webtoon' || !scrollEl.value) return
  if (performance.now() < ignoreScrollUntil) return
  // A real user scroll cancels the outstanding jump anchor.
  pendingAnchor = null
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    computeWebtoonIndex()
  })
}
function initWebtoon() {
  jumpToWebtoon(currentIndex.value, 'initial')
}
// 滚动模式列宽缩放(替代之前的 zoom/transform 叠加, 布局级缩放滚动天然正确)
function setWebtoonZoom(d: number) {
  const anchor = currentIndex.value
  webtoonScale.value = Math.min(4, Math.max(0.4, Math.round((webtoonScale.value + d) * 10) / 10))
  nextTick(() => {
    syncColW()
    nextTick(() => alignPageToTop(anchor, jumpGeneration))
  })
}

function setBufferImage(slot: number, page: number, el: unknown) {
  const next = (el as HTMLImageElement | null) || undefined
  if (bufferImages[slot].get(page) === next) return
  if (next) bufferImages[slot].set(page, next)
  else bufferImages[slot].delete(page)
}
async function preparePageSpread() {
  const generation = ++pageGeneration
  const pages = [...visibleIdx.value]
  pageLoading.value = true
  loadingHint.value = false
  clearTimeout(loadingHintTimer)
  loadingHintTimer = window.setTimeout(() => {
    if (generation === pageGeneration && pageLoading.value) loadingHint.value = true
  }, 300)
  pageError.value = ''
  try {
    const frames = await Promise.all(pages.map(async (index) => ({ index, url: await ensurePageUrl(index) })))
    if (disposed || generation !== pageGeneration || readMode.value !== 'page') return
    if (frames.some((page) => !page.url)) throw new Error('无法读取页面，请重新打开漫画。')
    const slot = 1 - activeBuffer.value
    pageBuffers.value = pageBuffers.value.map((buffer, index) => index === slot ? frames : buffer)
    await nextTick()
    if (disposed || generation !== pageGeneration) return
    await Promise.all(frames.map(async (frame) => {
      const image = bufferImages[slot].get(frame.index)
      if (!image) throw new Error('页面尚未就绪，请稍后重试。')
      await image.decode()
      recordImageSize(frame.index, image)
      loadedPages.add(frame.index)
      failedPages.delete(frame.index)
    }))
    if (disposed || generation !== pageGeneration || readMode.value !== 'page') return
    activeBuffer.value = slot
    pageLoading.value = false
    clearTimeout(loadingHintTimer)
    await nextTick()
    if (disposed || generation !== pageGeneration) return
    pageBuffers.value = pageBuffers.value.map((buffer, index) => index === slot ? buffer : [])
    await nextTick()
    gcUrls()
  } catch (cause) {
    if (!disposed && generation === pageGeneration) {
      pageError.value = cause instanceof Error ? cause.message : '此页加载失败，请重新打开漫画。'
      pageLoading.value = false
      clearTimeout(loadingHintTimer)
      pageBuffers.value = pageBuffers.value.map((buffer, index) => index === activeBuffer.value ? buffer : [])
      await nextTick()
      gcUrls()
    }
  }
}
function ensurePageModeSources() {
  if (readMode.value !== 'page') return
  void preparePageSpread()
  prefetch()
  gcUrls()
}

onMounted(() => {
  emitProgress()
  if (readMode.value === 'webtoon') {
    void initWebtoon()
    if (colEl.value && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (readMode.value !== 'webtoon') return
        // 缩放/改窗宽导致整体重排: 把"视口顶附近页"钉在原位, 避免跳转
        const anchor = currentIndex.value
        syncColW()
        nextTick(() => alignPageToTop(anchor, jumpGeneration))
      })
      resizeObserver.observe(colEl.value)
    }
  } else {
    ensurePageModeSources()
    syncPageSharpen()
  }
})
onBeforeUnmount(() => {
  disposed = true
  pageGeneration++
  clearTimeout(loadingHintTimer)
  pageBuffers.value = [[], []]
  webtoonImages.clear()
  cropBoxes.clear()
  panelAbort?.abort()
  jumpGeneration++
  cancelAnimationFrame(scrollRaf)
  clearTimeout(settleTimer)
  resizeObserver?.disconnect()
  cancelSharpenWork()
  releaseAllUrls()
})
watch(mode, clamp)
watch(() => props.comic.spreadOffset, () => {
  if (mode.value === 'double' && readMode.value === 'page') {
    idx.value = alignDouble(currentIndex.value)
    currentIndex.value = idx.value
    ensurePageModeSources()
  }
})
// 开关"跨页自动合并"时重新对齐当前摊(宽页独占/恢复配对)
watch(() => props.comic.autoSpread, () => {
  if (mode.value === 'double' && readMode.value === 'page') {
    idx.value = alignDouble(currentIndex.value)
    currentIndex.value = idx.value
    ensurePageModeSources()
  }
})
watch(() => props.comic.autoCrop, () => {
  panelCache.clear()
  // Pure coordinate cropping: re-measure already mounted images in-place without invalidating URLs or re-decoding.
  if (readMode.value === 'webtoon') {
    for (const [index, img] of webtoonImages) recordImageSize(index, img)
  } else {
    for (const [index, img] of bufferImages[activeBuffer.value]) recordImageSize(index, img)
    if (panelGuide.value) void loadPanelsForCurrentPage(false)
  }
})
watch([visibleIdx, readMode], () => {
  if (readMode.value === 'webtoon') {
    pageGeneration++
    clearTimeout(loadingHintTimer)
    pageBuffers.value = [[], []]
    if (panelGuide.value) { panelGuide.value = false; currentPanels.value = []; syncPanelUiState() }
    nextTick(gcUrls)
  } else {
    ensurePageModeSources()
    if (panelGuide.value) {
      const tail = pendingPanelTail
      pendingPanelTail = false
      void loadPanelsForCurrentPage(tail)
    }
  }
})
watch([mode, dir], () => {
  if (panelGuide.value && mode.value !== 'single') {
    panelGuide.value = false
    currentPanels.value = []
    syncPanelUiState()
  } else if (panelGuide.value) {
    void loadPanelsForCurrentPage(false)
  }
})
onBeforeUnmount(() => {
  clearLoupe()
})

async function capturePage(pageIndex: number, signal: AbortSignal, region?: TranslationRect) {
  throwIfAborted(signal)
  const url = await ensurePageUrl(pageIndex)
  throwIfAborted(signal)
  if (!url) throw new Error('页面尚未就绪，请稍后重试。')
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('无法读取此页图像，请重新打开漫画。')
  const blob = await response.blob()
  throwIfAborted(signal)
  if (!props.comic.autoCrop) return frameFromBlob(blob, signal, region)
  const bitmap = await createImageBitmap(blob)
  try {
    throwIfAborted(signal)
    let box = cropBoxes.get(pageIndex)
    if (!box) {
      box = detectAutoCropBoxFromSource(bitmap, bitmap.width, bitmap.height)
      cropBoxes.set(pageIndex, box)
    }
    if (!box.cropped) return encodeTranslationFrame(bitmap, bitmap.width, bitmap.height, region)
    const sub = normalizeRect(region || { x: 0, y: 0, width: 1, height: 1 })
    const mapped: TranslationRect = {
      x: (box.x + sub.x * box.width) / box.naturalWidth,
      y: (box.y + sub.y * box.height) / box.naturalHeight,
      width: (sub.width * box.width) / box.naturalWidth,
      height: (sub.height * box.height) / box.naturalHeight,
    }
    return encodeTranslationFrame(bitmap, bitmap.width, bitmap.height, mapped)
  } finally {
    bitmap.close()
  }
}
const loupe = ref<{ src: string; left: number; top: number; bgW: number; bgH: number; bgX: number; bgY: number } | null>(null)
const LOUPE_SIZE = 220
let loupeRaf = 0
let loupePoint = { x: 0, y: 0 }

function findLoupeImage(clientX: number, clientY: number): HTMLImageElement | null {
  const root = rootEl.value
  if (!root) return null
  const selector = readMode.value === 'webtoon'
    ? '.webtoon-page img'
    : '[data-page-buffer][data-active="true"] img'
  const imgs = Array.from(root.querySelectorAll<HTMLImageElement>(selector))
  for (let idx = imgs.length - 1; idx >= 0; idx--) {
    const img = imgs[idx]!
    if (!img.complete || !img.naturalWidth || !img.currentSrc) continue
    const frameRect = (img.closest('[data-page-index]') || img).getBoundingClientRect()
    if (clientX < frameRect.left || clientX > frameRect.right || clientY < frameRect.top || clientY > frameRect.bottom) {
      continue
    }
    const rect = img.getBoundingClientRect()
    if (!rect.width || !rect.height) continue
    if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
      return img
    }
  }
  return null
}

function flushLoupe() {
  loupeRaf = 0
  if (!props.loupeActive) { loupe.value = null; return }
  const { x: clientX, y: clientY } = loupePoint
  const img = findLoupeImage(clientX, clientY)
  if (!img) { loupe.value = null; return }
  const rect = img.getBoundingClientRect()
  const zoom = settings.loupeZoom || 2.2
  const relX = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
  const relY = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height))
  const bgW = rect.width * zoom
  const bgH = rect.height * zoom
  const bgX = LOUPE_SIZE / 2 - relX * bgW
  const bgY = LOUPE_SIZE / 2 - relY * bgH
  const vw = window.innerWidth || 1200
  const vh = window.innerHeight || 800
  const left = Math.min(vw - LOUPE_SIZE - 12, Math.max(12, clientX - LOUPE_SIZE / 2))
  const top = Math.min(vh - LOUPE_SIZE - 12, Math.max(12, clientY - LOUPE_SIZE / 2))
  loupe.value = { src: img.currentSrc, left, top, bgW, bgH, bgX, bgY }
}

function updateLoupe(event: PointerEvent) {
  if (!props.loupeActive) {
    if (loupe.value) clearLoupe()
    return
  }
  loupePoint = { x: event.clientX, y: event.clientY }
  if (!loupeRaf) loupeRaf = requestAnimationFrame(flushLoupe)
}

function clearLoupe() {
  if (loupeRaf) { cancelAnimationFrame(loupeRaf); loupeRaf = 0 }
  loupe.value = null
}
watch(() => props.loupeActive, (active) => { if (!active) clearLoupe() })
function visiblePages() {
  if (readMode.value !== 'webtoon') return [...visibleIdx.value]
  return [currentIndex.value]
}
defineExpose({ next, prev, goTo, zoom, toggleReadMode, setMode, setDir, cycleFit, togglePanelGuide, capturePage, visiblePages })
</script>

<template>
  <div
    ref="rootEl"
    class="relative h-full w-full overflow-hidden bg-[color:var(--stage)]"
    @pointermove="updateLoupe"
    @pointerleave="clearLoupe"
    @touchstart.passive="onTouchStart"
    @touchmove="onTouchMove"
    @touchend.passive="onTouchEnd"
    @touchcancel.passive="onTouchEnd"
  >
    <!-- 翻页模式 (单页 / 双页) -->
    <div
      v-if="readMode !== 'webtoon'"
      class="relative h-full w-full overflow-hidden"
      :aria-busy="pageLoading"
    >
      <div
        v-for="(buffer, slot) in pageBuffers"
        :key="slot"
        :data-page-buffer="slot"
        :data-active="slot === activeBuffer"
        :aria-hidden="slot !== activeBuffer"
        class="grid h-full w-full place-items-center p-4"
        :class="slot === activeBuffer ? 'relative' : 'absolute inset-0 invisible pointer-events-none'"
      >
      <div
        class="flex max-h-full max-w-full items-center justify-center gap-1 select-none"
        :class="dragging ? 'cursor-grabbing' : (scale > 1 || fit === 'actual') ? 'cursor-grab' : ''"
        :style="[spreadTransformStyle, stageFilter ? { filter: stageFilter } : undefined]"
        @dblclick="onDoubleClickZoom"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointerleave="onUp"
      >
        <!-- Keep the previous spread mounted until every incoming image is decoded. -->
        <div
          v-for="page in buffer"
          :key="`${page.index}:${page.url}`"
          :data-page-index="page.index"
          class="relative overflow-hidden border border-white/10 shadow-2xl"
          :style="pageTransformStyle(page.index)"
        >
          <svg
            v-if="activeCrop(page.index)"
            :width="activeCrop(page.index)!.width"
            :height="activeCrop(page.index)!.height"
            :viewBox="`0 0 ${activeCrop(page.index)!.width} ${activeCrop(page.index)!.height}`"
            :class="`${fitClass} pointer-events-none block select-none opacity-0`"
            aria-hidden="true"
          />
          <img
            :ref="(el: any) => setBufferImage(slot, page.index, el)"
            :src="page.url"
            crossorigin="anonymous"
            decoding="async"
            @load="onImgLoad(page.index, $event)"
            @error="onImgError(page.index)"
            :class="activeCrop(page.index) ? 'block select-none' : `${fitClass} block`"
            :style="croppedImgStyle(page.index)"
            draggable="false"
            alt=""
          />
          <SharpenCanvas
            v-if="slot === activeBuffer && settings.sharpen && loadedPages.has(page.index)"
            :image="getBufferImage(slot, page.index)"
            :crop="activeCrop(page.index)"
            :radius="settings.sharpenRadius"
            :strength="settings.sharpenStrength"
            :threshold="settings.sharpenThreshold"
            class="pointer-events-none absolute inset-0 block h-full w-full sharpen-fade"
          />
          <TranslationLayer v-if="slot === activeBuffer && !pageLoading && visibleIdx.includes(page.index)" :page-index="page.index" :state="translation" :rotation="rotation" @select="emit('translation-select', $event)" @region="emit('translation-region', $event)" @typeset-move="emit('translation-typeset-move', $event)" @block-delete="emit('translation-block-delete', $event)" @block-edit-done="emit('translation-block-edit-done')" />
          <div
            v-if="slot === activeBuffer && activePanelRect && page.index === idx"
            aria-hidden="true"
            class="pointer-events-none absolute rounded-sm border-2 border-[color:var(--accent)]/75 shadow-[0_0_0_9999px_rgba(0,0,0,0.42)] transition-all duration-300"
            :style="{
              left: `${activePanelRect.x * 100}%`,
              top: `${activePanelRect.y * 100}%`,
              width: `${activePanelRect.width * 100}%`,
              height: `${activePanelRect.height * 100}%`,
            }"
          />
        </div>
      </div>
      </div>
      <div v-if="pageLoading && !pageBuffers[activeBuffer]?.length" class="absolute inset-0 grid place-items-center text-sm text-[color:var(--stage-text-dim)]" role="status">正在加载页面…</div>
      <div v-else-if="pageLoading && loadingHint" class="pointer-events-none absolute bottom-20 left-1/2 z-10 -translate-x-1/2 rounded-lg border border-[color:var(--line)] bg-[color:var(--surface-1)] px-3 py-2 text-sm text-[color:var(--text)] shadow-md" role="status">正在加载页面…</div>
      <div v-if="panelGuide && panelStatus" class="pointer-events-none absolute bottom-20 left-1/2 z-10 -translate-x-1/2 rounded-lg border border-[color:var(--line)] bg-[color:var(--surface-1)] px-3 py-1.5 text-xs text-[color:var(--text)] shadow-md" :role="panelStatus === 'error' ? 'alert' : 'status'">
        {{ panelStatus === 'loading' ? '正在识别当前页分镜…' : panelStatus === 'empty' ? '当前页未检测到分镜，已按整页显示' : '分镜识别失败，请检查本地 OCR 服务是否已启动' }}
      </div>
      <div v-if="pageError" class="absolute inset-x-4 bottom-20 z-10 rounded-lg border border-[color:var(--danger)]/35 bg-[color:var(--surface-1)] p-3 text-center text-sm text-[color:var(--danger)] shadow-md" role="alert">{{ pageError }}</div>
    </div>

    <!-- Webtoon 滚动模式: 滑动窗口, 仅渲染当前页±10的 img, 其余用占位维持滚动 -->
    <div
      v-else
      ref="scrollEl"
      class="webtoon-scroll h-full w-full"
      @scroll="onScroll"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointerleave="onUp"
    >
      <!-- #5: 滚动模式支持缩放(列宽布局级缩放, 滚动天然正确) -->
      <div
        ref="colEl"
        class="mx-auto flex flex-col items-center gap-1 px-2 py-2"
        :style="webtoonColStyle"
      >
        <div aria-hidden="true" class="shrink-0" :style="{ height: `${topSpacerHeight}px` }" />
        <div
          v-for="i in renderIndices"
          :key="i"
          :data-page-index="i"
          class="webtoon-page relative shrink-0 overflow-hidden"
          :style="pageStyle(i)"
        >
          <div
            v-if="!urlFor(i) && !failedPages.has(i)"
            class="absolute inset-0 animate-pulse bg-white/5"
            aria-label="页面加载中"
          />
          <div
            v-else-if="failedPages.has(i)"
            class="absolute inset-0 grid place-items-center text-sm text-[color:var(--stage-text-dim)]"
            role="status"
          >
            此页加载失败
          </div>
          <div v-else class="relative h-full w-full overflow-hidden border border-white/10 shadow-lg" :style="[stageFilter ? { filter: stageFilter } : undefined, { transform: `rotate(${rotation}deg)` }]">
          <img
            :ref="(el: any) => setWebtoonImage(i, el)"
            :src="urlFor(i)"
            crossorigin="anonymous"
            decoding="async"
            :class="activeCrop(i) ? 'webtoon-img block select-none' : 'webtoon-img h-full w-full object-contain'"
            :style="croppedImgStyle(i)"
            @load="onImgLoad(i, $event)"
            @error="onImgError(i)"
            draggable="false"
            alt=""
          />
          <SharpenCanvas
            v-if="settings.sharpen && loadedPages.has(i) && Math.abs(i - currentIndex) <= 1"
            :image="getWebtoonImage(i)"
            :crop="activeCrop(i)"
            :radius="settings.sharpenRadius"
            :strength="settings.sharpenStrength"
            :threshold="settings.sharpenThreshold"
            class="webtoon-img pointer-events-none absolute inset-0 h-full w-full object-contain sharpen-fade"
          />
          <TranslationLayer v-if="loadedPages.has(i)" :page-index="i" :state="translation" :rotation="rotation" @select="emit('translation-select', $event)" @region="emit('translation-region', $event)" @typeset-move="emit('translation-typeset-move', $event)" @block-delete="emit('translation-block-delete', $event)" @block-edit-done="emit('translation-block-edit-done')" />
          </div>
        </div>
        <div aria-hidden="true" class="shrink-0" :style="{ height: `${bottomSpacerHeight}px` }" />
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="loupeActive && loupe"
        aria-hidden="true"
        class="reader-loupe pointer-events-none fixed z-50 rounded-full border-2 border-white/85 ring-1 ring-black/45 shadow-2xl"
        :style="{
          width: `${LOUPE_SIZE}px`,
          height: `${LOUPE_SIZE}px`,
          left: `${loupe.left}px`,
          top: `${loupe.top}px`,
          filter: stageFilter,
          backgroundImage: `url(&quot;${loupe.src}&quot;)`,
          backgroundRepeat: 'no-repeat',
          backgroundSize: `${loupe.bgW}px ${loupe.bgH}px`,
          backgroundPosition: `${loupe.bgX}px ${loupe.bgY}px`,
        }"
      />
    </Teleport>
  </div>
</template>
