import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Bookmark, Comic, ReadingSession } from '../types'
import type { NativeBookCandidate } from './nativeFiles'
import type { ComicInfoMeta } from './nativeReader'

export interface NativeLibrarySnapshot {
  migrated: boolean
  comics: Comic[]
  bookmarks: Bookmark[]
}

export interface PreparedBookOutcome {
  status: 'ok' | 'password_required' | 'error'
  sourcePath: string
  candidateTitle: string
  kind: 'images' | 'pdf' | 'archive'
  paths: string[]
  size: number
  modified: number
  generatedId: string
  totalPages?: number
  coverRev?: number
  comicInfo?: ComicInfoMeta | null
  error?: string | null
}

function resourceOrigin() {
  return typeof navigator !== 'undefined' && /Windows|Android/i.test(navigator.userAgent)
    ? 'http://manga-resource.localhost'
    : 'manga-resource://localhost'
}

export function nativeCoverUrl(comicId: string, coverRev: number): string {
  return `${resourceOrigin()}/cover/${encodeURIComponent(comicId)}?v=${coverRev}`
}

export const useSqliteLibrary = () => isTauri()

export async function loadNativeLibrarySnapshot(): Promise<NativeLibrarySnapshot> {
  return invoke<NativeLibrarySnapshot>('library_load_snapshot')
}

export async function markNativeLibraryMigrated(): Promise<void> {
  await invoke('library_mark_migrated')
}

export async function upsertNativeComics(comics: Comic[]): Promise<Record<string, number>> {
  if (!comics.length) return {}
  return invoke<Record<string, number>>('library_upsert_comics', { comics })
}

export async function deleteNativeComics(ids: string[]): Promise<void> {
  if (!ids.length) return
  await invoke('library_delete_comics', { ids })
}

export async function clearNativeLibrary(): Promise<void> {
  await invoke('library_clear_all')
}

export async function getNativeComicPagePaths(comicId: string, rootPath?: string): Promise<string[]> {
  return invoke<string[]>('library_get_page_paths', { comicId, rootPath })
}

export async function getNativeCoverDataUrl(comicId: string): Promise<string | undefined> {
  const result = await invoke<string | null>('library_get_cover_data_url', { comicId })
  return result || undefined
}

export async function putNativeBookmark(bookmark: Bookmark): Promise<void> {
  await invoke('library_put_bookmark', { bookmark })
}

export async function putNativeBookmarksBulk(bookmarks: Bookmark[]): Promise<void> {
  if (!bookmarks.length) return
  await invoke('library_put_bookmarks_bulk', { bookmarks })
}

export async function deleteNativeBookmark(id: string): Promise<void> {
  await invoke('library_delete_bookmark', { id })
}

export async function putNativeReadingSession(session: ReadingSession, maxPerComic?: number): Promise<void> {
  await invoke('library_put_session', { session, maxPerComic })
}

export async function putNativeReadingSessionsBulk(sessions: ReadingSession[]): Promise<void> {
  if (!sessions.length) return
  await invoke('library_put_sessions_bulk', { sessions })
}

export async function getNativeReadingSessions(): Promise<ReadingSession[]> {
  return invoke<ReadingSession[]>('library_get_sessions')
}

export interface PreparedFastOutcome {
  status: 'ok' | 'password_required' | 'error'
  sourcePath: string
  generatedId: string
  totalPages?: number
  comicInfo?: ComicInfoMeta | null
  error?: string | null
}

export interface ManifestRemapEntry {
  comicId: string
  oldRoot: string
  newRoot: string
}

export async function prepareNativeImports(candidates: NativeBookCandidate[]): Promise<PreparedBookOutcome[]> {
  if (!candidates.length) return []
  return invoke<PreparedBookOutcome[]>('prepare_native_imports', { candidates })
}

export async function prepareNativeImportsFast(candidates: NativeBookCandidate[]): Promise<PreparedFastOutcome[]> {
  if (!candidates.length) return []
  return invoke<PreparedFastOutcome[]>('prepare_native_imports_fast', { candidates })
}

export async function extractNativeBookCover(params: {
  comicId: string
  sourcePath: string
  kind: 'images' | 'archive'
  firstPagePath?: string
  coverId?: string
  shareWithIds?: string[]
  allowFolderCover?: boolean
}): Promise<number> {
  return invoke<number>('extract_book_cover', params)
}

export async function remapNativeManifestPrefix(remaps: ManifestRemapEntry[]): Promise<number> {
  if (!remaps.length) return 0
  return invoke<number>('library_remap_manifest_prefix', { remaps })
}
