import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type { ReaderFile } from '../types'
import { closeBrowserArchiveFiles } from './archiveReader'
import { getArchivePasswords, rememberArchivePassword } from './credentials'
import { promptDialog } from '../composables/useDialog'

interface NativePageMeta {
  index: number
  name: string
  mime: string
  size: number
}

interface NativeReaderSession {
  token: string
  kind: 'images' | 'archive' | 'pdf'
  pages: NativePageMeta[]
  documentUrl?: string
}

export interface NativeCacheStats {
  bytes: number
  files: number
  limitBytes: number
}

export interface NativeSourceChange {
  root: string
  paths: string[]
}

function resourceOrigin() {
  return /Windows|Android/i.test(navigator.userAgent)
    ? 'http://manga-resource.localhost'
    : 'manga-resource://localhost'
}

function resourceUrl(token: string, variant: 'page' | 'thumb' | 'document', index?: number) {
  const suffix = index === undefined ? '' : `/${index}`
  return `${resourceOrigin()}/${token}/${variant}${suffix}`
}

export async function openNativeReaderSource(path: string, pagePaths?: string[], password?: string): Promise<ReaderFile[]> {
  if (!isTauri()) return []
  const session = await invoke<NativeReaderSession>('open_reader_source', { path, pagePaths, password })
  if (session.kind === 'pdf') {
    const documentUrl = session.documentUrl || resourceUrl(session.token, 'document')
    return [{
      kind: 'native-resource',
      name: path.split(/[\\/]/).pop() || path,
      type: 'application/pdf',
      sourceToken: session.token,
      pageIndex: 0,
      url: documentUrl,
      thumbnailUrl: '',
      documentUrl,
    }]
  }
  return session.pages.map((page) => ({
    kind: 'native-resource',
    name: page.name,
    type: page.mime,
    size: page.size,
    sourceToken: session.token,
    pageIndex: page.index,
    url: resourceUrl(session.token, 'page', page.index),
    thumbnailUrl: resourceUrl(session.token, 'thumb', page.index),
  }))
}

function extractPasswordError(err: unknown): string | null {
  const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : ''
  return msg.startsWith('PASSWORD_REQUIRED:') ? msg.slice('PASSWORD_REQUIRED:'.length) || '此压缩包已加密，请输入解压密码。' : null
}

export async function openNativeSourceWithPassword(path: string, pagePaths?: string[]): Promise<ReaderFile[]> {
  try {
    return await openNativeReaderSource(path, pagePaths)
  } catch (err) {
    const firstHint = extractPasswordError(err)
    if (!firstHint) throw err
    const saved = await getArchivePasswords()
    for (const pw of saved) {
      try {
        return await openNativeReaderSource(path, pagePaths, pw)
      } catch (nextErr) {
        if (!extractPasswordError(nextErr)) throw nextErr
      }
    }
    const name = path.split(/[\\/]/).pop() || path
    let hint = firstHint
    for (let attempt = 0; attempt < 5; attempt++) {
      const result = await promptDialog({
        title: '需要解压密码',
        message: `${name}\n${hint}`,
        inputType: 'password',
        placeholder: '输入压缩包密码',
        confirmText: '解锁打开',
        checkboxLabel: '记住此密码到系统常用密码本',
        defaultChecked: true,
      })
      if (!result) throw new Error('已取消打开加密压缩包。')
      const pw = result.value
      if (!pw) {
        hint = '密码不能为空，请重新输入。'
        continue
      }
      try {
        const files = await openNativeReaderSource(path, pagePaths, pw)
        if (result.checked) await rememberArchivePassword(pw).catch(() => undefined)
        return files
      } catch (retryErr) {
        const nextHint = extractPasswordError(retryErr)
        if (!nextHint) throw retryErr
        hint = nextHint
      }
    }
    throw new Error('多次密码尝试失败，已取消打开。')
  }
}

export async function closeNativeReaderFiles(files: ReaderFile[]) {
  closeBrowserArchiveFiles(files)
  if (!isTauri()) return
  const tokens = new Set(files.filter((file) => file.kind === 'native-resource').map((file) => file.sourceToken))
  await Promise.all([...tokens].map((token) => invoke('close_reader_source', { token }).catch(() => undefined)))
}

export async function getNativeCacheStats(): Promise<NativeCacheStats> {
  if (!isTauri()) return { bytes: 0, files: 0, limitBytes: 0 }
  return invoke<NativeCacheStats>('get_cache_stats')
}

export async function clearNativeReaderCache(scope?: string) {
  if (isTauri()) await invoke('clear_reader_cache', { scope })
}

export async function watchNativeLibraryRoot(path: string) {
  if (isTauri()) await invoke('watch_library_root', { path })
}

export async function unwatchNativeLibraryRoot(path: string) {
  if (isTauri()) await invoke('unwatch_library_root', { path })
}

export async function listenNativeSourceChanges(callback: (change: NativeSourceChange) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => {}
  return listen<NativeSourceChange>('library-source-change', (event) => callback(event.payload))
}

export interface ComicInfoMeta {
  title?: string
  series?: string
  number?: string
  writer?: string
  penciller?: string
  summary?: string
  genre?: string
  tags?: string
  manga?: string
  languageIso?: string
  year?: number
  pageCount?: number
}

export async function readNativeComicInfo(path: string): Promise<ComicInfoMeta | null> {
  if (!isTauri()) return null
  try {
    return await invoke<ComicInfoMeta | null>('read_comic_info', { path })
  } catch {
    return null
  }
}

export async function writeNativeComicInfo(path: string, meta: ComicInfoMeta): Promise<string> {
  if (!isTauri()) throw new Error('写入 ComicInfo.xml 仅支持桌面版。')
  return invoke<string>('write_comic_info', { path, meta })
}
