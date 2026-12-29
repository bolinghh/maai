import { invoke, isTauri } from '@tauri-apps/api/core'

export type MetadataSource = 'bangumi' | 'anilist'

export interface MetadataCandidate {
  source: MetadataSource
  id: string
  title: string
  series?: string
  author?: string
  summary?: string
  tags: string[]
  year?: number
  coverUrl?: string
}

export async function searchMangaMetadata(query: string, source: MetadataSource): Promise<MetadataCandidate[]> {
  if (!isTauri()) throw new Error('在线元数据刮削仅支持桌面版。')
  return invoke<MetadataCandidate[]>('search_manga_metadata', { query, source })
}

export async function fetchMetadataCover(url: string): Promise<string> {
  if (!isTauri()) throw new Error('在线封面下载仅支持桌面版。')
  return invoke<string>('fetch_metadata_cover', { url })
}

export async function saveMetadataCoverForComics(
  url: string,
  coverId: string,
  comicIds: string[],
): Promise<number> {
  if (!isTauri()) throw new Error('桌面端才支持直接保存共享封面。')
  return invoke<number>('save_metadata_cover_for_comics', { url, coverId, comicIds })
}
