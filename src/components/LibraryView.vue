<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { useLibrary, tagLabel, seriesOf, chapterNum } from '../stores/library'
import type { Comic, Bookmark, ImportResult } from '../types'
import ComicCard from './ComicCard.vue'
import { useTranslationJobs } from '../stores/translationJobs'
import LibrarySidebar from './LibrarySidebar.vue'
import SeriesCard from './SeriesCard.vue'
import { useOverlayFocus } from '../composables/useOverlayFocus'
import Icon from './Icon.vue'
import UiSelect from './ui/UiSelect.vue'
import UiDropdownMenu, { type DropdownMenuEntry } from './ui/UiDropdownMenu.vue'
import { useToast } from '../composables/useToast'

const toast = useToast()
const sortOptions = [
  { value: 'recent', label: '最近阅读' },
  { value: 'imported', label: '最近导入' },
  { value: 'title', label: '标题' },
  { value: 'progress', label: '进度' },
  { value: 'series', label: '系列顺序' },
]
const densityOptions = [
  { value: 'compact', label: '紧凑网格' },
  { value: 'normal', label: '标准网格' },
  { value: 'large', label: '大图画廊' },
  { value: 'list', label: '列表视图' },
]
const GRID_DENSITY_KEY = 'mangareader.gridDensity'
const gridDensity = ref<'compact' | 'normal' | 'large' | 'list'>((() => {
  try {
    const saved = localStorage.getItem(GRID_DENSITY_KEY)
    if (saved === 'compact' || saved === 'normal' || saved === 'large' || saved === 'list') return saved
  } catch { /* ignore */ }
  return 'normal'
})())
watch(gridDensity, (v) => { try { localStorage.setItem(GRID_DENSITY_KEY, v) } catch { /* ignore */ } })
const gridStyle = computed(() => {
  const min = gridDensity.value === 'compact' ? '124px' : gridDensity.value === 'large' ? '188px' : '152px'
  return { '--grid-card-min': min }
})

function seriesProgressPct(comics: Comic[]): number {
  let readPages = 0
  let totalPages = 0
  for (const c of comics) {
    if (c.totalPages && c.totalPages > 0) {
      totalPages += c.totalPages
      if (c.lastReadAt > 0) readPages += Math.min(c.totalPages, Math.max(0, c.lastPosition))
    }
  }
  return totalPages > 0 ? Math.min(100, Math.round((readPages / totalPages) * 100)) : 0
}

async function revealComicSource(comic: Comic) {
  const target = comic.source.path || comic.source.rootPath
  if (!target || !nativeSupported) return
  try {
    await invoke('reveal_in_explorer', { path: target })
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '无法在资源管理器中定位该来源')
  }
}

async function enqueueSelectedTranslation() {
  const targets = lib.comics.filter((c) => selected.value.has(c.id))
  if (!targets.length) return
  const res = await translationJobs.enqueueSeries(targets)
  if (res.error) toast.error(res.error)
  else if (res.queued > 0) {
    toast.success(`已将 ${res.queued} 本漫画加入后台翻译队列`)
    clearSelection()
  } else {
    toast.info('所选漫画均已在翻译队列中或页数未知')
  }
}
const editMetaSourceOptions = [
  { value: 'bangumi', label: 'Bangumi' },
  { value: 'anilist', label: 'AniList' },
]
const seriesPickValue = ref('')
import { focusFirst, trapFocus } from '../utils/focus'
import { alertDialog, confirmDialog, useDialogState } from '../composables/useDialog'
import { nativeAvailable, type NativeBookCandidate } from '../services/nativeFiles'
import { clearNativeReaderCache, getNativeCacheStats, listenNativeSourceChanges, unwatchNativeLibraryRoot, watchNativeLibraryRoot, writeNativeComicInfo, type NativeCacheStats } from '../services/nativeReader'
import { fetchMetadataCover, searchMangaMetadata, type MetadataCandidate, type MetadataSource } from '../services/metadata'
import { useLibraryPrefs } from '../stores/libraryPrefs'
import { cancelBackgroundScraping, coverQueueState, scrapeSeriesCoversInBackground } from '../services/coverQueue'
const SeriesDetailDialog = defineAsyncComponent(() => import('./SeriesDetailDialog.vue').then(m => m.default))
const CommandPalette = defineAsyncComponent(() => import('./CommandPalette.vue').then(m => m.default))
const OrganizeLibraryDialog = defineAsyncComponent(() => import('./OrganizeLibraryDialog.vue').then(m => m.default))
defineOptions({ name: 'LibraryView' })
import { pickNativeDirectory } from '../services/nativeFiles'
import { sourceIssueLabel } from '../utils/library'

const lib = useLibrary()
const libPrefs = useLibraryPrefs()
const organizeOpen = ref(false)
const groupingModeOptions = [
  { value: 'smart', label: '智能识别（优先父文件夹）' },
  { value: 'folder', label: '优先父文件夹' },
  { value: 'title', label: '仅按文件名' },
]
const coverStrategyOptions = [
  { value: 'lazy', label: '按需懒提取各话封面（推荐）' },
  { value: 'series-only', label: '仅用系列封面（极速零解压）' },
]

async function regroupLibraryByParent() {
  const count = await lib.regroupByParentFolder()
  if (count > 0) toast.success(`已按父文件夹重新归类 ${count} 本书目`)
  else toast.info('当前书目合集归类已是最新')
}

async function scrapeMissingSeriesCovers() {
  if (!nativeSupported) return
  if (coverQueueState.scraping) {
    toast.info('后台合集封面刮削正在进行中')
    return
  }
  const missing = seriesGroups.value.filter((g) => g.comics.some((c) => !c.coverRev && !c.cover))
  if (!missing.length) {
    toast.info('所有合集均已有封面')
    return
  }
  toast.info(`开始后台刮削 ${missing.length} 个合集封面…`)
  const res = await scrapeSeriesCoversInBackground(missing, { fallbackToLocal: true })
  if (res.matched > 0) toast.success(`合集刮削完成：成功匹配 ${res.matched} / ${res.total} 个合集`)
  else toast.info('在线刮削未命中高置信度结果，已自动回退本地封面提取')
}
const libraryScroller = ref<HTMLElement>()
let savedScrollTop = 0
onDeactivated(() => {
  savedScrollTop = libraryScroller.value?.scrollTop || 0
  lib.trimCoverPrefetch()
})
onActivated(() => {
  if (libraryScroller.value && savedScrollTop > 0) libraryScroller.value.scrollTop = savedScrollTop
})
const searchInput = ref(lib.query)
let searchDebounceTimer: number | undefined
watch(() => lib.query, (val) => {
  if (val !== searchInput.value) searchInput.value = val
})
function onSearchInput(event: Event) {
  const val = (event.target as HTMLInputElement).value
  searchInput.value = val
  window.clearTimeout(searchDebounceTimer)
  if (lib.comics.length <= 200) {
    lib.query = val
    return
  }
  searchDebounceTimer = window.setTimeout(() => {
    lib.query = val
  }, 150)
}
const hasFilters = computed(() => !!lib.query || !!searchInput.value || lib.activeTag !== null || lib.shelfFilter !== 'all')
function clearFilters() {
  window.clearTimeout(searchDebounceTimer)
  searchInput.value = ''
  lib.query = ''
  lib.activeTag = null
  lib.shelfFilter = 'all'
}
const translationJobs = useTranslationJobs()
const fsaSupported = typeof (window as any).showDirectoryPicker === 'function'
const nativeSupported = nativeAvailable()
const importing = ref(false)
const folderInput = ref<HTMLInputElement>()
const fileInput = ref<HTMLInputElement>()
const relinkFolderInput = ref<HTMLInputElement>()
const relinkFileInput = ref<HTMLInputElement>()
const relinkId = ref<string>()
const batchInput = ref<HTMLInputElement>()
const importError = ref('')
const importReport = ref<ImportResult | null>(null)
const restoreInput = ref<HTMLInputElement>()
const dragActive = ref(false)
let dragDepth = 0
function onDragEnter(event: DragEvent) {
  if (!event.dataTransfer?.types?.includes('Files')) return
  dragDepth++
  dragActive.value = true
}
function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) dragActive.value = false
}
function resetDrag() {
  dragDepth = 0
  dragActive.value = false
}
const healthOpen = ref(false)
const cacheStats = ref<NativeCacheStats>({ bytes: 0, files: 0, limitBytes: 0 })
function loadWatchedRoots(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem('mangareader.watchedRoots') || '[]')
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
  } catch {
    return []
  }
}
const watchedRoots = ref<string[]>(loadWatchedRoots())
let stopSourceListener: (() => void) | undefined
let sourceChangeTimer = 0
const pendingSourceChanges = new Map<string, Set<string>>()

const sourceIssues = computed(() => lib.comics.filter((comic) => comic.source.status && comic.source.status !== 'available'))
const formatBytes = (bytes: number) => bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KB` : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`
async function refreshCacheStats() { cacheStats.value = await getNativeCacheStats() }
async function openHealthCenter() { healthOpen.value = true; await refreshCacheStats() }
async function addWatchedRoot() {
  const path = await pickNativeDirectory()
  if (!path || watchedRoots.value.includes(path)) return
  await watchNativeLibraryRoot(path)
  watchedRoots.value = [...watchedRoots.value, path]
  localStorage.setItem('mangareader.watchedRoots', JSON.stringify(watchedRoots.value))
}
async function removeWatchedRoot(path: string) {
  await unwatchNativeLibraryRoot(path)
  watchedRoots.value = watchedRoots.value.filter((item) => item !== path)
  localStorage.setItem('mangareader.watchedRoots', JSON.stringify(watchedRoots.value))
}
async function clearCache() {
  if (!(await confirmDialog('清理阅读缓存？原文件与阅读进度不会受影响。'))) return
  await clearNativeReaderCache()
  await refreshCacheStats()
}
async function scanWatchedRoots() {
  if (!watchedRoots.value.length) return
  importing.value = true
  try {
    const combined: ImportResult = { added: [], skipped: [], failed: [], durability: 'permanent' }
    for (const root of watchedRoots.value) {
      const result = await lib.importNativeRoot(root)
      combined.added.push(...result.added)
      combined.skipped.push(...result.skipped)
      combined.failed.push(...result.failed)
    }
    if (combined.failed.length && !combined.added.length) combined.durability = 'failed'
    acceptImportResult(combined)
  } finally {
    importing.value = false
  }
}
async function rescanChangedSources() {
  const targets = sourceIssues.value.filter((comic) => comic.source.type === 'native-dir')
  if (!targets.length) return
  const changes: { id: string; candidate: NativeBookCandidate; added: number; removed: number }[] = []
  for (const comic of targets) {
    try {
      const preview = await lib.previewNativeRescan(comic.id)
      if (preview.added.length || preview.removed.length) changes.push({ id: comic.id, candidate: preview.candidate, added: preview.added.length, removed: preview.removed.length })
    } catch { /* keep unresolved sources in the list */ }
  }
  if (!changes.length) { await alertDialog('没有可自动应用的目录变更。'); return }
  const added = changes.reduce((sum, item) => sum + item.added, 0)
  const removed = changes.reduce((sum, item) => sum + item.removed, 0)
  if (!(await confirmDialog(`将更新 ${changes.length} 本目录漫画：新增 ${added} 页、移除 ${removed} 页。是否应用？`))) return
  for (const change of changes) await lib.applyNativeRescan(change.id, change.candidate)
}

