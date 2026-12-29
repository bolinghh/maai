<script setup lang="ts">
import { computed } from 'vue'
import type { Comic, ComicFormat } from '../types'
import Icon from './Icon.vue'
import UiTooltip from './ui/UiTooltip.vue'
import UiDropdownMenu, { type DropdownMenuEntry } from './ui/UiDropdownMenu.vue'

const props = defineProps<{
  title: string
  format: ComicFormat
  position: number
  total: number
  bookmarked: boolean
  locked: boolean
  fullscreen?: boolean
  translationEnabled?: boolean
  chapters?: Comic[]
  currentComicId?: string
}>()

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'go'): void
  (e: 'bookmark'): void
  (e: 'bookmarks'): void
  (e: 'thumbnails'): void
  (e: 'fullscreen'): void
  (e: 'settings'): void
  (e: 'toggle-lock'): void
  (e: 'translation'): void
  (e: 'select-chapter', comic: Comic): void
  (e: 'set-cover'): void
}>()

const hasChapters = computed(() => (props.chapters?.length ?? 0) > 1)
const chapterItems = computed<DropdownMenuEntry[]>(() => {
  if (!hasChapters.value || !props.chapters) return []
  return [
    { type: 'label', label: `同系列章节（共 ${props.chapters.length} 话）` },
    ...props.chapters.map((c) => ({
      type: 'item' as const,
      label: c.title,
      description: c.id === props.currentComicId ? '当前正在阅读' : c.lastReadAt > 0 && c.totalPages ? `已读 ${Math.min(100, Math.round((c.lastPosition / c.totalPages) * 100))}%` : undefined,
      icon: c.id === props.currentComicId ? 'check' : 'book-open',
      action: () => { if (c.id !== props.currentComicId) emit('select-chapter', c) },
    })),
  ]
})
</script>

<template>
  <header class="reader-top-bar glass-bar pointer-events-auto" role="toolbar" aria-label="阅读器导航栏">
    <UiTooltip text="返回书架" shortcut="Esc" side="bottom">
      <button type="button" class="icon-button" aria-label="返回书架" @click="emit('back')">
        <Icon name="arrow-left" :size="18" trigger="parent" />
      </button>
    </UiTooltip>

    <div class="min-w-0 flex-1 px-1">
      <UiDropdownMenu v-if="hasChapters" :items="chapterItems" align="start" content-class="w-72 max-h-80 overflow-y-auto">
        <button type="button" class="flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition hover:bg-[color:var(--wash)]" :title="`切换章节：${title}`">
          <span class="truncate text-sm font-semibold text-[color:var(--text)]">{{ title }}</span>
          <Icon name="chevron-down" :size="13" class="shrink-0 text-[color:var(--text-dim)]" />
        </button>
      </UiDropdownMenu>
      <div v-else class="truncate text-sm font-semibold text-[color:var(--text)]" :title="title">{{ title }}</div>
      <div class="reader-bar-format mt-0.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--text-dim)]">
        {{ format === 'pdf' ? 'PDF' : '图片漫画' }}
      </div>
    </div>

    <UiTooltip text="跳转页码" shortcut="J" side="bottom">
      <button type="button" class="reader-page-button" @click="emit('go')">
        <span class="tabular-nums">{{ position }} / {{ total }}</span>
        <span class="sr-only">页，点击跳转</span>
      </button>
    </UiTooltip>

    <div class="reader-dock-divider" />

    <UiTooltip :text="bookmarked ? '移除当前页书签' : '添加当前页书签'" shortcut="B" side="bottom">
      <button
        type="button"
        class="icon-button"
        :class="bookmarked ? 'reader-action-active' : ''"
        :aria-pressed="bookmarked"
        :aria-label="bookmarked ? '移除当前页书签' : '添加当前页书签'"
        @click="emit('bookmark')"
      >
        <Icon name="bookmark" :size="17" :filled="bookmarked" trigger="parent" />
      </button>
    </UiTooltip>
    <UiTooltip text="本书书签" side="bottom">
      <button type="button" class="icon-button" aria-label="本书书签" @click="emit('bookmarks')">
        <Icon name="list-checks" :size="17" trigger="parent" />
      </button>
    </UiTooltip>
    <UiTooltip text="页缩略图" shortcut="M" side="bottom">
      <button type="button" class="icon-button" aria-label="打开页缩略图" @click="emit('thumbnails')">
        <Icon name="grid" :size="17" trigger="parent" />
      </button>
    </UiTooltip>
    <UiTooltip text="将当前页设为本书封面" side="bottom">
      <button type="button" class="icon-button" aria-label="将当前页设为本书封面" @click="emit('set-cover')">
        <Icon name="image" :size="17" trigger="parent" />
      </button>
    </UiTooltip>

    <div class="reader-dock-divider" />

    <UiTooltip text="切换翻译模式" shortcut="T" side="bottom">
      <button type="button" class="reader-translation-button" :class="translationEnabled ? 'reader-action-active' : ''" :aria-pressed="!!translationEnabled" @click="emit('translation')">
        <Icon name="languages" :size="17" trigger="parent" /><span>翻译</span>
      </button>
    </UiTooltip>
    <UiTooltip :text="fullscreen ? '退出全屏' : '进入全屏'" shortcut="F11" side="bottom">
      <button
        type="button"
        class="icon-button"
        :class="fullscreen ? 'reader-action-active' : ''"
        :aria-pressed="!!fullscreen"
        :aria-label="fullscreen ? '退出全屏' : '进入全屏'"
        @click="emit('fullscreen')"
      >
        <Icon :name="fullscreen ? 'minimize' : 'maximize'" :size="17" trigger="parent" />
      </button>
    </UiTooltip>
    <UiTooltip text="阅读设置与色板" side="bottom">
      <button type="button" class="icon-button" aria-label="阅读设置" @click="emit('settings')">
        <Icon name="sliders-horizontal" :size="17" trigger="parent" />
      </button>
    </UiTooltip>
    <UiTooltip :text="locked ? '取消固定控制栏' : '固定控制栏'" side="bottom">
      <button
        type="button"
        class="icon-button"
        :class="locked ? 'reader-action-active' : ''"
        :aria-label="locked ? '取消固定控制栏' : '固定控制栏'"
        :aria-pressed="locked"
        @click="emit('toggle-lock')"
      >
        <Icon name="pin" :size="17" :filled="locked" :class="locked ? '' : 'opacity-65'" trigger="parent" />
      </button>
    </UiTooltip>
  </header>
</template>
