import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type { MetadataSource } from '../services/metadata'

export type SeriesGroupingMode = 'smart' | 'folder' | 'title'
export type CoverLoadStrategy = 'lazy' | 'series-only'

const KEY = 'mangareader.libraryPrefs'

interface PersistedLibraryPrefs {
  seriesGroupingMode: SeriesGroupingMode
  coverStrategy: CoverLoadStrategy
  autoScrapeCovers: boolean
  autoScrapeSource: MetadataSource
}

const defaults: PersistedLibraryPrefs = {
  seriesGroupingMode: 'smart',
  coverStrategy: 'lazy',
  autoScrapeCovers: false,
  autoScrapeSource: 'bangumi',
}

function loadPrefs(): PersistedLibraryPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<PersistedLibraryPrefs>
    return {
      seriesGroupingMode: raw.seriesGroupingMode === 'folder' || raw.seriesGroupingMode === 'title' ? raw.seriesGroupingMode : 'smart',
      coverStrategy: raw.coverStrategy === 'series-only' ? 'series-only' : 'lazy',
      autoScrapeCovers: !!raw.autoScrapeCovers,
      autoScrapeSource: raw.autoScrapeSource === 'anilist' ? 'anilist' : 'bangumi',
    }
  } catch {
    return { ...defaults }
  }
}

export const useLibraryPrefs = defineStore('libraryPrefs', () => {
  const initial = loadPrefs()
  const seriesGroupingMode = ref<SeriesGroupingMode>(initial.seriesGroupingMode)
  const coverStrategy = ref<CoverLoadStrategy>(initial.coverStrategy)
  const autoScrapeCovers = ref<boolean>(initial.autoScrapeCovers)
  const autoScrapeSource = ref<MetadataSource>(initial.autoScrapeSource)

  watch([seriesGroupingMode, coverStrategy, autoScrapeCovers, autoScrapeSource], () => {
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify({
          seriesGroupingMode: seriesGroupingMode.value,
          coverStrategy: coverStrategy.value,
          autoScrapeCovers: autoScrapeCovers.value,
          autoScrapeSource: autoScrapeSource.value,
        }),
      )
    } catch {
      /* ignore */
    }
  })

  return {
    seriesGroupingMode,
    coverStrategy,
    autoScrapeCovers,
    autoScrapeSource,
  }
})