onMounted(async () => {
  if (!nativeSupported) return
  for (const root of watchedRoots.value) await watchNativeLibraryRoot(root).catch(() => undefined)
  stopSourceListener = await listenNativeSourceChanges((change) => {
    const paths = pendingSourceChanges.get(change.root) || new Set<string>()
    change.paths.forEach((path) => paths.add(path))
    pendingSourceChanges.set(change.root, paths)
    clearTimeout(sourceChangeTimer)
    sourceChangeTimer = window.setTimeout(() => {
      for (const [root, changedPaths] of pendingSourceChanges) void lib.markSourcesChanged(root, [...changedPaths])
      pendingSourceChanges.clear()
    }, 650)
  })
})
onBeforeUnmount(() => {
  window.clearTimeout(searchDebounceTimer)
  stopSourceListener?.()
  clearTimeout(sourceChangeTimer)
  if (nativeSupported) {
    for (const root of watchedRoots.value) void unwatchNativeLibraryRoot(root).catch(() => undefined)
  }
})

const emit = defineEmits<{ (e: 'open', c: Comic, page?: number): void }>()

// ---- selection / batch delete / clear shelf ----
const selecting = ref(false)
const selected = ref<Set<string>>(new Set())
const lastSelectedId = ref<string | null>(null)
const multiChapterSeries = computed(() => seriesGroups.value.filter((g) => g.count > 1))

const seriesPickOptions = computed(() => [
  { value: '', label: '按合集勾选…' },
  ...multiChapterSeries.value.map((g) => ({
    value: g.series,
    label: `${g.comics.every((c) => selected.value.has(c.id)) ? '✓ ' : ''}${g.series}（${g.count} 话）`,
  })),
])

function toggleSeriesSelection(name: string) {
  seriesPickValue.value = ''
  if (!name) return
  const group = multiChapterSeries.value.find((g) => g.series === name)
  if (!group) return
  const s = new Set(selected.value)
  const allSelected = group.comics.every((c) => s.has(c.id))
  for (const c of group.comics) {
    if (allSelected) s.delete(c.id)
    else s.add(c.id)
  }
  selected.value = s
}

function toggleSelect(id: string, shiftKey = false) {
  const s = new Set(selected.value)
  if (shiftKey && lastSelectedId.value && lastSelectedId.value !== id) {
    const ids = lib.filtered.map((c) => c.id)
    const from = ids.indexOf(lastSelectedId.value)
    const to = ids.indexOf(id)
    if (from >= 0 && to >= 0) {
      const [lo, hi] = from < to ? [from, to] : [to, from]
      for (let i = lo; i <= hi; i++) s.add(ids[i]!)
      selected.value = s
      lastSelectedId.value = id
      return
    }
  }
  s.has(id) ? s.delete(id) : s.add(id)
  lastSelectedId.value = id
  selected.value = s
}
function selectAll() {
  const s = new Set(selected.value)
  lib.filtered.forEach((c) => s.add(c.id))
  selected.value = s
}
function clearSelection() {
  selected.value = new Set()
  selecting.value = false
}
async function deleteSelected() {
  const ids = [...selected.value]
  if (!ids.length) return
  if (!(await confirmDialog({ title: '删除选中漫画', message: `确定删除选中的 ${ids.length} 本漫画？阅读进度会一并删除，且不可撤销。`, confirmText: '删除', danger: true }))) return
  await lib.removeComics(ids)
  selected.value = new Set()
  selecting.value = false
}
async function clearShelf() {
  if (!lib.comics.length) return
  if (!(await confirmDialog({ title: '清空书架', message: '确定清空整个书架？所有漫画与阅读进度都会被删除，且不可撤销。', confirmText: '清空', danger: true }))) return
  await lib.clearAll()
  selected.value = new Set()
  selecting.value = false
}
async function confirmRemove(id: string) {
  if (!(await confirmDialog({ title: '删除漫画', message: '确定删除这本漫画？阅读进度会一并删除，且不可撤销。', confirmText: '删除', danger: true }))) return
  await lib.removeComic(id)
}
async function confirmRemoveSeries(series: string, comics: Comic[]) {
  if (!comics.length) return
  const scope = hasFilters.value ? `当前筛选下“${series}”中的 ${comics.length} 话` : `“${series}”合集的全部 ${comics.length} 话`
  if (!(await confirmDialog({
    title: '删除合集',
    message: `确定将${scope}移出书架？所有章节的阅读进度与翻译缓存都会一并删除，且不可撤销。`,
    confirmText: '删除合集',
    danger: true,
  }))) return
  await lib.removeComics(comics.map((c) => c.id))
  if (expanded.value.has(series)) {
    const next = new Set(expanded.value)
    next.delete(series)
    expanded.value = next
  }
  if (seriesDetailOpen.value && seriesDetailName.value === series) seriesDetailOpen.value = false
}
async function deleteSeriesSources(series: string, comics: Comic[]) {
  const nativeComics = comics.filter((c) => c.source.type === 'native-dir' || c.source.type === 'native-file')
  if (!nativeComics.length) return
  const partialNote = nativeComics.length < comics.length ? `（其余 ${comics.length - nativeComics.length} 话非本机来源，将保留在书架）` : ''
  if (!(await confirmDialog({
    title: '永久删除合集源文件',
    message: `这会永久删除“${series}”中 ${nativeComics.length} 话的原文件${partialNote}，且无法从书架恢复。\n\n确定继续？`,
    confirmText: '继续',
    danger: true,
  }))) return
  if (!(await confirmDialog({
    title: '最后确认',
    message: `永久删除“${series}”的 ${nativeComics.length} 话源文件并移出书架？此操作不可撤销。`,
    confirmText: '永久删除',
    danger: true,
  }))) return
  const failed: string[] = []
  for (const comic of nativeComics) {
    try {
      await lib.deleteSourceFiles(comic.id)
    } catch {
      failed.push(comic.title)
    }
  }
  if (failed.length) {
    importError.value = `有 ${failed.length} 话源文件删除失败，已保留在书架中。`
  }
  if (!seriesGroups.value.some((g) => g.series === series)) {
    if (expanded.value.has(series)) {
      const next = new Set(expanded.value)
      next.delete(series)
      expanded.value = next
    }
    if (seriesDetailOpen.value && seriesDetailName.value === series) seriesDetailOpen.value = false
  }
}
async function confirmReset(id: string) {
  if (!(await confirmDialog({ title: '重置进度', message: '将这本漫画的阅读进度重置为未读？书签会保留。', confirmText: '重置' }))) return
  await lib.resetProgress(id)
}
async function rescanComic(id: string) {
  try {
    const preview = await lib.previewNativeRescan(id)
    if (!preview.added.length && !preview.removed.length) {
      await alertDialog('扫描完成，目录内容没有变化。')
      return
    }
    if (!(await confirmDialog(`检测到新增 ${preview.added.length} 页、移除 ${preview.removed.length} 页。是否应用这些变更？`))) return
    await lib.applyNativeRescan(id, preview.candidate)
  } catch (error: any) {
    importError.value = error?.message || '重新扫描失败。'
  }
}
async function relinkComic(id: string) {
  const comic = lib.comics.find((item) => item.id === id)
  if (!comic) return
  if (comic.source.type === 'input' || comic.source.type === 'web-cache') {
    relinkId.value = id
    if (comic.format === 'images' && comic.source.filePaths?.some((path) => path.includes('/'))) relinkFolderInput.value?.click()
    else relinkFileInput.value?.click()
    return
  }
  if (comic.source.type === 'fsa-dir' || comic.source.type === 'fsa-file') {
    healthOpen.value = false
    emit('open', comic)
    return
  }
  try {
    if (await lib.relinkSource(id)) await alertDialog('已重新关联原文件。')
  } catch (error: any) {
    importError.value = error?.message || '重新关联失败。'
  }
}
async function onRelinkSelection(event: Event) {
  const input = event.target as HTMLInputElement
  if (!input.files?.length || !relinkId.value) return
  importing.value = true
  try {
    acceptImportResult(await lib.relinkBrowserFiles(relinkId.value, input.files))
    healthOpen.value = false
  } catch (error: any) {
    importError.value = error?.message || '重新导入失败，请选择原来的目录或文件。'
  } finally {
    importing.value = false
    input.value = ''
    relinkId.value = undefined
  }
}
async function deleteSource(comic: Comic) {
  const location = comic.source.type === 'native-file' ? comic.source.path : comic.source.rootPath
  if (!(await confirmDialog({ title: '永久删除源文件', message: `这会永久删除“${comic.title}”的原文件${comic.source.type === 'native-dir' ? '（仅删除该书目的图片页，不删除目录）' : ''}，且无法从书架恢复。\n\n位置：${location}\n\n确定继续？`, confirmText: '继续', danger: true }))) return
  if (!(await confirmDialog({ title: '最后确认', message: '永久删除源文件并移出书架？此操作不可撤销。', confirmText: '永久删除', danger: true }))) return
  try {
    await lib.deleteSourceFiles(comic.id)
  } catch (error: any) {
    importError.value = error?.message || '源文件删除失败，书目已保留。'
  }
}

