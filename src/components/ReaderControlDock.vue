<script setup lang="ts">
import type { ReaderUiState } from '../types'
import Icon from './Icon.vue'
import UiTooltip from './ui/UiTooltip.vue'

defineProps<{ state: ReaderUiState; loupeActive?: boolean; supportsLoupe?: boolean; supportsPanelGuide?: boolean }>()

const emit = defineEmits<{
  (e: 'zoom', delta: number): void
  (e: 'toggle-read-mode'): void
  (e: 'set-mode', mode: 'single' | 'double'): void
  (e: 'set-dir', dir: 'ltr' | 'rtl'): void
  (e: 'cycle-fit'): void
  (e: 'toggle-loupe'): void
  (e: 'toggle-panel-guide'): void
}>()

const fitLabel = (fit: ReaderUiState['fit']) =>
  fit === 'width' ? '适应宽度' : fit === 'height' ? '适应高度' : '原始尺寸'
</script>

<template>
  <div class="reader-control-dock glass-bar pointer-events-auto" role="toolbar" aria-label="阅读显示控制">
    <div class="reader-control-group" role="group" aria-label="缩放">
      <UiTooltip text="缩小画面" shortcut="-">
        <button type="button" class="dock-icon-button" aria-label="缩小" :disabled="state.zoom <= 0.41" @click="emit('zoom', -0.2)">
          <Icon name="minus" :size="17" />
        </button>
      </UiTooltip>
      <span class="min-w-[52px] text-center font-mono text-xs font-semibold tabular-nums text-[color:var(--text)]">{{ Math.round(state.zoom * 100) }}%</span>
      <UiTooltip text="放大画面" shortcut="+">
        <button type="button" class="dock-icon-button" aria-label="放大" :disabled="state.zoom >= 3.99" @click="emit('zoom', 0.2)">
          <Icon name="plus" :size="17" />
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
          <Icon name="zoom-in" :size="17" />
        </button>
      </UiTooltip>
    </div>

    <div class="reader-dock-divider" />

    <UiTooltip text="切换翻页 / 条漫滚动" shortcut="W">
      <button type="button" class="dock-text-button" :class="state.readMode === 'webtoon' ? 'is-active' : ''" :aria-pressed="state.readMode === 'webtoon'" @click="emit('toggle-read-mode')">
        <Icon name="layers" :size="17" />
        {{ state.readMode === 'webtoon' ? '滚动阅读' : '翻页阅读' }}
      </button>
    </UiTooltip>

    <template v-if="state.readMode === 'page'">
      <UiTooltip :text="`适应方式：${fitLabel(state.fit)}`" shortcut="F">
        <button type="button" class="dock-text-button" @click="emit('cycle-fit')">
          {{ fitLabel(state.fit) }}
        </button>
      </UiTooltip>

      <div class="reader-control-group" role="group" aria-label="单双页模式">
        <button type="button" class="dock-text-button compact" :class="state.pageMode === 'single' ? 'is-active' : ''" :aria-pressed="state.pageMode === 'single'" @click="emit('set-mode', 'single')">单页</button>
        <button type="button" class="dock-text-button compact" :class="state.pageMode === 'double' ? 'is-active' : ''" :aria-pressed="state.pageMode === 'double'" @click="emit('set-mode', 'double')">
          <Icon name="columns-2" :size="16" /> 双页
        </button>
      </div>

      <UiTooltip :text="state.pageDir === 'rtl' ? '当前从右向左阅读（日漫）' : '当前从左向右阅读'" shortcut="D">
        <button
          type="button"
          class="dock-text-button"
          :aria-label="state.pageDir === 'rtl' ? '阅读方向：从右向左，点击切换为从左向右' : '阅读方向：从左向右，点击切换为从右向左'"
          @click="emit('set-dir', state.pageDir === 'rtl' ? 'ltr' : 'rtl')"
        >
          <Icon name="arrow-left-right" :size="17" />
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
          <Icon name="layout-grid" :size="16" />
          {{ state.panelGuide && state.panelProgress ? `分镜 ${state.panelProgress.current}/${state.panelProgress.total}` : '分镜' }}
        </button>
      </UiTooltip>
    </template>
  </div>
</template>
