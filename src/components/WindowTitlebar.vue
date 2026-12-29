<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import BrandMark from './BrandMark.vue'
import Icon from './Icon.vue'

defineProps<{
  title?: string
  isReader?: boolean
}>()

const native = isTauri()
const maximized = ref(false)
const fullscreen = ref(false)
let unlistenResize: (() => void) | null = null

async function syncWindowState() {
  if (!native) return
  try {
    const win = getCurrentWindow()
    maximized.value = await win.isMaximized()
    fullscreen.value = Boolean(document.fullscreenElement) || (await win.isFullscreen())
  } catch {
    // Ignore outside Tauri runtime
  }
}

function onFullscreenChange() {
  fullscreen.value = Boolean(document.fullscreenElement)
  void syncWindowState()
}

onMounted(async () => {
  if (!native) return
  await syncWindowState()
  document.addEventListener('fullscreenchange', onFullscreenChange)
  try {
    unlistenResize = await getCurrentWindow().onResized(() => {
      void syncWindowState()
    })
  } catch {
    // Ignore
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  unlistenResize?.()
})

async function minimize() {
  if (!native) return
  await getCurrentWindow().minimize().catch(() => {})
}

async function toggleMaximize() {
  if (!native) return
  await getCurrentWindow().toggleMaximize().catch(() => {})
  await syncWindowState()
}

async function closeWindow() {
  if (!native) return
  await getCurrentWindow().close().catch(() => {})
}
</script>

<template>
  <div
    v-if="native && !fullscreen"
    class="window-titlebar"
    :class="{ 'is-reader': isReader }"
  >
    <!-- Native Tauri 2 drag region handles both dragging and double-click maximize/restore without duplicate JS toggles -->
    <div class="window-titlebar__drag" data-tauri-drag-region>
      <span class="window-titlebar__brand pointer-events-none">
        <BrandMark class="!h-4 !w-4" />
        <span>Maai</span>
      </span>
      <span v-if="title" class="window-titlebar__crumb pointer-events-none">
        · {{ title }}
      </span>
    </div>
    <div class="window-titlebar__controls" role="group" aria-label="窗口控制">
      <button
        type="button"
        class="window-titlebar__btn"
        title="最小化"
        aria-label="最小化窗口"
        @click="minimize"
      >
        <Icon name="minus" :size="14" :stroke-width="1.8" trigger="none" />
      </button>
      <button
        type="button"
        class="window-titlebar__btn"
        :title="maximized ? '还原窗口' : '最大化'"
        :aria-label="maximized ? '还原窗口' : '最大化窗口'"
        @click="toggleMaximize"
      >
        <Icon :name="maximized ? 'minimize' : 'maximize'" :size="13" :stroke-width="1.8" trigger="none" />
      </button>
      <button
        type="button"
        class="window-titlebar__btn is-close"
        title="关闭"
        aria-label="关闭窗口"
        @click="closeWindow"
      >
        <Icon name="x" :size="14" :stroke-width="1.8" trigger="none" />
      </button>
    </div>
  </div>
</template>
