<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Comic } from '../types'
import { useLibrary } from '../stores/library'
import { useTranslationJobs } from '../stores/translationJobs'
import { useOverlayFocus } from '../composables/useOverlayFocus'
import { useToast } from '../composables/useToast'
import { fetchMetadataCover, searchMangaMetadata, type MetadataCandidate, type MetadataSource } from '../services/metadata'
import { nativeAvailable } from '../services/nativeFiles'
import ComicCover from './ComicCover.vue'
import Icon from './Icon.vue'
import UiSelect from './ui/UiSelect.vue'

const readModeOptions = [
  { value: 'page', label: '翻页阅读' },
  { value: 'webtoon', label: '条漫滚动' },
]
const pageModeOptions = [
  { value: 'single', label: '单页' },
  { value: 'double', label: '双页' },
]
const pageDirOptions = [
  { value: 'rtl', label: 'RTL（从右向左）' },
  { value: 'ltr', label: 'LTR（从左向右）' },
]
const fitOptions = [
  { value: 'width', label: '适应宽度' },
  { value: 'height', label: '适应高度' },
  { value: 'actual', label: '原始尺寸' },
]
const metaSourceOptions = [
  { value: 'bangumi', label: 'Bangumi' },
  { value: 'anilist', label: 'AniList' },
]

const props = defineProps<{ modelValue: boolean; series: string; comics: Comic[] }>()
const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'open', comic: Comic): void
  (e: 'remove-series'): void
}>()

const lib = useLibrary()
const jobs = useTranslationJobs()
const toast = useToast()

async function enqueueSeriesTranslation() {
  const res = await jobs.enqueueSeries(props.comics)
  if (res.error) {
    toast.error(res.error)
  } else if (res.queued > 0) {
    toast.success(`已将 ${res.queued} 话加入后台翻译队列${res.skipped ? `（跳过 ${res.skipped} 话）` : ''}`)
    close()
  } else {
    toast.info('本系列没有可加入的新章节（可能页数未知或已在队列中）')
  }
}
const open = ref(props.modelValue)
const dialog = ref<HTMLElement>()
const overlay = useOverlayFocus(open, dialog)
const native = nativeAvailable()

const primary = computed(() => props.comics[0])
const completedCount = computed(() => props.comics.filter(c => c.totalPages && c.totalPages > 0 && c.lastPosition >= c.totalPages).length)
const progressPct = computed(() => props.comics.length ? Math.round((completedCount.value / props.comics.length) * 100) : 0)
const summary = computed(() => props.comics.find(c => c.summary)?.summary || '')
const author = computed(() => props.comics.find(c => c.author)?.author || '')
const tags = computed(() => [...new Set(props.comics.flatMap(c => c.tags).filter(t => t !== 'images' && t !== 'pdf'))])

// 系列级默认阅读预设
const presetReadMode = ref<'page' | 'webtoon'>('page')
const presetPageMode = ref<'single' | 'double'>('single')
const presetPageDir = ref<'ltr' | 'rtl'>('rtl')
const presetFit = ref<'width' | 'height' | 'actual'>('width')
const presetAutoCrop = ref(false)
const presetAutoSpread = ref(false)
const presetStatus = ref('')

// 元数据刮削
const metaSource = ref<MetadataSource>('bangumi')
const searchQuery = ref('')
const searching = ref(false)
const applying = ref(false)
const candidates = ref<MetadataCandidate[]>([])
const writeSidecar = ref(true)
const metaStatus = ref('')
const metaError = ref('')

watch(() => props.modelValue, (val) => {
  open.value = val
  if (val) {
    presetStatus.value = ''
    metaStatus.value = ''
    metaError.value = ''
    candidates.value = []
    searchQuery.value = props.series
    const saved = lib.getSeriesPreset(props.series)
    const sample = primary.value
    presetReadMode.value = saved?.readMode ?? sample?.readMode ?? 'page'
    presetPageMode.value = saved?.pageMode ?? sample?.pageMode ?? 'single'
    presetPageDir.value = saved?.pageDir ?? sample?.pageDir ?? 'rtl'
    presetFit.value = saved?.fit ?? sample?.fit ?? 'width'
    presetAutoCrop.value = saved?.autoCrop ?? !!sample?.autoCrop
    presetAutoSpread.value = saved?.autoSpread ?? !!sample?.autoSpread
  }
}, { immediate: true })

function close() { emit('update:modelValue', false) }

async function saveAndApplyPreset() {
  const count = await lib.applySeriesPreset(props.series, props.comics.map(c => c.id), {
    readMode: presetReadMode.value,
    pageMode: presetPageMode.value,
    pageDir: presetPageDir.value,
    fit: presetFit.value,
    autoCrop: presetAutoCrop.value,
    autoSpread: presetAutoSpread.value,
  })
  presetStatus.value = `已应用阅读预设到 ${count} 话（新导入同系列章节将自动继承）。`
}

