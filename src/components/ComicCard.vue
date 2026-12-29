<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Comic } from '../types'
import { useLibrary } from '../stores/library'
import Icon from './Icon.vue'
import UiContextMenu, { type ContextMenuEntry } from './ui/UiContextMenu.vue'
import { focusFirst, navigateMenu } from '../utils/focus'
import { sourceIssueLabel } from '../utils/library'
import { requestLazyCover } from '../services/coverQueue'

const props = defineProps<{ comic: Comic; compact?: boolean; selectable?: boolean; selected?: boolean; index?: number; isSeriesRep?: boolean; seriesComics?: Comic[] }>()
const emit = defineEmits<{
  (e: 'open', c: Comic): void
  (e: 'remove', id: string): void
  (e: 'edit', comic: Comic): void
  (e: 'reset', id: string): void
  (e: 'favorite', id: string): void
  (e: 'rescan', id: string): void
  (e: 'relink', id: string): void
  (e: 'delete-source', comic: Comic): void
  (e: 'reveal-source', comic: Comic): void
  (e: 'toggle', id: string, shiftKey?: boolean): void
}>()
const menuOpen = ref(false)
const lib = useLibrary()
const coverUrl = ref('')
let coverGeneration = 0
const menuTrigger = ref<HTMLButtonElement>()
const menuEl = ref<HTMLElement>()
const menuStyle = ref<Record<string, string>>({})

const badge = computed(() => {
  if (props.comic.format === 'pdf') return 'PDF'
  const loc = props.comic.source.path || ''
  const ext = loc.split('.').pop()?.toUpperCase()
  if (ext && ['CBZ', 'CBR', 'CB7', 'ZIP', 'RAR', '7Z', 'EPUB', 'MOBI', 'AZW3'].includes(ext)) return ext
  return '图片'
})
const progress = computed(() =>
  props.comic.totalPages ? Math.min(100, Math.round((props.comic.lastPosition / props.comic.totalPages) * 100)) : 0
)
const readingProgress = computed(() =>
  props.comic.lastReadAt > 0 && !!props.comic.totalPages
    ? `，已读 ${props.comic.lastPosition} / ${props.comic.totalPages} 页，${progress.value}%`
    : ''
)

const contextMenuItems = computed<ContextMenuEntry[]>(() => {
  const c = props.comic
  const isNative = c.source.type === 'native-dir' || c.source.type === 'native-file'
  const issue = sourceIssueLabel(c.source)
  const items: ContextMenuEntry[] = [
    { type: 'item', label: c.lastReadAt > 0 ? '继续阅读' : '开始阅读', icon: 'book-open', action: () => emit('open', c) },
    { type: 'item', label: '编辑书目', icon: 'edit', action: () => emit('edit', c) },
    { type: 'item', label: c.favorite ? '取消收藏' : '加入收藏', icon: 'star', filled: !!c.favorite, action: () => emit('favorite', c.id) },
    { type: 'item', label: '重置阅读进度', icon: 'refresh', action: () => emit('reset', c.id) },
  ]
  if (c.source.type === 'native-dir' || isNative || issue) {
    items.push({ type: 'separator' })
    if (c.source.type === 'native-dir') {
      items.push({ type: 'item', label: '重新扫描目录', icon: 'scan-line', action: () => emit('rescan', c.id) })
    }
    if (isNative) {
      items.push({ type: 'item', label: '在资源管理器中显示', icon: 'folder-open', action: () => emit('reveal-source', c) })
      items.push({ type: 'item', label: '重新关联来源', icon: 'folder-up', action: () => emit('relink', c.id) })
    } else if (issue) {
      items.push({
        type: 'item',
        label: c.source.type === 'input' || c.source.type === 'web-cache' ? '重新导入' : '重新授权',
        icon: 'folder-up',
        action: () => emit('relink', c.id),
      })
    }
  }
  items.push({ type: 'separator' })
  if (isNative) {
    items.push({ type: 'item', label: '删除源文件', icon: 'trash-2', danger: true, action: () => emit('delete-source', c) })
  }
  items.push({ type: 'item', label: '移出书架', icon: 'trash-2', danger: true, action: () => emit('remove', c.id) })
  return items
})

function activate(event: MouseEvent) {
  props.selectable ? emit('toggle', props.comic.id, event.shiftKey) : emit('open', props.comic)
}

