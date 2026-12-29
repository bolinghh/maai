<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ReaderUiState } from '../types'
import Icon from './Icon.vue'
import UiTooltip from './ui/UiTooltip.vue'

const props = defineProps<{
  state: ReaderUiState
  position?: number
  total?: number
  loupeActive?: boolean
  supportsLoupe?: boolean
  supportsPanelGuide?: boolean
  autoScrollActive?: boolean
  autoScrollSpeed?: number
}>()

const emit = defineEmits<{
  (e: 'zoom', delta: number): void
  (e: 'toggle-read-mode'): void
  (e: 'set-mode', mode: 'single' | 'double'): void
  (e: 'set-dir', dir: 'ltr' | 'rtl'): void
  (e: 'cycle-fit'): void
  (e: 'toggle-loupe'): void
  (e: 'toggle-panel-guide'): void
  (e: 'scrub', page: number): void
  (e: 'toggle-auto-scroll'): void
  (e: 'cycle-auto-scroll-speed'): void
}>()

const fitLabel = (fit: ReaderUiState['fit']) =>
  fit === 'width' ? '适应宽度' : fit === 'height' ? '适应高度' : '原始尺寸'

const scrubberEl = ref<HTMLElement>()
const scrubbing = ref(false)
const hoverPage = ref<number | null>(null)
const hoverPct = ref(0)

const isRtlScrub = computed(() => props.state.readMode === 'page' && props.state.pageDir === 'rtl')
const hasScrubber = computed(() => (props.total ?? 0) > 1)
const currentPage = computed(() => Math.max(1, Math.min(props.total ?? 1, props.position ?? 1)))
const progressPct = computed(() => {
  const t = props.total ?? 1
  if (t <= 1) return 100
  return Math.max(0, Math.min(100, ((currentPage.value - 1) / (t - 1)) * 100))
})

function pageFromPointer(event: PointerEvent) {
  const el = scrubberEl.value
  const t = props.total ?? 1
  if (!el || t <= 1) return { page: 1, pct: 0 }
  const rect = el.getBoundingClientRect()
  const raw = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)))
  const logical = isRtlScrub.value ? 1 - raw : raw
  const page = Math.max(1, Math.min(t, Math.round(logical * (t - 1)) + 1))
  return { page, pct: raw * 100 }
}

function onScrubDown(event: PointerEvent) {
  const el = scrubberEl.value
  if (!el) return
  scrubbing.value = true
  el.setPointerCapture?.(event.pointerId)
  const { page, pct } = pageFromPointer(event)
  hoverPage.value = page
  hoverPct.value = pct
  emit('scrub', page)
}

function onScrubMove(event: PointerEvent) {
  const { page, pct } = pageFromPointer(event)
  hoverPage.value = page
  hoverPct.value = pct
  if (scrubbing.value) emit('scrub', page)
}

function onScrubUp(event: PointerEvent) {
  if (!scrubbing.value) return
  scrubbing.value = false
  scrubberEl.value?.releasePointerCapture?.(event.pointerId)
}

function onScrubLeave() {
  if (!scrubbing.value) hoverPage.value = null
}
</script>