async function runSearch() {
  const q = searchQuery.value.trim()
  if (!q || searching.value) return
  searching.value = true
  metaError.value = ''
  metaStatus.value = ''
  try {
    candidates.value = await searchMangaMetadata(q, metaSource.value)
    if (!candidates.value.length) metaStatus.value = '未找到匹配条目，可尝试更换关键词或切换数据源。'
  } catch (err) {
    metaError.value = err instanceof Error ? err.message : '搜索元数据失败。'
  } finally {
    searching.value = false
  }
}

async function applyCandidate(cand: MetadataCandidate) {
  if (applying.value) return
  applying.value = true
  metaError.value = ''
  metaStatus.value = '正在拉取元数据与封面…'
  try {
    let cover: string | undefined
    if (cand.coverUrl) {
      cover = await fetchMetadataCover(cand.coverUrl).catch(() => undefined)
    }
    const { count, writtenPaths } = await lib.applySeriesMetadata(
      props.comics.map(c => c.id),
      {
        series: cand.series || cand.title,
        author: cand.author,
        summary: cand.summary,
        tags: cand.tags,
        ...(cover ? { cover } : {}),
      },
      native && writeSidecar.value,
    )
    metaStatus.value = `已更新 ${count} 话元数据${writtenPaths.length ? `，并写入 ${writtenPaths.length} 份 ComicInfo.xml` : ''}。`
  } catch (err) {
    metaError.value = err instanceof Error ? err.message : '应用元数据失败。'
  } finally {
    applying.value = false
  }
}
</script>