const editOpen = ref(false)
const editComic = ref<Comic | null>(null)
const editTitle = ref('')
const editSeries = ref('')
const editAuthor = ref('')
const editSummary = ref('')
const editTags = ref('')
const editCover = ref<string | undefined>()
const editMetaSource = ref<MetadataSource>('bangumi')
const editMetaSearching = ref(false)
const editMetaResults = ref<MetadataCandidate[]>([])
const editMetaMsg = ref('')
const seriesDetailOpen = ref(false)
const seriesDetailName = ref('')
const activeSeriesComics = computed(() => seriesGroups.value.find(g => g.series === seriesDetailName.value)?.comics || [])
function openSeriesDetail(series: string) {
  seriesDetailName.value = series
  seriesDetailOpen.value = true
}
async function searchEditMetadata() {
  const q = (editSeries.value || editTitle.value).trim()
  if (!q || editMetaSearching.value) return
  editMetaSearching.value = true
  editMetaMsg.value = ''
  try {
    editMetaResults.value = await searchMangaMetadata(q, editMetaSource.value)
    if (!editMetaResults.value.length) editMetaMsg.value = '未找到匹配元数据。'
  } catch (err: any) {
    editMetaMsg.value = err?.message || '搜索元数据失败。'
  } finally {
    editMetaSearching.value = false
  }
}
async function applyEditMetadata(cand: MetadataCandidate) {
  editSeries.value = cand.series || cand.title
  if (cand.author) editAuthor.value = cand.author
  if (cand.summary) editSummary.value = cand.summary
  if (cand.tags.length) {
    const merged = new Set([...editTags.value.split(/[,，]/).map(s => s.trim()).filter(Boolean), ...cand.tags])
    editTags.value = [...merged].join(', ')
  }
  if (cand.coverUrl) {
    const cover = await fetchMetadataCover(cand.coverUrl).catch(() => undefined)
    if (cover) editCover.value = cover
  }
  editMetaResults.value = []
  editMetaMsg.value = '已填充刮削内容，请点击“保存”。'
}
async function saveComicInfoXml() {
  if (!editComic.value) return
  const target = editComic.value.source.rootPath || editComic.value.source.path
  if (!target) { editMetaMsg.value = '只有本机文件或目录支持写入 ComicInfo.xml。'; return }
  try {
    const out = await writeNativeComicInfo(target, {
      title: editTitle.value.trim() || editComic.value.title,
      series: editSeries.value.trim() || undefined,
      writer: editAuthor.value.trim() || undefined,
      summary: editSummary.value.trim() || undefined,
      tags: editTags.value.split(/[,，]/).map(s => s.trim()).filter(Boolean).join(', ') || undefined,
      manga: editComic.value.pageDir === 'rtl' ? 'YesAndRightToLeft' : 'No',
      pageCount: editComic.value.totalPages,
    })
    editMetaMsg.value = `已写入：${out}`
  } catch (err: any) {
    editMetaMsg.value = err?.message || '写入 ComicInfo.xml 失败。'
  }
}
async function openEdit(comic: Comic) {
  editComic.value = comic
  editTitle.value = comic.title
  editSeries.value = comic.series || seriesOf(comic.title)
  editAuthor.value = comic.author || ''
  editSummary.value = comic.summary || ''
  editTags.value = comic.tags.join(', ')
  editCover.value = await lib.coverDataUrl(comic)
  editMetaResults.value = []
  editMetaMsg.value = ''
  editOpen.value = true
}
async function saveEdit() {
  if (!editComic.value) return
  await lib.updateComic(editComic.value.id, {
    title: editTitle.value,
    series: editSeries.value,
    author: editAuthor.value,
    summary: editSummary.value,
    tags: editTags.value.split(/[,，]/),
    cover: editCover.value,
  })
  editOpen.value = false
}
function onCoverFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => { editCover.value = String(reader.result) }
  reader.readAsDataURL(file)
}

// ---- series grouping + chapter ordering ----
const expanded = ref<Set<string>>(new Set())
function toggleExpand(series: string) {
  const s = new Set(expanded.value)
  s.has(series) ? s.delete(series) : s.add(series)
  expanded.value = s
}
const seriesGroups = computed(() => {
  const map = new Map<string, Comic[]>()
  for (const c of lib.filtered) {
    const s = c.series || seriesOf(c.title)
    if (!map.has(s)) map.set(s, [])
    map.get(s)!.push(c)
  }
  return [...map.entries()].map(([series, comics]) => {
    comics.sort(
      (a, b) => chapterNum(a.title) - chapterNum(b.title) || a.title.localeCompare(b.title, undefined, { numeric: true }),
    )
    return { series, comics, count: comics.length }
  })
})
const PAGE_SIZE = 120
const catalogPage = ref(1)
const catalogPages = computed(() => Math.max(1, Math.ceil((selecting.value ? lib.filtered.length : seriesGroups.value.length) / PAGE_SIZE)))
const pagedSeriesGroups = computed(() => {
  const start = (catalogPage.value - 1) * PAGE_SIZE
  return seriesGroups.value.slice(start, start + PAGE_SIZE)
})
const pagedSelection = computed(() => {
  const start = (catalogPage.value - 1) * PAGE_SIZE
  return lib.filtered.slice(start, start + PAGE_SIZE)
})
const seriesPages = ref<Record<string, number>>({})
function visibleSeriesComics(series: string, comics: Comic[]) {
  const max = Math.max(1, Math.ceil(comics.length / PAGE_SIZE))
  const page = Math.min(max, Math.max(1, seriesPages.value[series] || 1))
  const start = (page - 1) * PAGE_SIZE
  return comics.slice(start, start + PAGE_SIZE)
}
function setSeriesPage(series: string, page: number, count: number) {
  const max = Math.max(1, Math.ceil(count / PAGE_SIZE))
  seriesPages.value = { ...seriesPages.value, [series]: Math.min(max, Math.max(1, page)) }
}
watch(seriesGroups, (groups) => {
  const next: Record<string, number> = {}
  for (const g of groups) {
    const saved = seriesPages.value[g.series]
    if (saved) next[g.series] = Math.min(Math.max(1, Math.ceil(g.count / PAGE_SIZE)), Math.max(1, saved))
  }
  seriesPages.value = next
})
watch(() => lib.comics.length, () => {
  if (!selected.value.size) return
  const validIds = new Set(lib.comics.map(c => c.id))
  const next = new Set([...selected.value].filter(id => validIds.has(id)))
  if (next.size !== selected.value.size) selected.value = next
})
watch([() => lib.query, () => lib.activeTag, () => lib.shelfFilter, () => lib.sortMode], () => {
  catalogPage.value = 1
  seriesPages.value = {}
})
watch(catalogPages, (pages) => {
  if (catalogPage.value > pages) catalogPage.value = pages
})
watch(selecting, () => { catalogPage.value = 1; lastSelectedId.value = null })
watch(
  [pagedSeriesGroups, pagedSelection, () => lib.recent, selecting, expanded, seriesPages],
  () => {
    const ids: string[] = []
    if (!selecting.value && !hasFilters.value) {
      for (const c of lib.recent) ids.push(c.id)
    }
    if (selecting.value) {
      for (const c of pagedSelection.value) ids.push(c.id)
    } else {
      for (const g of pagedSeriesGroups.value) {
        if (g.comics[0]) ids.push(g.comics[0].id)
        if (g.count > 1 && expanded.value.has(g.series)) {
          for (const c of visibleSeriesComics(g.series, g.comics)) ids.push(c.id)
        }
      }
    }
    if (ids.length) void lib.prefetchCovers(ids)
  },
  { immediate: true },
)

// ---- import handlers ----
function acceptImportResult(result: ImportResult, openFirst = false) {
  importReport.value = result
  importError.value = result.failed.length && !result.added.length ? result.failed[0].reason : ''
  if (openFirst && result.added[0]) emit('open', result.added[0])
}
async function onFolder(e: Event) {
  const fl = (e.target as HTMLInputElement).files
  if (!fl || !fl.length) return
  importing.value = true
  try {
    importError.value = ''
    acceptImportResult(await lib.importInputFiles(fl), true)
  } catch (err) {
    console.error(err)
    importError.value = '图片文件夹导入失败，请确认文件可访问后重试。'
  } finally {
    importing.value = false
    ;(e.target as HTMLInputElement).value = ''
  }
}

async function onFiles(e: Event) {
  const fl = (e.target as HTMLInputElement).files
  if (!fl || !fl.length) return
  importing.value = true
  try {
    importError.value = ''
    acceptImportResult(await lib.importInputFiles(fl), true)
  } catch (err) {
    console.error(err)
    importError.value = '文件导入失败，请检查格式或文件权限。'
  } finally {
    importing.value = false
    ;(e.target as HTMLInputElement).value = ''
  }
}

async function onBatch(e: Event) {
  const fl = (e.target as HTMLInputElement).files
  if (!fl || !fl.length) return
  importing.value = true
  try {
    importError.value = ''
    acceptImportResult(await lib.batchImportFromInput(fl))
  } catch (err: any) {
    console.error(err)
    importError.value = '批量导入未完成，请检查所选目录。'
  } finally {
    importing.value = false
    ;(e.target as HTMLInputElement).value = ''
  }
}

async function onDrop(event: DragEvent) {
  resetDrag()
  const files = event.dataTransfer?.files
  if (!files?.length) return
  importing.value = true
  try {
    acceptImportResult(await lib.batchImportFromInput(files))
  } catch (error: any) {
    importError.value = error?.message || '拖放导入失败。'
  } finally {
    importing.value = false
  }
}

async function exportBackup() {
  const payload = JSON.stringify({
    ...(await lib.exportMetadata()),
    settings: localStorage.getItem('lumina.readingSettings'),
    watchedRoots: watchedRoots.value,
  }, null, 2)
  const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `mangareader-backup-${new Date().toISOString().slice(0, 10)}.json`
  link.click()
  URL.revokeObjectURL(url)
  toast.success('书库备份已导出（含监听目录设置）')
}
async function restoreBackup(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const data = JSON.parse(await file.text())
    const restored = await lib.restoreMetadata(data)
    if (typeof data.settings === 'string') localStorage.setItem('lumina.readingSettings', data.settings)
    if (Array.isArray(data.watchedRoots)) {
      const cleanRoots: string[] = Array.from(new Set(data.watchedRoots.filter((r: unknown): r is string => typeof r === 'string' && !!r.trim())))
      if (cleanRoots.length) {
        watchedRoots.value = cleanRoots
        localStorage.setItem('mangareader.watchedRoots', JSON.stringify(cleanRoots))
      }
    }
    importError.value = ''
    await alertDialog(`已恢复 ${restored.comics} 本书目和 ${restored.bookmarks} 个书签。源文件不会包含在备份中，部分书目需要重新关联。`)
  } catch (error: any) {
    importError.value = error?.message || '备份恢复失败。'
  } finally {
    input.value = ''
  }
}