<template>
  <div class="reader-dock-stack pointer-events-auto flex max-w-[calc(100vw-32px)] flex-col items-center gap-2">
    <!-- Interactive RTL-aware page scrubber -->
    <div
      v-if="hasScrubber"
      class="reader-scrubber-bar glass-bar"
      :class="{ 'is-rtl': isRtlScrub }"
    >
      <span class="reader-scrubber__edge tabular-nums">{{ isRtlScrub ? total : 1 }}</span>
      <div
        ref="scrubberEl"
        class="reader-scrubber__track"
        role="slider"
        tabindex="0"
        aria-label="页面进度条"
        :aria-valuemin="1"
        :aria-valuemax="total"
        :aria-valuenow="currentPage"
        @pointerdown.prevent="onScrubDown"
        @pointermove="onScrubMove"
        @pointerup="onScrubUp"
        @pointercancel="onScrubUp"
        @pointerleave="onScrubLeave"
        @keydown.left.prevent="emit('scrub', Math.max(1, currentPage + (isRtlScrub ? 1 : -1)))"
        @keydown.right.prevent="emit('scrub', Math.min(total || 1, currentPage + (isRtlScrub ? -1 : 1)))"
      >
        <div class="reader-scrubber__rail">
          <div
            class="reader-scrubber__fill"
            :style="isRtlScrub ? { right: '0', width: `${progressPct}%` } : { left: '0', width: `${progressPct}%` }"
          />
          <div
            class="reader-scrubber__thumb"
            :style="isRtlScrub ? { right: `${progressPct}%`, transform: 'translate(50%, -50%)' } : { left: `${progressPct}%`, transform: 'translate(-50%, -50%)' }"
          />
        </div>
        <div
          v-if="hoverPage !== null"
          class="reader-scrubber__tooltip tabular-nums"
          :style="{ left: `${Math.max(6, Math.min(94, hoverPct))}%` }"
        >
          第 {{ hoverPage }} / {{ total }} 页
        </div>
      </div>
      <span class="reader-scrubber__edge tabular-nums">{{ isRtlScrub ? 1 : total }}</span>
    </div>

    <div class="reader-control-dock glass-bar" role="toolbar" aria-label="阅读显示控制">
      <div class="reader-control-group" role="group" aria-label="缩放">
        <UiTooltip text="缩小画面" shortcut="-">
          <button type="button" class="dock-icon-button" aria-label="缩小" :disabled="state.zoom <= 0.41" @click="emit('zoom', -0.2)">
            <Icon name="minus" :size="17" trigger="parent" />
          </button>
        </UiTooltip>
        <span class="min-w-[50px] text-center font-mono text-xs font-semibold tabular-nums text-[color:var(--text)]">{{ Math.round(state.zoom * 100) }}%</span>
        <UiTooltip text="放大画面" shortcut="+">
          <button type="button" class="dock-icon-button" aria-label="放大" :disabled="state.zoom >= 3.99" @click="emit('zoom', 0.2)">
            <Icon name="plus" :size="17" trigger="parent" />
          </button>
        </UiTooltip>
        <UiTooltip v-if="supportsLoupe" text="局部放大镜（按住 Z 临时开启）" shortcut="Z">
          <button
            type="button"
            class="dock-icon-button"
            :class="loupeActive ? 'is-active' : ''"
            aria-label="局部放大镜"
            :aria-pressed="!!loupeActive"
            @click="emit('toggle-loupe')"
          >
            <Icon name="zoom-in" :size="17" trigger="parent" />
          </button>
        </UiTooltip>
      </div>

      <div class="reader-dock-divider" />

      <UiTooltip text="切换翻页 / 条漫滚动" shortcut="W">
        <button type="button" class="dock-text-button" :class="state.readMode === 'webtoon' ? 'is-active' : ''" :aria-pressed="state.readMode === 'webtoon'" @click="emit('toggle-read-mode')">
          <Icon name="layers" :size="17" trigger="parent" />
          {{ state.readMode === 'webtoon' ? '滚动阅读' : '翻页阅读' }}
        </button>
      </UiTooltip>

      <template v-if="state.readMode === 'webtoon'">
        <div class="reader-control-group" role="group" aria-label="条漫自动滚动">
          <UiTooltip :text="autoScrollActive ? '暂停自动滚动' : '开始自动滚动'">
            <button
              type="button"
              class="dock-text-button compact"
              :class="autoScrollActive ? 'is-active' : ''"
              :aria-pressed="!!autoScrollActive"
              @click="emit('toggle-auto-scroll')"
            >
              <Icon name="arrow-down" :size="15" />
              {{ autoScrollActive ? '暂停' : '自动滚' }}
            </button>
          </UiTooltip>
          <UiTooltip text="切换滚动速度">
            <button
              type="button"
              class="dock-text-button compact font-mono"
              @click="emit('cycle-auto-scroll-speed')"
            >
              {{ (autoScrollSpeed ?? 1).toFixed(1) }}×
            </button>
          </UiTooltip>
        </div>
      </template>

      <template v-if="state.readMode === 'page'">
        <UiTooltip :text="`适应方式：${fitLabel(state.fit)}`" shortcut="F">
          <button type="button" class="dock-text-button" @click="emit('cycle-fit')">
            {{ fitLabel(state.fit) }}
          </button>
        </UiTooltip>

        <div class="reader-control-group" role="group" aria-label="单双页模式">
          <button type="button" class="dock-text-button compact" :class="state.pageMode === 'single' ? 'is-active' : ''" :aria-pressed="state.pageMode === 'single'" @click="emit('set-mode', 'single')">单页</button>
          <button type="button" class="dock-text-button compact" :class="state.pageMode === 'double' ? 'is-active' : ''" :aria-pressed="state.pageMode === 'double'" @click="emit('set-mode', 'double')">
            <Icon name="columns-2" :size="16" trigger="parent" /> 双页
          </button>
        </div>

        <UiTooltip :text="state.pageDir === 'rtl' ? '当前从右向左阅读（日漫）' : '当前从左向右阅读'" shortcut="D">
          <button
            type="button"
            class="dock-text-button"
            :aria-label="state.pageDir === 'rtl' ? '阅读方向：从右向左，点击切换为从左向右' : '阅读方向：从左向右，点击切换为从右向左'"
            @click="emit('set-dir', state.pageDir === 'rtl' ? 'ltr' : 'rtl')"
          >
            <Icon name="arrow-left-right" :size="17" trigger="parent" />
            {{ state.pageDir === 'rtl' ? 'RTL' : 'LTR' }}
          </button>
        </UiTooltip>
        <UiTooltip v-if="supportsPanelGuide" text="分镜引导阅读" shortcut="G">
          <button
            type="button"
            class="dock-text-button"
            :class="state.panelGuide ? 'is-active' : ''"
            :aria-pressed="!!state.panelGuide"
            @click="emit('toggle-panel-guide')"
          >
            <Icon name="layout-grid" :size="16" trigger="parent" />
            {{ state.panelGuide && state.panelProgress ? `分镜 ${state.panelProgress.current}/${state.panelProgress.total}` : '分镜' }}
          </button>
        </UiTooltip>
      </template>
    </div>
  </div>
</template>
