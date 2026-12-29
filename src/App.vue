<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, onMounted } from 'vue'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { TooltipProvider } from 'reka-ui'
import { Toaster } from 'vue-sonner'
import { useLibrary } from './stores/library'
import { useTheme } from './composables/useTheme'
import LibraryView from './components/LibraryView.vue'
import AppDialog from './components/AppDialog.vue'
import WindowTitlebar from './components/WindowTitlebar.vue'
import { useTranslationJobs } from './stores/translationJobs'
import ErrorBoundary from './components/ErrorBoundary.vue'
import { listenNativeDrops } from './services/nativeFiles'
import { useReaderSession } from './composables/useReaderSession'
import { normalizeSourcePath } from './utils/library'

const ReaderView = defineAsyncComponent(() => import('./components/ReaderView.vue').then(m => m.default))
const TranslationJobsDialog = defineAsyncComponent(() => import('./components/TranslationJobsDialog.vue').then(m => m.default))

const lib = useLibrary()
const translationJobs = useTranslationJobs()
const { isDark } = useTheme()
const { view, activeComic, activeFiles, activeTargetPage, openComic, back } = useReaderSession(comic => lib.resolveFiles(comic))

function findExistingByPath(targetPath: string) {
  const norm = normalizeSourcePath(targetPath)
  return lib.comics.find((c) => {
    const loc = c.source.path || c.source.rootPath
    return !!loc && normalizeSourcePath(loc) === norm
  })
}

let stopNativeDrop: (() => void) | undefined
let unmounted = false
let idleJobsTimer: number | undefined
onMounted(async () => {
  const native = isTauri()
  const startupPromise = native ? invoke<string[]>('startup_files').catch(() => [] as string[]) : Promise.resolve([] as string[])
  const [startupFiles] = await Promise.all([startupPromise, lib.load()])
  if (unmounted) return

  if (native) {
    if (startupFiles.length) {
      const result = await lib.importNativePaths(startupFiles)
      const target = result.added[0] || findExistingByPath(startupFiles[0]!)
      if (target && !unmounted) await openComic(target)
    }
    stopNativeDrop = await listenNativeDrops(async (paths) => {
      const result = await lib.importNativePaths(paths)
      const target = result.added[0] || (paths[0] ? findExistingByPath(paths[0]) : undefined)
      if (target) await openComic(target)
    })
  }

  // Defer background job history hydration off the critical cold-startup path.
  const scheduleIdle = typeof window.requestIdleCallback === 'function'
    ? (cb: () => void) => window.requestIdleCallback(cb, { timeout: 800 })
    : (cb: () => void) => window.setTimeout(cb, 60)
  idleJobsTimer = scheduleIdle(() => {
    if (!unmounted) void translationJobs.load()
  })
})
onBeforeUnmount(() => {
  unmounted = true
  if (idleJobsTimer !== undefined) {
    if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleJobsTimer)
    else window.clearTimeout(idleJobsTimer)
  }
  stopNativeDrop?.()
})

</script>

<template>
  <TooltipProvider :delay-duration="280" :skip-delay-duration="120">
    <div class="app-shell">
      <WindowTitlebar :title="view === 'reader' ? activeComic?.title : undefined" :is-reader="view === 'reader'" />

      <div class="app-shell__main">
        <div class="app-backdrop" />

        <!-- 顶层错误边界: 组件异常时降级为可恢复界面, 而不是白屏 -->
        <ErrorBoundary>
          <Transition name="view" mode="out-in">
            <KeepAlive include="LibraryView">
              <LibraryView v-if="view === 'library'" @open="openComic" />
              <ReaderView
                v-else
                :key="activeComic!.id"
                :comic="activeComic!"
                :files="activeFiles"
                :initial-page="activeTargetPage"
                @back="back"
                @open="openComic"
              />
            </KeepAlive>
          </Transition>
        </ErrorBoundary>

        <!-- 应用内主题化对话框(替代原生 confirm/alert) -->
        <AppDialog />
        <TranslationJobsDialog v-if="translationJobs.open" />
        <Toaster position="bottom-right" :theme="isDark ? 'dark' : 'light'" :duration="2800" close-button />
      </div>
    </div>
  </TooltipProvider>
</template>
