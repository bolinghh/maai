import { reactive } from 'vue'
import type { Comic } from '../types'
import { extractNativeBookCover, getNativeComicPagePaths, useSqliteLibrary } from './nativeLibraryDb'
import { closeNativeReaderFiles, openNativeReaderSource } from './nativeReader'
import { saveMetadataCoverForComics, searchMangaMetadata, type MetadataSource } from './metadata'
import { safePut, safePutBulk } from './libraryPersistence'
import { cleanTitleNoise, titleSimilarity } from '../utils/seriesNaming'
import { useLibraryPrefs } from '../stores/libraryPrefs'

export interface CoverQueueState {
  pending: number
  scraping: boolean
  scrapeDone: number
  scrapeTotal: number
  scrapeMatched: number
  currentSeries: string
}

export const coverQueueState = reactive<CoverQueueState>({
  pending: 0,
  scraping: false,
  scrapeDone: 0,
  scrapeTotal: 0,
  scrapeMatched: 0,
  currentSeries: '',
})

interface CoverTask {
  comic: Comic
  isSeriesRep: boolean
  shareWith?: Comic[]
}

const MAX_ARCHIVE_CONCURRENCY = 2
let activeArchiveWorkers = 0
let pdfWorkerBusy = false
const archiveQueue: CoverTask[] = []
const pdfQueue: CoverTask[] = []
const queuedIds = new Set<string>()
const failedIds = new Set<string>()

function makeSeriesCoverKey(seriesName: string): string {
  const norm = cleanTitleNoise(seriesName).toLowerCase() || seriesName.toLowerCase()
  let h = 2166136261
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `sc_${(h >>> 0).toString(36)}`
}

function updatePendingCount() {
  coverQueueState.pending = archiveQueue.length + pdfQueue.length + activeArchiveWorkers + (pdfWorkerBusy ? 1 : 0)
}

async function runArchiveTask(task: CoverTask) {
  const { comic, isSeriesRep, shareWith } = task
  if (comic.coverRev || comic.cover) return
  const srcPath = comic.source.type === 'native-dir' ? comic.source.rootPath : comic.source.path
  if (!srcPath) return
  try {
    let firstPagePath: string | undefined
    if (comic.source.type === 'native-dir') {
      firstPagePath = comic.source.pagePaths?.[0]
      if (!firstPagePath) {
        const paths = await getNativeComicPagePaths(comic.id, comic.source.rootPath).catch(() => [])
        firstPagePath = paths[0]
      }
    }
    const shareTargets = (shareWith || []).filter((c) => c.id !== comic.id && !c.coverRev && !c.cover)
    const shareIds = shareTargets.map((c) => c.id)
    const coverId = shareIds.length ? makeSeriesCoverKey(comic.series || comic.title) : undefined
    const rev = await extractNativeBookCover({
      comicId: comic.id,
      sourcePath: srcPath,
      kind: comic.source.type === 'native-dir' ? 'images' : 'archive',
      firstPagePath,
      coverId,
      shareWithIds: shareIds.length ? shareIds : undefined,
      allowFolderCover: isSeriesRep,
    })
    if (rev > 0) {
      if (coverId) comic.coverId = coverId
      comic.coverRev = rev
      for (const target of shareTargets) {
        if (coverId) target.coverId = coverId
        target.coverRev = rev
      }
    }
  } catch {
    failedIds.add(comic.id)
  }
}