function positionMenu() {
  const trigger = menuTrigger.value
  if (!trigger) return
  const rect = trigger.getBoundingClientRect()
  const width = 176
  const viewportGap = 12
  const height = menuEl.value?.offsetHeight || 220
  const left = Math.min(
    Math.max(viewportGap, rect.right - width),
    Math.max(viewportGap, window.innerWidth - width - viewportGap),
  )
  let top = rect.bottom + 6
  if (top + height > window.innerHeight - viewportGap) top = Math.max(viewportGap, rect.top - height - 6)
  menuStyle.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` }
}

async function toggleMenu() {
  menuOpen.value = !menuOpen.value
  if (menuOpen.value) {
    positionMenu()
    await nextTick()
    positionMenu()
    focusFirst(menuEl.value)
  }
}

function closeMenu(restoreFocus = true) {
  menuOpen.value = false
  if (restoreFocus) nextTick(() => menuTrigger.value?.focus())
}

function onOutsidePointer(event: PointerEvent) {
  const target = event.target as Node
  if (!menuEl.value?.contains(target) && !menuTrigger.value?.contains(target)) closeMenu(false)
}

function onViewportChange() {
  if (menuOpen.value) closeMenu(false)
}

watch(menuOpen, (open) => {
  if (open) {
    window.addEventListener('pointerdown', onOutsidePointer, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
  } else {
    window.removeEventListener('pointerdown', onOutsidePointer, true)
    window.removeEventListener('resize', onViewportChange)
    window.removeEventListener('scroll', onViewportChange, true)
  }
})

const cardEl = ref<HTMLElement>()
let coverObserver: IntersectionObserver | null = null
let acquiredCoverId: string | null = null
watch(
  [() => props.comic.id, () => props.comic.cover, () => props.comic.coverRev, () => props.comic.coverId] as const,
  async ([id, cover, coverRev, coverId]) => {
    const generation = ++coverGeneration
    const prevId = acquiredCoverId
    acquiredCoverId = null
    if (prevId) lib.releaseCoverUrl(prevId)
    const url = await lib.acquireCoverUrl(id, cover, coverRev, coverId)
    if (generation === coverGeneration) {
      acquiredCoverId = id
      coverUrl.value = url
    } else {
      lib.releaseCoverUrl(id)
    }
  },
  { immediate: true },
)

onMounted(() => {
  if (props.comic.coverRev || props.comic.cover || !cardEl.value || typeof IntersectionObserver === 'undefined') return
  coverObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        requestLazyCover(props.comic, {
          priority: 'high',
          isSeriesRep: props.isSeriesRep,
          seriesComics: props.seriesComics,
        })
        coverObserver?.disconnect()
        coverObserver = null
      }
    },
    { rootMargin: '240px 0px' },
  )
  coverObserver.observe(cardEl.value)
})

onBeforeUnmount(() => {
  coverObserver?.disconnect()
  coverObserver = null
  coverGeneration++
  if (acquiredCoverId) {
    lib.releaseCoverUrl(acquiredCoverId)
    acquiredCoverId = null
  }
  window.removeEventListener('pointerdown', onOutsidePointer, true)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange, true)
})
</script>

<template>
  <UiContextMenu :items="contextMenuItems" :disabled="selectable">
  <article ref="cardEl" class="comic-card group relative" :class="{ 'comic-card--compact': compact, 'is-selected': selected, 'has-progress': comic.lastReadAt > 0 && !!comic.totalPages }">
    <button type="button" class="comic-card__body" :aria-label="selectable ? `${selected ? '取消选择' : '选择'} ${comic.title}` : `打开 ${comic.title}${readingProgress}`" :aria-pressed="selectable ? !!selected : undefined" @click="activate">
      <div class="comic-card__cover">
        <img v-if="coverUrl" :src="coverUrl" :alt="`${comic.title} 封面`" loading="lazy" decoding="async" />
        <div v-else class="comic-card__placeholder"><Icon name="book-open" :size="compact ? 24 : 36" :stroke-width="1.4" /></div>
        <span v-if="selectable" class="comic-card__selection" :class="{ 'is-selected': selected }" aria-hidden="true"><Icon v-if="selected" name="check" :size="15" /></span>
        <span v-else-if="comic.favorite && !compact" class="comic-card__fav" title="已收藏" aria-label="已收藏"><Icon name="star" :size="12" filled trigger="none" /></span>
        <span v-if="sourceIssueLabel(comic.source)" class="comic-card__source-issue"><Icon name="alert-triangle" :size="13" />{{ sourceIssueLabel(comic.source) }}</span>
        <div v-if="!compact && comic.totalPages && comic.lastReadAt > 0" class="comic-card__cover-progress" aria-hidden="true"><span :style="{ width: progress + '%' }" /></div>
      </div>
      <div class="comic-card__info">
        <h3 :title="comic.title">{{ comic.title }}</h3>
        <div v-if="!compact && comic.lastReadAt > 0 && comic.totalPages" class="comic-card__reading tabular-nums"><span>已读 {{ comic.lastPosition }} / {{ comic.totalPages }}</span><strong>{{ progress }}%</strong></div>
        <p v-else-if="!compact">{{ badge }} · {{ comic.totalPages ? `${comic.totalPages} 页` : '页数未知' }}</p>
        <p v-else class="tabular-nums">{{ comic.lastPosition }} / {{ comic.totalPages || '—' }} 页 · {{ progress }}%</p>
        <div v-if="compact && comic.totalPages" class="comic-card__progress" aria-hidden="true"><span :style="{ width: progress + '%' }" /></div>
        <span v-if="compact" class="comic-card__continue">继续阅读<Icon name="arrow-right" :size="13" /></span>
      </div>
    </button>
    <button v-if="!selectable" ref="menuTrigger" type="button" class="comic-card__menu" :aria-label="`${comic.title} 的管理菜单`" title="管理漫画" aria-haspopup="menu" :aria-expanded="menuOpen" @click.stop="toggleMenu"><Icon name="more-horizontal" :size="17" /></button>
  </article>
  </UiContextMenu>

  <Teleport to="body">
    <Transition name="library-menu">
    <div
      v-if="menuOpen && !selectable"
      ref="menuEl"
      class="import-menu fixed z-[100] w-44"
      :style="menuStyle"
      role="menu"
      @keydown="navigateMenu($event, menuEl)"
      @keydown.esc.stop.prevent="closeMenu(true)"
    >
      <button type="button" class="import-menu__item" role="menuitem" @click="closeMenu(false); emit('open', comic)"><Icon name="book-open" :size="15" /> {{ comic.lastReadAt > 0 ? '继续阅读' : '开始阅读' }}</button>
      <button type="button" class="import-menu__item" role="menuitem" @click="closeMenu(false); emit('edit', comic)"><Icon name="edit" :size="15" /> 编辑书目</button>
      <button type="button" class="import-menu__item" role="menuitem" @click="closeMenu(); emit('favorite', comic.id)"><Icon name="star" :size="15" :filled="!!comic.favorite" /> {{ comic.favorite ? '取消收藏' : '加入收藏' }}</button>
      <button type="button" class="import-menu__item" role="menuitem" @click="closeMenu(); emit('reset', comic.id)"><Icon name="refresh" :size="15" /> 重置进度</button>
      <div class="ui-menu-sep" role="separator" />
      <button v-if="comic.source.type === 'native-dir'" type="button" class="import-menu__item" role="menuitem" @click="closeMenu(); emit('rescan', comic.id)"><Icon name="scan-line" :size="16" /> 重新扫描</button>
      <button v-if="comic.source.type === 'native-dir' || comic.source.type === 'native-file'" type="button" class="import-menu__item" role="menuitem" @click="closeMenu(); emit('reveal-source', comic)"><Icon name="folder-open" :size="15" /> 在资源管理器中显示</button>
      <button v-if="comic.source.type === 'native-dir' || comic.source.type === 'native-file'" type="button" class="import-menu__item" role="menuitem" @click="closeMenu(); emit('relink', comic.id)"><Icon name="folder-up" :size="15" /> 重新关联</button>
      <button v-else-if="sourceIssueLabel(comic.source)" type="button" class="import-menu__item" role="menuitem" @click="closeMenu(); emit('relink', comic.id)"><Icon name="folder-up" :size="16" /> {{ comic.source.type === 'input' || comic.source.type === 'web-cache' ? '重新导入' : '重新授权' }}</button>
      <button v-if="comic.source.type === 'native-dir' || comic.source.type === 'native-file'" type="button" class="import-menu__item is-danger" role="menuitem" @click="closeMenu(); emit('delete-source', comic)"><Icon name="trash-2" :size="16" /> 删除源文件</button>
      <button type="button" class="import-menu__item is-danger" role="menuitem" @click="closeMenu(); emit('remove', comic.id)"><Icon name="trash-2" :size="16" /> 移出书架</button>
    </div>
    </Transition>
  </Teleport>
</template>