<template>
  <Transition name="view">
    <div v-if="modelValue" class="library-dialog-scrim" @click.self="close" @keydown.esc.stop.prevent="close" @keydown="overlay.trap($event)">
      <section ref="dialog" class="card flex max-h-[88vh] w-[min(94vw,760px)] flex-col gap-4 overflow-hidden p-5" role="dialog" aria-modal="true" aria-labelledby="series-detail-title">
        <header class="flex items-start justify-between gap-3">
          <div>
            <h2 id="series-detail-title" class="text-xl font-bold text-[color:var(--text)]">{{ series }}</h2>
            <p class="mt-1 text-xs text-[color:var(--text-dim)]">共 {{ comics.length }} 话 · 已读完 {{ completedCount }} 话（{{ progressPct }}%）<span v-if="author"> · 作者：{{ author }}</span></p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button v-if="comics.length" type="button" class="comic-btn comic-btn--ghost !min-h-8 !py-1.5 text-xs text-[color:var(--danger)]" @click="emit('remove-series')"><Icon name="trash-2" :size="14" />移出合集</button>
            <button type="button" class="icon-button" aria-label="关闭系列详情" @click="close"><Icon name="x" :size="19" /></button>
          </div>
        </header>

        <div class="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
          <!-- 概览 -->
          <div class="flex flex-col gap-4 sm:flex-row">
            <div v-if="primary" class="aspect-[3/4] w-28 shrink-0 self-start overflow-hidden rounded-lg border border-[color:var(--line)] bg-[color:var(--surface-2)]">
              <ComicCover :comic="primary" :alt="`${series} 封面`" />
            </div>
            <div class="min-w-0 flex-1 space-y-2">
              <div class="h-1.5 w-full overflow-hidden rounded-full bg-[color:var(--surface-3)]">
                <div class="h-full rounded-full bg-[color:var(--accent)] transition-all" :style="{ width: `${progressPct}%` }" />
              </div>
              <p v-if="summary" class="text-xs leading-5 text-[color:var(--text-dim)] line-clamp-4">{{ summary }}</p>
              <p v-else class="text-xs text-[color:var(--text-dim)]">暂无简介，可在下方在线刮削或单话编辑中补充。</p>
              <div v-if="tags.length" class="flex flex-wrap gap-1.5 pt-1">
                <span v-for="t in tags" :key="t" class="rounded bg-[color:var(--wash)] px-2 py-0.5 text-[11px] text-[color:var(--text)]">{{ t }}</span>
              </div>
            </div>
          </div>

          <!-- 系列级默认阅读预设 -->
          <section class="rounded-xl border border-[color:var(--line)] bg-[color:var(--surface-2)] p-3.5 space-y-3">
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-sm font-semibold text-[color:var(--text)]">系列默认阅读预设</h3>
              <button type="button" class="comic-btn comic-btn--accent !min-h-8 !py-1.5 text-xs" @click="saveAndApplyPreset">应用到本系列全部章节</button>
            </div>
            <div class="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
              <div class="space-y-1">
                <span class="block text-[color:var(--text-dim)]">阅读模式</span>
                <UiSelect v-model="presetReadMode" :options="readModeOptions" size="sm" aria-label="阅读模式" />
              </div>
              <div class="space-y-1">
                <span class="block text-[color:var(--text-dim)]">单/双页</span>
                <UiSelect v-model="presetPageMode" :options="pageModeOptions" size="sm" aria-label="单双页" />
              </div>
              <div class="space-y-1">
                <span class="block text-[color:var(--text-dim)]">阅读方向</span>
                <UiSelect v-model="presetPageDir" :options="pageDirOptions" size="sm" aria-label="阅读方向" />
              </div>
              <div class="space-y-1">
                <span class="block text-[color:var(--text-dim)]">适应方式</span>
                <UiSelect v-model="presetFit" :options="fitOptions" size="sm" aria-label="适应方式" />
              </div>
            </div>
            <div class="flex flex-wrap gap-4 text-xs">
              <label class="flex items-center gap-1.5 cursor-pointer"><input v-model="presetAutoCrop" type="checkbox" /><span>自动裁去白边</span></label>
              <label class="flex items-center gap-1.5 cursor-pointer"><input v-model="presetAutoSpread" type="checkbox" /><span>双页宽图自动独占</span></label>
            </div>
            <p v-if="presetStatus" class="text-xs text-[color:var(--accent-text)]" role="status">{{ presetStatus }}</p>
          </section>

          <!-- 在线元数据刮削 -->
          <section v-if="native" class="rounded-xl border border-[color:var(--line)] bg-[color:var(--surface-2)] p-3.5 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="text-sm font-semibold text-[color:var(--text)] flex items-center gap-1.5"><Icon name="globe" :size="15" />在线刮削元数据</h3>
              <label class="flex items-center gap-1.5 text-xs text-[color:var(--text-dim)] cursor-pointer"><input v-model="writeSidecar" type="checkbox" /><span>同步写入本地 ComicInfo.xml</span></label>
            </div>
            <form class="flex flex-wrap gap-2" @submit.prevent="runSearch">
              <UiSelect v-model="metaSource" :options="metaSourceOptions" size="sm" aria-label="元数据来源" trigger-class="!w-28 !min-h-9" />
              <input v-model="searchQuery" aria-label="搜索系列元数据关键词" class="translation-input flex-1 !min-h-9 text-sm" placeholder="输入系列名称搜索…" />
              <button type="submit" class="comic-btn comic-btn--accent !min-h-9 !py-1.5 text-xs" :disabled="searching">{{ searching ? '搜索中…' : '搜索' }}</button>
            </form>
            <p v-if="metaError" class="text-xs text-[color:var(--danger)]" role="alert">{{ metaError }}</p>
            <p v-else-if="metaStatus" class="text-xs text-[color:var(--accent-text)]" role="status">{{ metaStatus }}</p>
            <ul v-if="candidates.length" class="max-h-56 space-y-2 overflow-y-auto pr-1">
              <li v-for="cand in candidates" :key="`${cand.source}:${cand.id}`" class="flex items-start justify-between gap-3 rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] p-2.5 text-xs">
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2 font-semibold text-[color:var(--text)]">
                    <span class="truncate">{{ cand.title }}</span>
                    <span v-if="cand.year" class="shrink-0 text-[11px] text-[color:var(--text-dim)]">({{ cand.year }})</span>
                  </div>
                  <p v-if="cand.author" class="mt-0.5 text-[color:var(--text-dim)]">作者：{{ cand.author }}</p>
                  <p v-if="cand.summary" class="mt-1 line-clamp-2 text-[color:var(--text-dim)]">{{ cand.summary }}</p>
                </div>
                <button type="button" class="comic-btn shrink-0 !min-h-8 !py-1 text-xs" :disabled="applying" @click="applyCandidate(cand)">{{ applying ? '应用中…' : '应用' }}</button>
              </li>
            </ul>
          </section>

          <!-- 章节列表 -->
          <section class="space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="text-sm font-semibold text-[color:var(--text)]">章节列表</h3>
              <button type="button" class="comic-btn !min-h-8 !py-1 text-xs" @click="enqueueSeriesTranslation">
                <Icon name="languages" :size="14" />整套批量翻译
              </button>
            </div>
            <ul class="max-h-52 divide-y divide-[color:var(--line)] overflow-y-auto rounded-xl border border-[color:var(--line)]">
              <li v-for="c in comics" :key="c.id">
                <button type="button" class="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs transition hover:bg-[color:var(--wash)]" @click="close(); emit('open', c)">
                  <span class="truncate font-medium text-[color:var(--text)]">{{ c.title }}</span>
                  <span class="shrink-0 tabular-nums text-[color:var(--text-dim)]">{{ c.lastReadAt > 0 ? `${Math.round(c.lastPosition)} / ${c.totalPages || '?'} 页` : `共 ${c.totalPages || '?'} 页` }}</span>
                </button>
              </li>
            </ul>
          </section>
        </div>
      </section>
    </div>
  </Transition>
</template>
