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
