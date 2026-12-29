<script setup lang="ts">
import type { ComicFormat } from '../types'
import Icon from './Icon.vue'
import UiTooltip from './ui/UiTooltip.vue'

defineProps<{
  title: string
  format: ComicFormat
  position: number
  total: number
  bookmarked: boolean
  locked: boolean
  fullscreen?: boolean
  translationEnabled?: boolean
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
}>()
</script>

<template>
  <header class="reader-top-bar glass-bar pointer-events-auto" role="toolbar" aria-label="阅读器导航栏">
    <UiTooltip text="返回书架" shortcut="Esc" side="bottom">
      <button type="button" class="icon-button" aria-label="返回书架" @click="emit('back')">
        <Icon name="arrow-left" :size="19" />
      </button>
    </UiTooltip>

    <div class="min-w-0 flex-1 px-1">
      <div class="truncate text-sm font-semibold text-[color:var(--text)]" :title="title">{{ title }}</div>
      <div class="reader-bar-format mt-0.5 text-xs font-semibold uppercase tracking-[0.08em] text-[color:var(--text-dim)]">
        {{ format === 'pdf' ? 'PDF' : '图片漫画' }}
      </div>
    </div>

    <UiTooltip text="跳转页码" side="bottom">
      <button type="button" class="reader-page-button" @click="emit('go')">
        <span class="tabular-nums">{{ position }} / {{ total }}</span>
        <span class="sr-only">页，点击跳转</span>
      </button>
    </UiTooltip>

    <UiTooltip :text="bookmarked ? '移除当前页书签' : '添加当前页书签'" shortcut="B" side="bottom">
      <button
        type="button"
        class="icon-button"
        :class="bookmarked ? 'reader-action-active' : ''"
        :aria-pressed="bookmarked"
        :aria-label="bookmarked ? '移除当前页书签' : '添加当前页书签'"
        @click="emit('bookmark')"
      >
        <Icon name="bookmark" :size="18" :filled="bookmarked" />
      </button>
    </UiTooltip>
    <UiTooltip text="本书书签" side="bottom">
      <button type="button" class="icon-button" aria-label="本书书签" @click="emit('bookmarks')">
        <Icon name="list-checks" :size="18" />
      </button>
    </UiTooltip>
    <UiTooltip text="页缩略图" side="bottom">
      <button type="button" class="icon-button" aria-label="打开页缩略图" @click="emit('thumbnails')">
        <Icon name="grid" :size="18" />
      </button>
    </UiTooltip>
    <UiTooltip :text="fullscreen ? '退出全屏' : '进入全屏'" shortcut="Ctrl+Shift+F" side="bottom">
      <button
        type="button"
        class="icon-button"
        :class="fullscreen ? 'reader-action-active' : ''"
        :aria-pressed="!!fullscreen"
        :aria-label="fullscreen ? '退出全屏' : '进入全屏'"
        @click="emit('fullscreen')"
      >
        <Icon :name="fullscreen ? 'minimize' : 'maximize'" :size="18" />
      </button>
    </UiTooltip>
    <UiTooltip text="切换翻译模式" shortcut="T" side="bottom">
      <button type="button" class="reader-translation-button" :class="translationEnabled ? 'reader-action-active' : ''" :aria-pressed="!!translationEnabled" @click="emit('translation')">
        <Icon name="languages" :size="18" /><span>翻译</span>
      </button>
    </UiTooltip>
    <UiTooltip text="阅读设置与色板" side="bottom">
      <button type="button" class="icon-button" aria-label="阅读设置" @click="emit('settings')">
        <Icon name="sliders-horizontal" :size="18" />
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
        <Icon name="pin" :size="18" :filled="locked" :class="locked ? '' : 'opacity-65'" />
      </button>
    </UiTooltip>
  </header>
</template>