async function runPdfTask(task: CoverTask) {
  const { comic, shareWith } = task
  if (comic.coverRev || comic.cover || !comic.source.path) return
  try {
    const { pdfCover } = await import('../utils/pdfCover')
    const resources = await openNativeReaderSource(comic.source.path)
    let dataUrl: string | undefined
    try {
      dataUrl = resources[0]?.kind === 'native-resource' ? await pdfCover(resources[0].url) : undefined
    } finally {
      await closeNativeReaderFiles(resources)
    }
    if (!dataUrl) {
      failedIds.add(comic.id)
      return
    }
    comic.cover = dataUrl
    await safePut(comic)
    if (comic.coverRev && shareWith?.length) {
      const sharedId = comic.coverId || comic.id
      const targets = shareWith.filter((c) => c.id !== comic.id && !c.coverRev && !c.cover)
      if (targets.length) {
        for (const t of targets) {
          t.coverId = sharedId
          t.coverRev = comic.coverRev
        }
        await safePutBulk(targets)
      }
    }
  } catch {
    failedIds.add(comic.id)
  }
}

function drainArchiveQueue() {
  while (activeArchiveWorkers < MAX_ARCHIVE_CONCURRENCY && archiveQueue.length > 0) {
    const task = archiveQueue.shift()!
    activeArchiveWorkers++
    updatePendingCount()
    void runArchiveTask(task).finally(() => {
      queuedIds.delete(task.comic.id)
      activeArchiveWorkers--
      updatePendingCount()
      drainArchiveQueue()
    })
  }
}

function drainPdfQueue() {
  if (pdfWorkerBusy || !pdfQueue.length) return
  const task = pdfQueue.shift()!
  pdfWorkerBusy = true
  updatePendingCount()
  void runPdfTask(task).finally(() => {
    queuedIds.delete(task.comic.id)
    pdfWorkerBusy = false
    updatePendingCount()
    drainPdfQueue()
  })
}

export function clearCoverQueueFailures() {
  failedIds.clear()
}

export function requestLazyCover(
  comic: Comic,
  options?: {
    priority?: 'high' | 'normal'
    isSeriesRep?: boolean
    seriesComics?: Comic[]
  },
) {
  if (!useSqliteLibrary()) return
  if (comic.coverRev || comic.cover) return
  if (comic.source.type !== 'native-dir' && comic.source.type !== 'native-file') return
  if (failedIds.has(comic.id)) return

  const prefs = useLibraryPrefs()
  const isSeriesRep = !!options?.isSeriesRep
  const seriesComics = options?.seriesComics

  // In 'series-only' fast mode, non-representative chapters reuse any existing cover in their series.
  if (prefs.coverStrategy === 'series-only' && !isSeriesRep && seriesComics?.length) {
    const donor = seriesComics.find((c) => c.coverRev && c.coverRev > 0)
    if (donor) {
      comic.coverId = donor.coverId || donor.id
      comic.coverRev = donor.coverRev
      return
    }
  }

  const shareWith = prefs.coverStrategy === 'series-only' && isSeriesRep ? seriesComics : undefined

  if (queuedIds.has(comic.id)) {
    // Promote to front if newly scrolled into viewport
    if (options?.priority === 'high') {
      const list = comic.format === 'pdf' ? pdfQueue : archiveQueue
      const idx = list.findIndex((t) => t.comic.id === comic.id)
      if (idx > 0) {
        const [item] = list.splice(idx, 1)
        list.unshift(item!)
      }
    }
    return
  }

  queuedIds.add(comic.id)
  const task: CoverTask = { comic, isSeriesRep, shareWith }
  const targetQueue = comic.format === 'pdf' ? pdfQueue : archiveQueue
  if (options?.priority === 'high') targetQueue.unshift(task)
  else targetQueue.push(task)
  updatePendingCount()
  if (comic.format === 'pdf') drainPdfQueue()
  else drainArchiveQueue()
}

let scrapeRunToken = 0