async function onFsaDir() {
  importing.value = true
  try {
    importError.value = ''
    acceptImportResult(await lib.importFSADirectory())
  } catch (err: any) {
    if (err?.name !== 'AbortError') {
      console.error(err)
      importError.value = '系统目录导入失败，请重新授权目录访问。'
    }
  } finally {
    importing.value = false
  }
}

async function onNativeFiles() {
  importing.value = true
  try {
    acceptImportResult(await lib.importNativeFiles())
  } catch (error: any) {
    if (error?.name !== 'AbortError') importError.value = error?.message || '原生文件导入失败。'
  } finally {
    importing.value = false
  }
}

async function onNativeDirectory() {
  importing.value = true
  try {
    acceptImportResult(await lib.importNativeDirectory())
  } catch (error: any) {
    if (error?.name !== 'AbortError') importError.value = error?.message || '原生目录扫描失败。'
  } finally {
    importing.value = false
  }
}

async function onScan() {
  if (!(await confirmDialog('选择要扫描的文件夹，将递归扫描其中的漫画/电子书并建库（去重）。'))) return
  importing.value = true
  try {
    importError.value = ''
    const n = await lib.importScanDirectory()
    if (n >= 0) await alertDialog(`扫描完成，新增 ${n} 本（已按话数排序）`)
  } catch (err: any) {
    if (err?.name !== 'AbortError') {
      console.error(err)
      importError.value = '扫描未完成，请检查目录权限后重试。'
    }
  } finally {
    importing.value = false
  }
}

// ---- 书签管理(主页入口) ----
const bookmarksOpen = ref(false)
const bookmarkDialog = ref<HTMLElement>()
const bookmarkList = computed(() => [...lib.bookmarks].sort((a, b) => b.createdAt - a.createdAt))
function comicTitle(id: string) {
  return lib.comics.find((c) => c.id === id)?.title ?? '(已删除)'
}
async function openBookmark(b: Bookmark) {
  const c = lib.comics.find((x) => x.id === b.comicId)
  if (!c) {
    await alertDialog('该书签对应的漫画已不在书架，可手动删除此书签。')
    return
  }
  bookmarksOpen.value = false
  // 携带目标页码, 打开后自动跳到该书签页
  emit('open', c, Math.round(b.position))
}

function toggleBookmarks() {
  bookmarksOpen.value = !bookmarksOpen.value
}

function closeBookmarks() {
  bookmarksOpen.value = false
}



const recent = computed(() => lib.recent)

