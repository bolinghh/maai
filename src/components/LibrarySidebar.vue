<script setup lang="ts">
import { computed } from 'vue'
import type { Comic } from '../types'
import { tagLabel } from '../stores/library'
import Icon from './Icon.vue'
import BrandMark from './BrandMark.vue'
import ThemeToggle from './ThemeToggle.vue'
import PalettePicker from './PalettePicker.vue'

type Shelf = 'all' | 'unread' | 'reading' | 'completed' | 'favorite' | 'translated' | 'source-issues'
const props = defineProps<{
  comics: Comic[]
  shelf: Shelf
  tags: string[]
  activeTag: string | null
  activeJobs: number
  drawerOpen: boolean
  translatedIds?: Set<string>
}>()
const emit = defineEmits<{
  (e: 'shelf', value: Shelf): void
  (e: 'tag', value: string | null): void
  (e: 'bookmarks'): void
  (e: 'jobs'): void
  (e: 'close'): void
}>()
const shelves: { value: Shelf; label: string; icon: string }[] = [
  { value: 'all', label: '全部漫画', icon: 'grid' },
  { value: 'unread', label: '未开始', icon: 'book-open' },
  { value: 'reading', label: '阅读中', icon: 'clock' },
  { value: 'completed', label: '已完成', icon: 'check' },
  { value: 'favorite', label: '收藏', icon: 'star' },
  { value: 'translated', label: '已翻译', icon: 'languages' },
  { value: 'source-issues', label: '来源异常', icon: 'alert-triangle' },
]
const counts = computed(() => {
  const result = { all: props.comics.length, unread: 0, reading: 0, completed: 0, favorite: 0, translated: 0, 'source-issues': 0 }
  for (const c of props.comics) {
    const isCompleted = !!c.totalPages && c.totalPages > 0 && c.lastPosition >= c.totalPages
    if (isCompleted) result.completed++
    else if (c.lastReadAt <= 0) result.unread++
    else result.reading++
    if (c.favorite) result.favorite++
    if (props.translatedIds?.has(c.id)) result.translated++
    if (c.source.status && c.source.status !== 'available') result['source-issues']++
  }
  return result
})
const tagCounts = computed(() => {
  const map = new Map<string, number>()
  for (const c of props.comics) {
    for (const t of c.tags) map.set(t, (map.get(t) || 0) + 1)
  }
  return map
})
</script>

<template>
  <div class="sidebar-brand">
    <BrandMark />
    <div class="sidebar-brand-text">
      <strong>Maai</strong>
      <span class="sidebar-brand-sub">间合</span>
    </div>
    <button v-if="drawerOpen" type="button" class="icon-button sidebar-close" aria-label="关闭侧栏" @click="emit('close')"><Icon name="x" /></button>
  </div>
  <div class="sidebar-scroll">
    <nav class="sidebar-section" aria-label="书架分类">
      <p class="sidebar-label">书架</p>
      <button v-for="item in shelves" :key="item.value" type="button" class="sidebar-item" :class="{ 'is-active': shelf === item.value }" :aria-pressed="shelf === item.value" @click="emit('shelf', item.value)">
        <Icon :name="item.icon" :size="18" :stroke-width="1.7" trigger="parent" /><span>{{ item.label }}</span><span v-if="counts[item.value]" class="sidebar-count">{{ counts[item.value] }}</span>
      </button>
    </nav>
    <nav class="sidebar-section" aria-label="阅读工具">
      <p class="sidebar-label">阅读工具</p>
      <button type="button" class="sidebar-item" @click="emit('bookmarks')"><Icon name="bookmark" :size="18" :stroke-width="1.7" trigger="parent" /><span>书签</span></button>
      <button type="button" class="sidebar-item" @click="emit('jobs')"><Icon name="languages" :size="18" :stroke-width="1.7" trigger="parent" /><span>翻译任务</span><span v-if="activeJobs" class="sidebar-count">{{ activeJobs }}</span></button>
    </nav>
    <nav v-if="tags.length" class="sidebar-section" aria-label="标签筛选">
      <p class="sidebar-label">标签</p>
      <button type="button" class="sidebar-item" :class="{ 'is-active': activeTag === null }" :aria-pressed="activeTag === null" @click="emit('tag', null)"><Icon name="tag" :size="17" :stroke-width="1.7" trigger="parent" /><span>全部标签</span></button>
      <button v-for="tag in tags" :key="tag" type="button" class="sidebar-item" :class="{ 'is-active': activeTag === tag }" :aria-pressed="activeTag === tag" :title="tagLabel(tag)" @click="emit('tag', tag)">
        <span class="sidebar-tag-dot" aria-hidden="true" />
        <span>{{ tagLabel(tag) }}</span>
        <span v-if="tagCounts.get(tag)" class="sidebar-count">{{ tagCounts.get(tag) }}</span>
      </button>
    </nav>
  </div>
  <div class="sidebar-footer">
    <div class="sidebar-appearance-head">
      <span class="sidebar-label">外观</span>
      <PalettePicker compact />
    </div>
    <ThemeToggle />
  </div>
</template>