export function cancelBackgroundScraping() {
  scrapeRunToken++
  coverQueueState.scraping = false
  coverQueueState.currentSeries = ''
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Background series-level Bangumi/AniList auto-scraper.
 * - Deduplicates by series name (e.g. 1000 chapters across 20 series = only 20 API calls).
 * - Only auto-applies when title similarity >= 0.68 to avoid wrong covers.
 * - Falls back silently to local first-chapter cover extraction on miss/offline.
 */
export async function scrapeSeriesCoversInBackground(
  groups: { series: string; comics: Comic[] }[],
  options?: { force?: boolean; source?: MetadataSource; fallbackToLocal?: boolean },
): Promise<{ matched: number; total: number }> {
  if (!useSqliteLibrary() || !groups.length) return { matched: 0, total: 0 }
  const prefs = useLibraryPrefs()
  const source: MetadataSource = options?.source || prefs.autoScrapeSource || 'bangumi'
  const force = !!options?.force
  const fallbackToLocal = options?.fallbackToLocal !== false

  const targets = groups.filter((g) => {
    if (!g.comics.length) return false
    if (force) return true
    return g.comics.some((c) => !c.coverRev && !c.cover)
  })
  if (!targets.length) return { matched: 0, total: 0 }

  const myToken = ++scrapeRunToken
  coverQueueState.scraping = true
  coverQueueState.scrapeDone = 0
  coverQueueState.scrapeTotal = targets.length
  coverQueueState.scrapeMatched = 0

  let matched = 0
  let lastReqAt = 0

  try {
    for (const group of targets) {
      if (myToken !== scrapeRunToken) break
      const query = cleanTitleNoise(group.series) || group.series
      coverQueueState.currentSeries = query
      let applied = false

      if (query.length >= 2) {
        const waitMs = Math.max(0, 460 - (Date.now() - lastReqAt))
        if (waitMs > 0) await sleep(waitMs)
        if (myToken !== scrapeRunToken) break
        lastReqAt = Date.now()

        try {
          const candidates = await searchMangaMetadata(query, source)
          if (myToken !== scrapeRunToken) break
          // Pick highest-similarity candidate that actually has a coverUrl
          let best: { cand: (typeof candidates)[number]; score: number } | null = null
          for (const cand of candidates) {
            if (!cand.coverUrl) continue
            const score = titleSimilarity(query, cand.title)
            if (!best || score > best.score) best = { cand, score }
          }
          if (best && best.score >= 0.68 && best.cand.coverUrl) {
            const targetComics = force
              ? group.comics
              : group.comics.filter((c) => !c.coverRev && !c.cover)
            if (targetComics.length) {
              const coverId = makeSeriesCoverKey(group.series)
              const rev = await saveMetadataCoverForComics(
                best.cand.coverUrl,
                coverId,
                targetComics.map((c) => c.id),
              )
              if (myToken !== scrapeRunToken) break
              const metaDirty: Comic[] = []
              for (const comic of targetComics) {
                comic.coverId = coverId
                comic.coverRev = rev
                let changed = false
                if (!comic.author && best.cand.author) { comic.author = best.cand.author; changed = true }
                if (!comic.summary && best.cand.summary) { comic.summary = best.cand.summary; changed = true }
                if (best.cand.tags?.length) {
                  const merged = [...new Set([...comic.tags, ...best.cand.tags.slice(0, 5)])]
                  if (merged.length !== comic.tags.length) { comic.tags = merged; changed = true }
                }
                if (changed) metaDirty.push(comic)
              }
              if (metaDirty.length) await safePutBulk(metaDirty)
              matched++
              coverQueueState.scrapeMatched = matched
              applied = true
            }
          }
        } catch {
          // Offline or rate limited: silently fall back to local extraction below
        }
      }

      if (!applied && fallbackToLocal && myToken === scrapeRunToken) {
        const rep = group.comics.find((c) => !c.coverRev && !c.cover)
        if (rep) {
          requestLazyCover(rep, {
            priority: 'normal',
            isSeriesRep: true,
            seriesComics: group.comics,
          })
        }
      }

      coverQueueState.scrapeDone++
    }
  } finally {
    if (myToken === scrapeRunToken) {
      coverQueueState.scraping = false
      coverQueueState.currentSeries = ''
    }
  }
  return { matched, total: targets.length }
}
