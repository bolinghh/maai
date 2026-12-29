<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { Comic } from '../types'
import ComicCover from './ComicCover.vue'
import Icon from './Icon.vue'
import UiContextMenu, { type ContextMenuEntry } from './ui/UiContextMenu.vue'
import { focusFirst, navigateMenu } from '../utils/focus'

const props = defineProps<{
  series: string
  comic: Comic
  comics?: Comic[]
  count: number
  expanded: boolean
  panelId: string
  hasNativeSource?: boolean
  nativeCount?: number
  progressPct?: number
  unreadCount?: number
}>()
const emit = defineEmits<{
  (e: 'toggle'): void
  (e: 'detail'): void
  (e: 'remove-series'): void
  (e: 'delete-series-source'): void
}>()

const menuOpen = ref(false)
const menuTrigger = ref<HTMLButtonElement>()
const menuEl = ref<HTMLElement>()
const menuStyle = ref<Record<string, string>>({})

const contextMenuItems = computed<ContextMenuEntry[]>(() => {
  const items: ContextMenuEntry[] = [
    { type: 'item', label: props.expanded ? '收起章节' : '展开章节', icon: 'layers', action: () => emit('toggle') },
    { type: 'item', label: '系列详情与刮削', icon: 'globe', action: () => emit('detail') },
    { type: 'separator' },
  ]
  if (props.hasNativeSource) {
    items.push({
      type: 'item',
      label: `删除源文件${props.nativeCount && props.nativeCount < props.count ? `（${props.nativeCount} 话）` : ''}`,
      icon: 'trash-2',
      danger: true,
      action: () => emit('delete-series-source'),
    })
  }
  items.push({
    type: 'item',
    label: `移出合集（${props.count} 话）`,
    icon: 'trash-2',
    danger: true,
    action: () => emit('remove-series'),
  })
  return items
})

function positionMenu() {
  const trigger = menuTrigger.value
  if (!trigger) return
  const rect = trigger.getBoundingClientRect()
  const width = 192
  const viewportGap = 12
  const height = menuEl.value?.offsetHeight || 160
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

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onOutsidePointer, true)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange, true)
})
</script>

<template>
  <UiContextMenu :items="contextMenuItems">
  <article class="series-card-wrap group relative">
    <button
      type="button"
      class="series-card"
      :class="{ 'is-expanded': expanded }"
      :aria-label="`${expanded ? '收起' : '展开'} ${series}，${count} 话`"
      :aria-expanded="expanded"
      :aria-controls="panelId"
      @click="emit('toggle')"
    >
      <div class="series-card__stack">
        <div class="series-card__cover">
          <ComicCover :comic="comic" :alt="`${series} 系列封面`" :is-series-rep="true" :series-comics="comics" />
          <div v-if="progressPct && progressPct > 0" class="comic-card__cover-progress" aria-hidden="true"><span :style="{ width: progressPct + '%' }" /></div>
        </div>
        <span class="series-card__badge"><Icon name="layers" :size="13" />{{ count }} 话</span>
      </div>
      <div class="series-card__info">
        <h3 :title="series">{{ series }}</h3>
        <p class="tabular-nums">
          <span>{{ expanded ? '收起章节' : (progressPct && progressPct > 0 ? `已读 ${progressPct}%` : '查看系列') }}</span>
          <Icon :name="expanded ? 'chevron-up' : 'chevron-down'" :size="14" />
        </p>
      </div>
    </button>
    <button
      ref="menuTrigger"
      type="button"
      class="series-card__menu"
      :aria-label="`${series} 合集的管理菜单`"
      title="管理合集"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      @click.stop="toggleMenu"
    >
      <Icon name="more-horizontal" :size="17" />
    </button>
  </article>
  </UiContextMenu>

  <Teleport to="body">
    <Transition name="library-menu">
      <div
        v-if="menuOpen"
        ref="menuEl"
        class="import-menu fixed z-[100] w-48"
        :style="menuStyle"
        role="menu"
        @keydown="navigateMenu($event, menuEl)"
        @keydown.esc.stop.prevent="closeMenu(true)"
      >
        <button type="button" class="import-menu__item" role="menuitem" @click="closeMenu(false); emit('detail')">
          <Icon name="globe" :size="16" /> 系列详情与刮削
        </button>
        <button
          v-if="hasNativeSource"
          type="button"
          class="import-menu__item is-danger"
          role="menuitem"
          @click="closeMenu(); emit('delete-series-source')"
        >
          <Icon name="trash-2" :size="16" /> 删除源文件{{ nativeCount && nativeCount < count ? `（${nativeCount} 话）` : '' }}
        </button>
        <button
          type="button"
          class="import-menu__item is-danger"
          role="menuitem"
          @click="closeMenu(); emit('remove-series')"
        >
          <Icon name="trash-2" :size="16" /> 移出合集（{{ count }} 话）
        </button>
      </div>
    </Transition>
  </Teleport>
</template>
