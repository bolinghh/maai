<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Comic } from '../types'
import { useLibrary } from '../stores/library'
import { requestLazyCover } from '../services/coverQueue'
import Icon from './Icon.vue'

const props = defineProps<{ comic: Comic; alt?: string; isSeriesRep?: boolean; seriesComics?: Comic[] }>()
const library = useLibrary()
const rootEl = ref<HTMLElement>()
const url = ref('')
let generation = 0
let acquiredId: string | null = null
let observer: IntersectionObserver | null = null

watch(
  [() => props.comic.id, () => props.comic.cover, () => props.comic.coverRev, () => props.comic.coverId] as const,
  async ([id, cover, coverRev, coverId]) => {
    const current = ++generation
    const prevId = acquiredId
    acquiredId = null
    if (prevId) library.releaseCoverUrl(prevId)
    const resolved = await library.acquireCoverUrl(id, cover, coverRev, coverId)
    if (current === generation) {
      acquiredId = id
      url.value = resolved
    } else {
      library.releaseCoverUrl(id)
    }
  },
  { immediate: true },
)

onMounted(() => {
  if (props.comic.coverRev || props.comic.cover || !rootEl.value || typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        requestLazyCover(props.comic, {
          priority: 'high',
          isSeriesRep: props.isSeriesRep,
          seriesComics: props.seriesComics,
        })
        observer?.disconnect()
        observer = null
      }
    },
    { rootMargin: '260px 0px' },
  )
  observer.observe(rootEl.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  generation++
  if (acquiredId) {
    library.releaseCoverUrl(acquiredId)
    acquiredId = null
  }
})
</script>

<template>
  <div ref="rootEl" class="h-full w-full">
    <img v-if="url" :src="url" loading="lazy" decoding="async" class="h-full w-full object-cover" :alt="alt || `${comic.title} 封面`" />
    <div v-else class="grid h-full w-full place-items-center text-[color:var(--text-dim)]"><Icon name="book-open" :size="22" /></div>
  </div>
</template>