// ---- 阅读统计 ----
const statsOpen = ref(false)
const stats = ref<Awaited<ReturnType<typeof lib.readingStats>> | null>(null)
async function openStats() {
  stats.value = await lib.readingStats()
  statsOpen.value = true
}
function formatDuration(ms: number) {
  if (!ms) return '0 分钟'
  const mins = Math.max(1, Math.round(ms / 60000))
  if (mins < 60) return `${mins} 分钟`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`
}
const statsMaxMs = computed(() => Math.max(1, ...(stats.value?.daily.map((d) => d.ms) ?? [1])))
const statsTopMaxMs = computed(() => Math.max(1, ...(stats.value?.topComics.map((c) => c.ms) ?? [1])))
function openStatsComic(comicId: string) {
  const comic = lib.comics.find(c => c.id === comicId)
  if (!comic) return
  statsOpen.value = false
  emit('open', comic)
}

// ---- 批量标签 / 系列编辑 ----
const batchEditOpen = ref(false)
const batchAddTags = ref('')
const batchRemoveTags = ref('')
const batchSeries = ref('')
async function applyBatchEdit() {
  const ids = [...selected.value]
  if (!ids.length) return
  await lib.updateComics(ids, {
    addTags: batchAddTags.value.split(/[,，]/),
    removeTags: batchRemoveTags.value.split(/[,，]/),
    // 留空则不改动系列(而不是清空)
    series: batchSeries.value.trim() ? batchSeries.value : undefined,
  })
  batchEditOpen.value = false
  batchAddTags.value = ''
  batchRemoveTags.value = ''
  batchSeries.value = ''
  toast.success(`已更新 ${ids.length} 本漫画的元数据`)
}
const commandOpen = ref(false)
const sidebarOpen = ref(false)
const sidebarRoot = ref<HTMLElement>()
const sidebarMedia = window.matchMedia('(min-width: 1024px)')
const wideSidebar = ref(sidebarMedia.matches)
const sidebarFocus = useOverlayFocus(sidebarOpen, sidebarRoot)
function updateSidebar(event: MediaQueryListEvent) {
  wideSidebar.value = event.matches
  if (event.matches) sidebarOpen.value = false
}
const dialogState = useDialogState()
const searchField = ref<HTMLInputElement>()
function onLibraryKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null
  const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'k' || e.key === 'K')) {
    if (dialogState.visible) return
    e.preventDefault()
    commandOpen.value = !commandOpen.value
    return
  }
  if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '/' && !libraryModalOpen.value && !dialogState.visible) {
    e.preventDefault()
    searchField.value?.focus()
    return
  }
  if (e.key === 'Escape' && selecting.value && !libraryModalOpen.value && !dialogState.visible && !sidebarOpen.value) {
    e.preventDefault()
    clearSelection()
  }
}
onMounted(() => {
  sidebarMedia.addEventListener('change', updateSidebar)
  window.addEventListener('keydown', onLibraryKey)
  window.addEventListener('blur', resetDrag)
  window.addEventListener('dragend', resetDrag)
})
onBeforeUnmount(() => {
  sidebarMedia.removeEventListener('change', updateSidebar)
  window.removeEventListener('keydown', onLibraryKey)
  window.removeEventListener('blur', resetDrag)
  window.removeEventListener('dragend', resetDrag)
})
const shelfNames = { all: '全部漫画', unread: '未开始', reading: '阅读中', completed: '已完成', favorite: '收藏', translated: '已翻译', 'source-issues': '来源异常' }
const shelfTitle = computed(() => shelfNames[lib.shelfFilter])
const seriesPanelId = (series: string) => `series-${encodeURIComponent(series)}`
function collapseSeries(series: string) {
  const prev = document.getElementById(seriesPanelId(series))?.previousElementSibling as HTMLElement | null
  const trigger = prev?.matches('button') ? prev : prev?.querySelector<HTMLElement>('.series-card')
  toggleExpand(series)
  nextTick(() => trigger?.focus())
}
const manageTrigger = ref<HTMLButtonElement>()
const importMenuItems = computed<DropdownMenuEntry[]>(() => {
  if (nativeSupported) {
    return [
      { type: 'label', label: '导入到书架' },
      {
        type: 'item',
        icon: 'file-text',
        label: '导入漫画文件',
        description: 'PDF · CBZ / CBR / 7z · EPUB / MOBI · 图片',
        action: () => { void onNativeFiles() },
      },
      {
        type: 'item',
        icon: 'folder-open',
        label: '导入文件夹 / 批量扫描',
        description: '单话图片目录或递归扫描整套漫画目录',
        action: () => { void onNativeDirectory() },
      },
      { type: 'separator' },
      {
        type: 'item',
        icon: 'scan-line',
        label: '管理自动监听书库目录',
        description: '配置常驻书库路径与来源体检',
        action: () => { void openHealthCenter() },
      },
      { type: 'hint', text: '提示：也可直接拖拽文件或文件夹到书架导入' },
    ]
  }
  return [
    { type: 'label', label: '导入到书架' },
    {
      type: 'item',
      icon: 'file-text',
      label: '导入漫画文件',
      description: 'PDF · CBZ / CBR / ZIP · 图片',
      action: () => fileInput.value?.click(),
    },
    {
      type: 'item',
      icon: 'folder-open',
      label: '导入图片文件夹',
      description: '选择漫画图片所在目录',
      action: () => { if (fsaSupported) void onFsaDir(); else folderInput.value?.click() },
    },
    {
      type: 'item',
      icon: 'layers',
      label: '批量扫描目录',
      description: '递归扫描目录中的全部漫画',
      action: () => { if (fsaSupported) void onScan(); else batchInput.value?.click() },
    },
    { type: 'hint', text: '提示：也可直接拖拽文件或压缩包到书架导入' },
  ]
})

const manageMenuItems = computed<DropdownMenuEntry[]>(() => {
  const items: DropdownMenuEntry[] = [
    {
      type: 'item',
      icon: 'list-checks',
      label: '批量管理',
      disabled: !lib.comics.length,
      action: () => { selecting.value = true },
    },
    {
      type: 'item',
      icon: 'edit',
      label: '漫画批量整理与重命名',
      disabled: !lib.comics.length,
      action: () => { organizeOpen.value = true },
    },
    ...(nativeSupported
      ? [
          {
            type: 'item' as const,
            icon: 'layers' as const,
            label: '按父文件夹重新归类合集',
            disabled: !lib.comics.length,
            action: () => { void regroupLibraryByParent() },
          },
          {
            type: 'item' as const,
            icon: 'globe' as const,
            label: '自动刮削缺失合集封面',
            disabled: !lib.comics.length || coverQueueState.scraping,
            action: () => { void scrapeMissingSeriesCovers() },
          },
        ]
      : []),
    { type: 'separator' },
    {
      type: 'item',
      icon: 'download',
      label: '备份书库数据',
      disabled: !lib.comics.length,
      action: () => { void exportBackup() },
    },
    {
      type: 'item',
      icon: 'upload',
      label: '恢复书库数据',
      action: () => restoreInput.value?.click(),
    },
    { type: 'separator' },
  ]
  if (nativeSupported) {
    items.push({
      type: 'item',
      icon: 'scan-line',
      label: '书库设置与来源体检',
      action: () => { void openHealthCenter() },
    })
  }
  items.push(
    {
      type: 'item',
      icon: 'bar-chart',
      label: '阅读统计',
      action: () => { void openStats() },
    },
    { type: 'separator' },
    {
      type: 'item',
      icon: 'trash-2',
      label: '清空书架',
      danger: true,
      disabled: !lib.comics.length,
      action: () => { void clearShelf() },
    },
  )
  return items
})
const healthDialog = ref<HTMLElement>()
const editDialog = ref<HTMLElement>()
const statsDialog = ref<HTMLElement>()
const batchEditDialog = ref<HTMLElement>()
const libraryModalOpen = computed(() => commandOpen.value || bookmarksOpen.value || healthOpen.value || editOpen.value || statsOpen.value || batchEditOpen.value || seriesDetailOpen.value || organizeOpen.value || translationJobs.open || dialogState.visible)
for (const [visible, root] of [[bookmarksOpen, bookmarkDialog], [healthOpen, healthDialog], [editOpen, editDialog], [statsOpen, statsDialog], [batchEditOpen, batchEditDialog]] as const) {
  let opener: HTMLElement | null = null
  watch(visible, async (open) => {
    if (open) {
      const active = document.activeElement as HTMLElement | null
      opener = active?.closest('.library-toolbar [role="menu"]') ? manageTrigger.value || null : active
      await nextTick()
      if (visible.value) focusFirst(root.value)
    } else {
      await nextTick()
      if (opener?.isConnected) opener.focus()
      opener = null
    }
  })
}
async function openSidebarDialog(kind: 'bookmarks' | 'jobs') {
  if (sidebarOpen.value) {
    sidebarOpen.value = false
    await nextTick()
  }
  if (kind === 'bookmarks') toggleBookmarks()
  else translationJobs.open = true
}

</script>

<template>
  <div class="library-shell relative z-10 h-full min-w-0">
    <div v-if="sidebarOpen" class="sidebar-scrim" @click="sidebarOpen = false" />
    <aside ref="sidebarRoot" class="library-sidebar" :class="{ 'is-open': sidebarOpen }" :role="!wideSidebar && sidebarOpen ? 'dialog' : undefined" :aria-modal="!wideSidebar && sidebarOpen || undefined" aria-label="书库导航" :aria-hidden="(!wideSidebar && !sidebarOpen) || libraryModalOpen || undefined" :inert="(!wideSidebar && !sidebarOpen) || libraryModalOpen || undefined" @keydown="sidebarOpen && sidebarFocus.trap($event)" @keydown.esc.stop.prevent="sidebarOpen = false">
      <LibrarySidebar :comics="lib.comics" :shelf="lib.shelfFilter" :tags="lib.allTags" :active-tag="lib.activeTag" :active-jobs="translationJobs.activeCount" :drawer-open="sidebarOpen" :translated-ids="lib.translatedIds" @shelf="lib.shelfFilter = $event; sidebarOpen = false" @tag="lib.activeTag = $event; sidebarOpen = false" @bookmarks="openSidebarDialog('bookmarks')" @jobs="openSidebarDialog('jobs')" @close="sidebarOpen = false" />
    </aside>
    <div class="library-stage" :inert="sidebarOpen || libraryModalOpen || undefined">
    <header class="library-toolbar">
      <button class="icon-button sidebar-toggle" aria-label="打开侧栏" :aria-expanded="sidebarOpen" @click="sidebarOpen = true"><Icon name="columns-2" :size="20" /></button>
      <h1>{{ shelfTitle }}</h1>
      <label class="search-field library-search" for="library-search">
        <Icon name="search" :size="17" />
        <input id="library-search" ref="searchField" :value="searchInput" type="search" aria-label="搜索书名、系列、作者或标签" placeholder="搜索书名、系列、作者或标签…" @input="onSearchInput" />
        <button type="button" class="library-search-kbd" title="打开命令面板 (Ctrl+K)" aria-label="打开命令面板" @click.stop.prevent="commandOpen = true">Ctrl K</button>
      </label>
      <nav class="library-actions" aria-label="书库操作">
        <UiDropdownMenu :items="importMenuItems" content-class="w-72">
          <button type="button" class="comic-btn comic-btn--accent" aria-label="导入漫画">
            <Icon name="plus" :size="17" />导入<Icon name="chevron-down" :size="14" trigger="none" />
          </button>
        </UiDropdownMenu>
        <UiDropdownMenu :items="manageMenuItems" content-class="w-52">
          <button ref="manageTrigger" type="button" class="icon-button" title="书库管理" aria-label="书库管理">
            <Icon name="more-horizontal" :size="20" />
          </button>
        </UiDropdownMenu>
      </nav>
    </header>
      <div v-if="selecting" class="selection-bar">
        <div class="selection-bar__inner">
          <strong class="mr-auto text-sm text-[color:var(--text)]">已选 {{ selected.size }} 本 <span class="ml-1.5 text-xs font-normal text-[color:var(--text-dim)]">支持 Shift 连选 · Esc 退出</span></strong>
          <UiSelect
            v-if="multiChapterSeries.length"
            v-model="seriesPickValue"
            :options="seriesPickOptions"
            size="sm"
            aria-label="按合集勾选或取消"
            trigger-class="!w-auto !max-w-[190px]"
            @update:model-value="toggleSeriesSelection"
          />
          <button type="button" class="comic-btn comic-btn--ghost" @click="selectAll">全选当前结果</button>
          <button v-if="selected.size" type="button" class="comic-btn comic-btn--ghost" @click="selected.clear()">取消全选</button>
          <button type="button" class="comic-btn comic-btn--ghost" :disabled="!selected.size" @click="batchEditOpen = true">
            <Icon name="tag" :size="15" /> 批量编辑
          </button>
          <button type="button" class="comic-btn comic-btn--ghost" :disabled="!selected.size" @click="organizeOpen = true">
            <Icon name="edit" :size="15" /> 整理 / 重命名
          </button>
          <button type="button" class="comic-btn comic-btn--ghost" :disabled="!selected.size" @click="enqueueSelectedTranslation">
            <Icon name="languages" :size="15" /> 批量翻译
          </button>
          <button type="button" class="comic-btn comic-btn--danger" :disabled="!selected.size" @click="deleteSelected">
            <Icon name="trash-2" :size="15" /> 删除选中
          </button>
          <button type="button" class="comic-btn comic-btn--ghost" @click="clearSelection">完成</button>
        </div>
      </div>
    <input ref="folderInput" type="file" webkitdirectory hidden @change="onFolder" />
    <input ref="fileInput" type="file" multiple accept=".pdf,image/*,.cbz,.cbr,.zip,.rar,.cb7,.7z,.epub" hidden @change="onFiles" />
    <input ref="relinkFolderInput" type="file" webkitdirectory hidden @change="onRelinkSelection" />
    <input ref="relinkFileInput" type="file" multiple accept=".pdf,image/*,.cbz,.cbr,.zip,.rar,.cb7,.7z,.epub" hidden @change="onRelinkSelection" />
    <input ref="batchInput" type="file" webkitdirectory hidden @change="onBatch" />
    <input ref="restoreInput" type="file" accept="application/json,.json" hidden @change="restoreBackup" />

    <main
      ref="libraryScroller"
      class="library-content relative flex-1 overflow-y-auto"
      tabindex="-1"
      @dragenter.prevent="onDragEnter"
      @dragover.prevent
      @dragleave.prevent="onDragLeave"
      @drop.prevent="onDrop"
    >
      <div v-if="dragActive" class="pointer-events-none fixed inset-4 z-50 grid place-items-center rounded-2xl border-2 border-dashed border-[color:var(--accent)] text-center backdrop-blur-sm" style="background: color-mix(in srgb, var(--surface-1) 88%, transparent)">
        <div><Icon name="upload" :size="34" /><p class="mt-3 font-semibold text-[color:var(--text)]">松开即可导入</p><p class="mt-1 text-sm text-[color:var(--text-dim)]">支持图片、PDF、CBZ/ZIP、CBR/RAR{{ nativeSupported ? '、CB7/7z' : '' }}</p></div>
      </div>
      <div class="library-content-inner">
        <div v-if="importError" class="state-panel state-panel--danger mb-6 flex items-start justify-between gap-4 border border-[color:var(--danger)] bg-[color:var(--danger-soft)] px-4 py-3 text-sm text-[color:var(--danger)]" role="alert">
          <span>{{ importError }}</span>
          <button class="icon-button" aria-label="关闭错误提示" title="关闭" @click="importError = ''"><Icon name="x" :size="17" /></button>
        </div>

        <div v-if="importReport && (importReport.added.length || importReport.skipped.length || importReport.failed.length)" class="state-panel mb-6 border border-[color:var(--line)] bg-[color:var(--surface-2)] px-4 py-3 text-sm" role="status" aria-live="polite">
          <div class="flex items-start justify-between gap-4">
            <div>
              <p class="font-semibold text-[color:var(--text)]">导入完成：已导入 {{ importReport.added.length }} · 跳过 {{ importReport.skipped.length }} · 失败 {{ importReport.failed.length }}</p>
              <p class="mt-1 text-xs" :class="importReport.durability === 'permanent' ? 'text-[color:var(--text-dim)]' : 'text-[color:var(--danger)]'">
                {{ importReport.durability === 'permanent' ? '已保存到本机，刷新后仍可打开' : importReport.durability === 'session' ? '部分内容仅本次会话可用；刷新后需重新选择原文件或目录' : '没有内容被可靠保存' }}
              </p>
              <ul v-if="importReport.failed.length" class="mt-2 space-y-1 text-xs text-[color:var(--danger)]">
                <li v-for="failure in importReport.failed.slice(0, 5)" :key="failure.name">{{ failure.name }}：{{ failure.reason }}</li>
              </ul>
            </div>
            <button class="icon-button" aria-label="关闭导入报告" title="关闭" @click="importReport = null"><Icon name="x" :size="17" /></button>
          </div>
        </div>

        <div v-if="importing && !lib.comics.length" class="library-empty mx-auto my-14 grid place-items-center py-16 text-center" role="status" aria-live="polite">
          <div class="mb-4 h-10 w-10 animate-spin rounded-full border-2 border-[color:var(--line)] border-t-[color:var(--accent)]" />
          <p class="font-semibold text-[color:var(--text)]">{{ lib.importProgress.active ? lib.importProgress.phase : '正在扫描目录' }}</p>
          <p class="mt-1 text-sm tabular-nums text-[color:var(--text-dim)]">
            {{ lib.importProgress.active && lib.importProgress.total ? `${lib.importProgress.done} / ${lib.importProgress.total} 本（封面将在后台按需生成）` : '正在快速索引文件结构与页数…' }}
          </p>
        </div>

        <template v-else-if="lib.comics.length">
          <div
            v-if="importing || lib.importProgress.active || coverQueueState.scraping || coverQueueState.pending > 0"
            class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[color:var(--line)] bg-[color:var(--surface-2)] px-4 py-2.5 text-xs"
            role="status"
            aria-live="polite"
          >
            <div class="flex min-w-0 items-center gap-2.5">
              <span class="inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-[color:var(--line)] border-t-[color:var(--accent)]" />
              <span v-if="lib.importProgress.active" class="truncate text-[color:var(--text)] tabular-nums">
                {{ lib.importProgress.phase }}：{{ lib.importProgress.done }} / {{ lib.importProgress.total }} 本
              </span>
              <span v-else-if="importing" class="truncate text-[color:var(--text)]">正在扫描目录并建立索引…</span>
              <span v-else-if="coverQueueState.scraping" class="truncate text-[color:var(--text)] tabular-nums">
                后台刮削合集封面（{{ coverQueueState.scrapeDone }} / {{ coverQueueState.scrapeTotal }}，已匹配 {{ coverQueueState.scrapeMatched }}）：{{ coverQueueState.currentSeries }}
              </span>
              <span v-else class="truncate text-[color:var(--text-dim)] tabular-nums">
                后台按需补齐封面中，剩余 {{ coverQueueState.pending }} 项（不影响阅读与浏览）
              </span>
            </div>
            <button v-if="coverQueueState.scraping" type="button" class="comic-btn comic-btn--ghost !min-h-7 !py-0.5 !px-2 text-xs" @click="cancelBackgroundScraping">停止刮削</button>
          </div>
          <section v-if="recent.length && !hasFilters && !selecting" class="recent-section" aria-labelledby="recent-heading">
            <div class="library-section-heading">
              <div>
                <h2 id="recent-heading" class="section-title">继续阅读</h2>
              </div>
            </div>
            <div class="recent-books">
              <ComicCard v-for="(c, index) in recent" :key="c.id" :comic="c" :index="index + 1" compact @open="emit('open', $event)" @edit="openEdit" @reset="confirmReset" @favorite="lib.toggleFavorite" @rescan="rescanComic" @relink="relinkComic" @reveal-source="revealComicSource" @delete-source="deleteSource" @remove="confirmRemove" />
            </div>
          </section>

          <section aria-labelledby="library-heading">
            <div class="library-section-heading catalog-heading">
              <div class="catalog-title"><h2 id="library-heading" class="section-title">{{ hasFilters ? '筛选结果' : '书架' }}</h2><span class="library-section-note">{{ lib.filtered.length }} 本</span></div>
              <div class="flex items-center gap-2">
                <UiSelect v-model="gridDensity" :options="densityOptions" size="sm" variant="ghost" aria-label="视图密度" trigger-class="!min-w-[88px]" />
                <div class="library-sort"><span>排序</span><UiSelect v-model="lib.sortMode" :options="sortOptions" size="sm" variant="ghost" aria-label="书库排序" trigger-class="!min-w-[96px]" /></div>
              </div>
            </div>
            <div v-if="hasFilters" class="library-filter-summary" aria-label="当前筛选">
              <span v-if="lib.query">搜索：{{ lib.query }}</span><button v-if="lib.activeTag" class="chip chip--active" @click="lib.activeTag = null">{{ tagLabel(lib.activeTag) }}<Icon name="x" :size="13" /></button><span v-if="lib.shelfFilter !== 'all'">{{ shelfTitle }}</span><button class="comic-btn comic-btn--ghost" @click="clearFilters">清除筛选</button>
            </div>

            <div v-if="selecting && lib.filtered.length" class="library-grid" :class="{ 'is-list': gridDensity === 'list' }" :style="gridStyle">
              <ComicCard
                v-for="(c, index) in pagedSelection"
                :key="c.id"
                :comic="c"
                :index="(catalogPage - 1) * PAGE_SIZE + index + 1"
                selectable
                :selected="selected.has(c.id)"
                @toggle="toggleSelect"
              />
            </div>

            <div v-else-if="lib.filtered.length" class="library-grid" :class="{ 'is-list': gridDensity === 'list' }" :style="gridStyle">
              <template v-for="(g, groupIndex) in pagedSeriesGroups" :key="g.series">
                <ComicCard v-if="g.count === 1" :comic="g.comics[0]" :is-series-rep="true" :series-comics="g.comics" :index="(catalogPage - 1) * PAGE_SIZE + groupIndex + 1" @open="emit('open', $event)" @edit="openEdit" @reset="confirmReset" @favorite="lib.toggleFavorite" @rescan="rescanComic" @relink="relinkComic" @reveal-source="revealComicSource" @delete-source="deleteSource" @remove="confirmRemove" />
                <template v-else>
                  <SeriesCard :series="g.series" :comic="g.comics[0]" :comics="g.comics" :count="g.count" :progress-pct="seriesProgressPct(g.comics)" :expanded="expanded.has(g.series)" :panel-id="seriesPanelId(g.series)" :has-native-source="g.comics.some(c => c.source.type === 'native-dir' || c.source.type === 'native-file')" :native-count="g.comics.filter(c => c.source.type === 'native-dir' || c.source.type === 'native-file').length" @toggle="toggleExpand(g.series)" @detail="openSeriesDetail(g.series)" @remove-series="confirmRemoveSeries(g.series, g.comics)" @delete-series-source="deleteSeriesSources(g.series, g.comics)" />
                  <Transition name="series-unfold"><div v-if="expanded.has(g.series)" :id="seriesPanelId(g.series)" class="series-unfold">
                  <div class="series-detail">
                    <div class="series-detail__inner">
                    <div class="series-detail-heading"><h3>{{ g.series }}<span>{{ g.count }} 话</span></h3><div class="flex flex-wrap items-center gap-2"><button type="button" class="comic-btn comic-btn--ghost" @click="openSeriesDetail(g.series)"><Icon name="globe" :size="14" />系列详情与刮削</button><button type="button" class="comic-btn comic-btn--ghost text-[color:var(--danger)]" :aria-label="`移出 ${g.series} 合集`" @click="confirmRemoveSeries(g.series, g.comics)"><Icon name="trash-2" :size="14" />移出合集</button><button type="button" class="comic-btn comic-btn--ghost" :aria-label="`收起 ${g.series}`" @click="collapseSeries(g.series)">收起<Icon name="chevron-up" :size="15" /></button></div></div>
                    <div class="library-grid series-grid">
                    <ComicCard v-for="(c, issueIndex) in visibleSeriesComics(g.series, g.comics)" :key="c.id" :comic="c" :series-comics="g.comics" :index="((seriesPages[g.series] || 1) - 1) * PAGE_SIZE + issueIndex + 1" @open="emit('open', $event)" @edit="openEdit" @reset="confirmReset" @favorite="lib.toggleFavorite" @rescan="rescanComic" @relink="relinkComic" @reveal-source="revealComicSource" @delete-source="deleteSource" @remove="confirmRemove" />
                    <nav v-if="g.count > PAGE_SIZE" class="col-span-full flex items-center justify-center gap-3 py-3" :aria-label="`${g.series} 分页`">
                      <button class="comic-btn comic-btn--ghost" :disabled="(seriesPages[g.series] || 1) <= 1" @click="setSeriesPage(g.series, (seriesPages[g.series] || 1) - 1, g.count)">上一页</button>
                      <span class="text-xs text-[color:var(--text-dim)]">{{ seriesPages[g.series] || 1 }} / {{ Math.ceil(g.count / PAGE_SIZE) }}</span>
                      <button class="comic-btn comic-btn--ghost" :disabled="(seriesPages[g.series] || 1) >= Math.ceil(g.count / PAGE_SIZE)" @click="setSeriesPage(g.series, (seriesPages[g.series] || 1) + 1, g.count)">下一页</button>
                    </nav>
                    </div>
                    </div>
                  </div>
                  </div></Transition>
                </template>
              </template>
            </div>
            <div v-else class="grid min-h-[52vh] place-items-center" aria-live="polite">
              <div class="library-empty max-w-md">
                <div class="mx-auto mb-5 grid h-14 w-14 place-items-center rounded-xl bg-[color:var(--surface-3)] text-[color:var(--text-dim)]"><Icon name="search" :size="24" /></div>
                <h2 class="text-xl font-bold text-[color:var(--text)]">没有找到匹配的漫画</h2>
                <p class="mt-2 text-sm text-[color:var(--text-dim)]">试试更短的书名，或清除当前筛选条件。</p>
                <button class="comic-btn comic-btn--ghost mt-5" @click="clearFilters">清除筛选</button>
              </div>
            </div>
            <nav v-if="catalogPages > 1" class="mt-8 flex items-center justify-center gap-3" aria-label="书库分页">
              <button class="comic-btn comic-btn--ghost" :disabled="catalogPage <= 1" @click="catalogPage--">上一页</button>
              <span class="library-section-note">{{ catalogPage }} / {{ catalogPages }}</span>
              <button class="comic-btn comic-btn--ghost" :disabled="catalogPage >= catalogPages" @click="catalogPage++">下一页</button>
            </nav>
          </section>
        </template>

        <section v-else class="grid min-h-[58vh] place-items-center">
          <div class="library-empty max-w-lg">
            <div class="empty-library-icon"><Icon name="book-open" :size="44" :stroke-width="1.4" /></div>
                        <h2 class="mt-2 text-2xl font-bold tracking-tight text-[color:var(--text)]">把第一本漫画放上书架</h2>
            <p class="mx-auto mt-3 max-w-md text-sm leading-6 text-[color:var(--text-dim)]">支持图片文件夹、PDF、CBZ/ZIP 与 CBR/RAR{{ nativeSupported ? '、CB7/7z、EPUB/MOBI' : '' }}。所有书目和阅读进度都保存在本机。</p>
            <div class="mt-6 flex items-center justify-center gap-3">
              <button type="button" class="comic-btn comic-btn--accent" @click="nativeSupported ? onNativeFiles() : fileInput?.click()"><Icon name="plus" :size="18" /> 选择文件导入</button>
              <button v-if="nativeSupported" type="button" class="comic-btn comic-btn--ghost" @click="onNativeDirectory"><Icon name="scan-line" :size="18" /> 导入文件夹</button>
              <button v-else-if="fsaSupported" type="button" class="comic-btn comic-btn--ghost" @click="onScan"><Icon name="scan-line" :size="18" /> 扫描目录</button>
            </div>
          </div>
        </section>
      </div>
    </main>
    </div>

    <Transition name="view">
      <div v-if="healthOpen" class="library-dialog-scrim" @keydown="trapFocus($event, healthDialog)" @click.self="healthOpen = false" @keydown.esc.stop.prevent="healthOpen = false">
        <section ref="healthDialog" class="card flex max-h-[86vh] w-[min(92vw,720px)] flex-col p-5" role="dialog" aria-modal="true" aria-labelledby="health-title">
          <div class="mb-4 flex items-center justify-between"><div><h2 id="health-title" class="text-xl font-bold text-[color:var(--text)]">书库设置与来源体检</h2></div><button class="icon-button" aria-label="关闭来源健康中心" @click="healthOpen = false"><Icon name="x" :size="19" /></button></div>
          <div class="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
            <section class="panel-section">
              <div class="panel-row">
                <div class="min-w-0">
                  <p class="panel-row__label">合集归类方式</p>
                  <p class="mt-1 text-xs text-[color:var(--text-dim)]">导入时默认优先按父文件夹自动合并同一漫画，平铺目录回退智能书名识别</p>
                </div>
                <div class="flex shrink-0 items-center gap-2">
                  <UiSelect v-model="libPrefs.seriesGroupingMode" :options="groupingModeOptions" size="sm" aria-label="合集归类方式" trigger-class="!w-48" />
                  <button type="button" class="comic-btn comic-btn--ghost !min-h-8 !py-1 text-xs" @click="regroupLibraryByParent">重归类</button>
                </div>
              </div>
              <div class="panel-row">
                <div class="min-w-0">
                  <p class="panel-row__label">封面加载策略</p>
                  <p class="mt-1 text-xs text-[color:var(--text-dim)]">极速模式让整套合集共享一张系列封面，大幅减少压缩包解压与内存占用</p>
                </div>
                <UiSelect v-model="libPrefs.coverStrategy" :options="coverStrategyOptions" size="sm" aria-label="封面加载策略" trigger-class="!w-52 shrink-0" />
              </div>
              <div class="panel-row">
                <div class="min-w-0">
                  <p class="panel-row__label">导入后自动刮削合集封面</p>
                  <p class="mt-1 text-xs text-[color:var(--text-dim)]">按合集名去重限速查官方封面并共享缓存（未命中时自动回退本地首话封面）</p>
                </div>
                <div class="flex shrink-0 items-center gap-2">
                  <UiSelect v-model="libPrefs.autoScrapeSource" :options="editMetaSourceOptions" size="sm" aria-label="自动刮削数据源" trigger-class="!w-28" />
                  <label class="flex cursor-pointer items-center gap-1.5 text-xs text-[color:var(--text)]">
                    <input v-model="libPrefs.autoScrapeCovers" type="checkbox" class="rounded" />
                    启用
                  </label>
                  <button type="button" class="comic-btn comic-btn--ghost !min-h-8 !py-1 text-xs" :disabled="coverQueueState.scraping" @click="scrapeMissingSeriesCovers">立即刮削</button>
                </div>
              </div>
            </section>
            <section class="panel-section">
              <div class="panel-row"><div><p class="panel-row__label">阅读缓存</p><p class="mt-1 text-xs text-[color:var(--text-dim)]">{{ cacheStats.files }} 个文件 · {{ formatBytes(cacheStats.bytes) }} / {{ formatBytes(cacheStats.limitBytes) }}</p></div><button class="comic-btn comic-btn--ghost" @click="clearCache">清理缓存</button></div>
            </section>
            <section>
              <div class="mb-2 flex items-center justify-between gap-2"><h3 class="mr-auto font-semibold text-[color:var(--text)]">受监控目录</h3><button v-if="watchedRoots.length" type="button" class="comic-btn comic-btn--ghost" :disabled="importing" @click="scanWatchedRoots">{{ importing ? '扫描中…' : '扫描并导入' }}</button><button type="button" class="comic-btn comic-btn--ghost" :disabled="importing" @click="addWatchedRoot"><Icon name="plus" :size="16" /> 添加目录</button></div>
              <p v-if="!watchedRoots.length" class="border border-dashed border-[color:var(--line)] p-4 text-sm text-[color:var(--text-dim)]">尚未监控目录。目录变化只会标记待处理状态，不会自动删除书目。</p>
              <ul v-else class="panel-section"><li v-for="root in watchedRoots" :key="root" class="panel-row"><span class="min-w-0 truncate text-sm" :title="root">{{ root }}</span><button type="button" class="icon-button" aria-label="停止监控目录" @click="removeWatchedRoot(root)"><Icon name="x" :size="16" /></button></li></ul>
            </section>
            <section>
              <div class="mb-2 flex items-center justify-between"><h3 class="font-semibold text-[color:var(--text)]">待处理来源 · {{ sourceIssues.length }}</h3><button v-if="sourceIssues.some((comic) => comic.source.type === 'native-dir')" type="button" class="comic-btn comic-btn--ghost" :disabled="importing" @click="rescanChangedSources">{{ importing ? '扫描中…' : '批量扫描变更' }}</button></div>
              <p v-if="!sourceIssues.length" class="border border-[color:var(--line)] p-4 text-sm text-[color:var(--text-dim)]">所有已知来源状态正常。</p>
              <ul v-else class="panel-section"><li v-for="comic in sourceIssues" :key="comic.id" class="panel-row"><div class="min-w-0"><p class="truncate font-semibold">{{ comic.title }}</p><p class="mt-1 text-xs text-[color:var(--danger)]">{{ sourceIssueLabel(comic.source) }}</p></div><div class="flex gap-1"><button v-if="comic.source.type === 'native-dir'" class="comic-btn comic-btn--ghost" @click="rescanComic(comic.id)">扫描</button><button class="comic-btn comic-btn--ghost" @click="relinkComic(comic.id)">{{ comic.source.type === 'input' || comic.source.type === 'web-cache' ? '重新导入' : comic.source.type === 'fsa-dir' || comic.source.type === 'fsa-file' ? '重新授权' : '关联' }}</button></div></li></ul>
            </section>
          </div>
        </section>
      </div>
    </Transition>

    <Transition name="view">
      <div v-if="editOpen" class="library-dialog-scrim" @keydown="trapFocus($event, editDialog)" @click.self="editOpen = false" @keydown.esc.stop.prevent="editOpen = false">
        <form ref="editDialog" class="card w-[460px] max-w-full space-y-4 p-5" role="dialog" aria-modal="true" aria-labelledby="edit-comic-title" @submit.prevent="saveEdit">
          <div class="flex items-center justify-between"><h2 id="edit-comic-title" class="text-xl font-bold text-[color:var(--text)]">编辑书目</h2><button type="button" class="icon-button" aria-label="关闭编辑" @click="editOpen = false"><Icon name="x" :size="19" /></button></div>
          <label class="block text-sm font-medium text-[color:var(--text)]">书名<input v-model="editTitle" required class="mt-1.5 w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-3 py-2.5" /></label>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block text-sm font-medium text-[color:var(--text)]">系列<input v-model="editSeries" class="mt-1.5 w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-3 py-2.5" placeholder="留空则按书名自动归类" /></label>
            <label class="block text-sm font-medium text-[color:var(--text)]">作者<input v-model="editAuthor" class="mt-1.5 w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-3 py-2.5" placeholder="可选" /></label>
          </div>
          <label class="block text-sm font-medium text-[color:var(--text)]">标签<input v-model="editTags" class="mt-1.5 w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-3 py-2.5" placeholder="用逗号分隔" /></label>
          <label class="block text-sm font-medium text-[color:var(--text)]">简介<textarea v-model="editSummary" rows="2" class="mt-1.5 w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-3 py-2 text-sm" placeholder="可选（支持从 ComicInfo.xml 自动读取）" /></label>
          <div class="space-y-2">
            <label class="block text-sm font-medium text-[color:var(--text)]">自定义封面<input type="file" accept="image/*" class="mt-1.5 block w-full text-sm text-[color:var(--text-dim)]" @change="onCoverFile" /></label>
            <div v-if="editCover" class="flex items-center gap-3">
              <img :src="editCover" alt="自定义封面预览" class="h-16 w-12 rounded border border-[color:var(--line)] object-cover" />
              <button type="button" class="translation-link is-danger text-xs" @click="editCover = undefined">移除封面</button>
            </div>
          </div>
          <div v-if="nativeSupported" class="rounded-lg border border-[color:var(--line)] bg-[color:var(--surface-2)] p-3 space-y-2">
            <div class="flex flex-wrap items-center gap-2">
              <UiSelect v-model="editMetaSource" :options="editMetaSourceOptions" size="sm" aria-label="元数据来源" trigger-class="!w-28" />
              <button type="button" class="comic-btn !min-h-8 !py-1 text-xs" :disabled="editMetaSearching" @click="searchEditMetadata">{{ editMetaSearching ? '搜索中…' : '在线刮削元数据' }}</button>
              <button type="button" class="comic-btn !min-h-8 !py-1 text-xs" @click="saveComicInfoXml">写入 ComicInfo.xml</button>
            </div>
            <p v-if="editMetaMsg" class="text-xs text-[color:var(--accent-text)]" role="status">{{ editMetaMsg }}</p>
            <ul v-if="editMetaResults.length" class="max-h-32 space-y-1.5 overflow-y-auto text-xs">
              <li v-for="cand in editMetaResults" :key="`${cand.source}:${cand.id}`" class="flex items-center justify-between gap-2 rounded border border-[color:var(--line)] bg-[color:var(--surface)] px-2 py-1.5">
                <span class="truncate">{{ cand.title }}<span v-if="cand.year" class="text-[color:var(--text-dim)]"> ({{ cand.year }})</span></span>
                <button type="button" class="comic-btn !min-h-7 !py-0.5 !px-2 text-xs shrink-0" @click="applyEditMetadata(cand)">填充</button>
              </li>
            </ul>
          </div>
          <div class="flex justify-end gap-3 pt-2"><button type="button" class="comic-btn comic-btn--ghost" @click="editOpen = false">取消</button><button class="comic-btn comic-btn--accent">保存</button></div>
        </form>
      </div>
    </Transition>

    <Transition name="view">
      <div v-if="bookmarksOpen" class="library-dialog-scrim" @click.self="closeBookmarks" @keydown.esc.stop.prevent="closeBookmarks" @keydown="trapFocus($event, bookmarkDialog)">
        <section ref="bookmarkDialog" class="card flex max-h-[80vh] w-[420px] max-w-full flex-col p-5" role="dialog" aria-modal="true" aria-labelledby="bookmark-title">
          <div class="mb-3 flex items-center justify-between">
            <div>
              <h2 id="bookmark-title" class="text-xl font-bold text-[color:var(--text)]">书签</h2>
            </div>
            <button class="icon-button" aria-label="关闭书签" title="关闭" @click="closeBookmarks"><Icon name="x" :size="19" /></button>
          </div>
          <div v-if="!bookmarkList.length" class="py-10 text-center text-sm text-[color:var(--text-dim)]">
            还没有书签。在阅读页按 <kbd class="kbd">B</kbd> 保存当前页。
          </div>
          <ul v-else class="flex-1 space-y-1.5 overflow-y-auto pr-1">
            <li v-for="b in bookmarkList" :key="b.id" class="flex items-center gap-2 rounded-lg p-1.5 hover:bg-[color:var(--wash)]">
              <button type="button" class="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm text-[color:var(--text)]" @click="openBookmark(b)">
                <Icon name="bookmark" :size="16" />
                <span class="min-w-0 truncate">{{ comicTitle(b.comicId) }}</span>
                <span class="ml-auto shrink-0 tabular-nums text-xs text-[color:var(--text-dim)]">第 {{ Math.round(b.position) }} 页</span>
              </button>
              <input :value="b.label" class="w-24 rounded-md border border-[color:var(--line)] bg-[color:var(--canvas)] px-2 py-1.5 text-xs" placeholder="备注" :aria-label="`${comicTitle(b.comicId)} 的书签备注`" @change="lib.updateBookmark(b.id, ($event.target as HTMLInputElement).value)" />
              <button type="button" class="icon-button !h-9 !w-9 !basis-9 text-[color:var(--text-dim)] hover:text-[color:var(--danger)]" :aria-label="`删除 ${comicTitle(b.comicId)} 的书签`" title="删除书签" @click="lib.removeBookmark(b.id)"><Icon name="trash-2" :size="16" /></button>
            </li>
          </ul>
        </section>
      </div>
    </Transition>

    <!-- 阅读统计 -->
    <Transition name="view">
      <div v-if="statsOpen" class="library-dialog-scrim" @keydown="trapFocus($event, statsDialog)" @click.self="statsOpen = false" @keydown.esc.stop.prevent="statsOpen = false">
        <section ref="statsDialog" class="card flex max-h-[85vh] w-[520px] max-w-full flex-col gap-4 overflow-y-auto p-5" role="dialog" aria-modal="true" aria-labelledby="stats-title">
          <div class="flex items-center justify-between">
            <div><h2 id="stats-title" class="text-xl font-bold text-[color:var(--text)]">阅读统计</h2></div>
            <button class="icon-button" aria-label="关闭阅读统计" title="关闭" @click="statsOpen = false"><Icon name="x" :size="19" /></button>
          </div>
          <template v-if="stats">
            <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div class="stat-tile"><Icon name="clock" :size="18" /><p class="stat-tile__value">{{ formatDuration(stats.totalMs) }}</p><p class="stat-tile__label">累计阅读</p></div>
              <div class="stat-tile"><Icon name="flame" :size="18" /><p class="stat-tile__value">{{ stats.streakDays }} 天</p><p class="stat-tile__label">连续阅读</p></div>
              <div class="stat-tile"><Icon name="calendar" :size="18" /><p class="stat-tile__value">{{ formatDuration(stats.weekMs) }}</p><p class="stat-tile__label">本周阅读</p></div>
              <div class="stat-tile"><Icon name="book-open" :size="18" /><p class="stat-tile__value">{{ stats.comicsTouched }} 本</p><p class="stat-tile__label">读过书目</p></div>
            </div>
            <div>
              <p class="mb-2 text-sm font-semibold text-[color:var(--text)]">最近 7 天</p>
              <div class="flex items-end gap-2" style="height: 128px">
                <div v-for="d in stats.daily" :key="d.dayKey" class="flex flex-1 flex-col items-center justify-end gap-1">
                  <span class="text-[10px] tabular-nums text-[color:var(--text-dim)]">{{ d.ms ? Math.max(1, Math.round(d.ms / 60000)) + '分' : '' }}</span>
                  <div class="stat-bar" :class="{ 'stat-bar--empty': !d.ms }" :style="{ height: Math.max(2, Math.round((d.ms / statsMaxMs) * 84)) + 'px' }" />
                  <span class="text-[10px] text-[color:var(--text-dim)]">{{ d.label }}</span>
                </div>
              </div>
            </div>
            <div>
              <div class="mb-2 flex items-center justify-between">
                <p class="text-sm font-semibold text-[color:var(--text)]">近 8 周阅读热力图</p>
                <span class="text-[11px] text-[color:var(--text-dim)]">单次均长 {{ formatDuration(stats.avgSessionMs) }}</span>
              </div>
              <div class="stat-heatmap" role="img" aria-label="近 8 周阅读热力图">
                <div
                  v-for="cell in stats.heatmap"
                  :key="cell.date"
                  class="stat-heatmap__cell"
                  :data-level="cell.level"
                  :title="`${cell.date}：${formatDuration(cell.ms)}`"
                />
              </div>
            </div>
            <div v-if="stats.topComics.length">
              <p class="mb-2 text-sm font-semibold text-[color:var(--text)]">最常阅读 Top 5</p>
              <ul class="space-y-2">
                <li v-for="item in stats.topComics" :key="item.comicId">
                  <button type="button" class="w-full rounded-lg px-2 py-1.5 text-left transition hover:bg-[color:var(--wash)]" @click="openStatsComic(item.comicId)">
                    <div class="flex items-center justify-between gap-2 text-xs">
                      <span class="truncate font-medium text-[color:var(--text)]">{{ item.title }}</span>
                      <span class="shrink-0 tabular-nums text-[color:var(--text-dim)]">{{ formatDuration(item.ms) }}</span>
                    </div>
                    <div class="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[color:var(--surface-3)]">
                      <div class="h-full rounded-full bg-[color:var(--accent)]" :style="{ width: Math.max(6, Math.round((item.ms / statsTopMaxMs) * 100)) + '%' }" />
                    </div>
                  </button>
                </li>
              </ul>
            </div>
            <p class="text-xs text-[color:var(--text-dim)]">共 {{ stats.sessionCount }} 次阅读 · 翻页 {{ stats.pagesTurned }} 页 · 仅统计时长 3 秒以上的有效会话</p>
          </template>
          <p v-else class="py-6 text-center text-sm text-[color:var(--text-dim)]">正在汇总…</p>
        </section>
      </div>
    </Transition>

    <SeriesDetailDialog v-model="seriesDetailOpen" :series="seriesDetailName" :comics="activeSeriesComics" @open="emit('open', $event)" @remove-series="confirmRemoveSeries(seriesDetailName, activeSeriesComics)" />
    <OrganizeLibraryDialog v-model="organizeOpen" :comics="lib.comics" :selected-ids="selecting && selected.size ? selected : undefined" />
    <!-- 批量标签 / 系列 -->
    <Transition name="view">
      <div v-if="batchEditOpen" class="library-dialog-scrim" @keydown="trapFocus($event, batchEditDialog)" @click.self="batchEditOpen = false" @keydown.esc.stop.prevent="batchEditOpen = false">
        <form ref="batchEditDialog" class="card w-[420px] max-w-full space-y-4 p-5" role="dialog" aria-modal="true" aria-labelledby="batch-edit-title" @submit.prevent="applyBatchEdit">
          <div class="flex items-center justify-between">
            <h2 id="batch-edit-title" class="text-xl font-bold text-[color:var(--text)]">批量编辑 · {{ selected.size }} 本</h2>
            <button type="button" class="icon-button" aria-label="关闭批量编辑" title="关闭" @click="batchEditOpen = false"><Icon name="x" :size="19" /></button>
          </div>
          <label class="block text-sm font-medium text-[color:var(--text)]">添加标签<input v-model="batchAddTags" class="mt-1.5 w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--canvas)] px-3 py-2.5" placeholder="用逗号分隔，如：已读, 收藏" /></label>
          <label class="block text-sm font-medium text-[color:var(--text)]">移除标签<input v-model="batchRemoveTags" class="mt-1.5 w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--canvas)] px-3 py-2.5" placeholder="用逗号分隔需要移除的标签" /></label>
          <label class="block text-sm font-medium text-[color:var(--text)]">统一系列（留空不改动）<input v-model="batchSeries" class="mt-1.5 w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--canvas)] px-3 py-2.5" placeholder="如：海贼王" /></label>
          <div class="flex justify-end gap-3 pt-2">
            <button type="button" class="comic-btn comic-btn--ghost" @click="batchEditOpen = false">取消</button>
            <button type="submit" class="comic-btn comic-btn--accent" :disabled="!batchAddTags.trim() && !batchRemoveTags.trim() && !batchSeries.trim()">应用</button>
          </div>
        </form>
      </div>
    </Transition>
    <CommandPalette
      v-model="commandOpen"
      :comics="lib.comics"
      :native-supported="nativeSupported"
      @open-comic="emit('open', $event)"
      @import-files="nativeSupported ? onNativeFiles() : fileInput?.click()"
      @import-folder="nativeSupported ? onNativeDirectory() : folderInput?.click()"
      @open-bookmarks="toggleBookmarks()"
      @open-jobs="translationJobs.open = true"
      @open-stats="openStats()"
      @open-health="openHealthCenter()"
      @toggle-select="selecting = !selecting"
    />
  </div>
</template>
