<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { Comic } from '../types'
import { useLibrary, seriesOf } from '../stores/library'
import {
  cleanTitleNoise,
  extractChapterNumber,
  extractVolumeNumber,
  inferSeriesFromPath,
  sanitizePathSegment,
} from '../utils/seriesNaming'
import { nativeAvailable, pickNativeDirectory } from '../services/nativeFiles'
import { confirmDialog } from '../composables/useDialog'
import { useToast } from '../composables/useToast'
import { trapFocus } from '../utils/focus'
import Icon from './Icon.vue'
import UiSelect from './ui/UiSelect.vue'

interface OrganizeOp {
  comicId: string
  oldPath: string
  newPath: string
  isDir: boolean
}

interface OrganizeResultItem {
  comicId: string
  oldPath: string
  newPath: string
  ok: boolean
  error?: string | null
}

interface UndoJournalEntry {
  id: string
  createdAt: number
  ops: OrganizeOp[]
}

interface PreviewRow {
  comic: Comic
  oldDisplay: string
  newDisplay: string
  oldPath?: string
  newPath?: string
  isDir: boolean
  newTitle: string
  newSeries: string
  changed: boolean
  issue?: string
  disabled: boolean
}

const UNDO_KEY = 'mangareader.organizeUndoJournal'

const props = defineProps<{
  modelValue: boolean
  comics: Comic[]
  selectedIds?: Set<string>
}>()
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void }>()

const lib = useLibrary()
const toast = useToast()
const nativeSupported = nativeAvailable()
const dialogEl = ref<HTMLElement>()

const mode = ref<'meta' | 'disk'>('meta')
const scope = ref<'all' | 'selected'>('all')

// Metadata cleanup controls
const metaCleanNoise = ref(true)
const metaInferParent = ref(true)
const metaUseTemplate = ref(false)
const metaTitleTemplate = ref('{series} 第{chapter:03}话')
const metaRegexFind = ref('')
const metaRegexReplace = ref('')

// Disk rename / archive controls
const diskTargetRoot = ref('')
const diskTemplate = ref('{series}/{series} 第{chapter:03}话{ext}')
const diskSyncTitle = ref(true)
const diskPruneEmpty = ref(true)
const diskRegexFind = ref('')
const diskRegexReplace = ref('')

const excludedIds = ref<Set<string>>(new Set())
const executing = ref(false)
const undoJournal = ref<UndoJournalEntry[]>(loadJournal())

function loadJournal(): UndoJournalEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(UNDO_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.slice(0, 5) : []
  } catch {
    return []
  }
}

function saveJournal(entries: UndoJournalEntry[]) {
  undoJournal.value = entries.slice(0, 5)
  try {
    localStorage.setItem(UNDO_KEY, JSON.stringify(undoJournal.value))
  } catch {
    /* ignore */
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      excludedIds.value = new Set()
      scope.value = props.selectedIds && props.selectedIds.size > 0 ? 'selected' : 'all'
      undoJournal.value = loadJournal()
    }
  },
)

const scopeOptions = computed(() => {
  const opts = [{ value: 'all', label: `全部书目（${props.comics.length} 本）` }]
  if (props.selectedIds && props.selectedIds.size > 0) {
    opts.unshift({ value: 'selected', label: `当前已选（${props.selectedIds.size} 本）` })
  }
  return opts
})

const scopedComics = computed(() => {
  if (scope.value === 'selected' && props.selectedIds?.size) {
    return props.comics.filter((c) => props.selectedIds!.has(c.id))
  }
  return props.comics
})

const diskPresets = [
  { label: '按合集建目录 + 补零编号', template: '{series}/{series} 第{chapter:03}话{ext}' },
  { label: '单行本标准分卷', template: '{series}/{series} Vol.{volume:02}{ext}' },
  { label: '作者 / 合集 两级归档', template: '{author}/{series}/{cleanTitle}{ext}' },
  { label: '原地清理文件名噪声', template: '{cleanTitle}{ext}' },
]

const templateVars = [
  { token: '{series}', label: '合集名' },
  { token: '{cleanTitle}', label: '清洗后书名' },
  { token: '{title}', label: '原书名' },
  { token: '{chapter:03}', label: '话数(001)' },
  { token: '{volume:02}', label: '卷数(01)' },
  { token: '{author}', label: '作者' },
  { token: '{ext}', label: '扩展名' },
]

function insertToken(token: string) {
  if (mode.value === 'meta') {
    metaUseTemplate.value = true
    metaTitleTemplate.value += token
  } else {
    diskTemplate.value += token
  }
}

function splitDirAndExt(path: string, isDir: boolean) {
  const sep = path.includes('\\') ? '\\' : '/'
  const normalized = path.replace(/[\\/]+$/, '')
  const idx = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  const dir = idx >= 0 ? normalized.slice(0, idx) : ''
  const name = idx >= 0 ? normalized.slice(idx + 1) : normalized
  let ext = ''
  if (!isDir) {
    const dot = name.lastIndexOf('.')
    if (dot > 0) ext = name.slice(dot)
  }
  return { sep, dir, name, ext }
}

function formatNum(n: number, pad: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'.repeat(Math.max(1, pad))
  if (Number.isInteger(n)) return String(n).padStart(pad, '0')
  const [intPart, fracPart] = String(n).split('.')
  return `${intPart!.padStart(pad, '0')}.${fracPart}`
}

function applyRegex(input: string, pattern: string, replacement: string): string {
  if (!pattern) return input
  try {
    return input.replace(new RegExp(pattern, 'g'), replacement)
  } catch {
    return input
  }
}

function renderTemplate(template: string, comic: Comic, series: string, cleanTitle: string, ext: string): string {
  const ch = extractChapterNumber(comic.title)
  const vol = extractVolumeNumber(comic.title)
  const author = comic.author?.trim() || '未知作者'
  return template
    .replace(/\{series\}/gi, series)
    .replace(/\{cleanTitle\}/gi, cleanTitle)
    .replace(/\{title\}/gi, comic.title)
    .replace(/\{author\}/gi, author)
    .replace(/\{ext\}/gi, ext)
    .replace(/\{chapter(?::(\d+))?\}/gi, (_, p) => formatNum(ch, p ? parseInt(p, 10) : 1))
    .replace(/\{volume(?::(\d+))?\}/gi, (_, p) => formatNum(vol, p ? parseInt(p, 10) : 1))
}

const previewRows = computed<PreviewRow[]>(() => {
  const rows: PreviewRow[] = []
  const seenTargets = new Map<string, number>()

  for (const comic of scopedComics.value) {
    const isDir = comic.source.type === 'native-dir'
    const isNative = isDir || comic.source.type === 'native-file'
    const oldPath = isDir ? comic.source.rootPath : comic.source.path
    const kind = comic.format === 'pdf' ? 'pdf' : isDir ? 'images' : 'archive'

    const inferredParent = isNative && oldPath ? inferSeriesFromPath(oldPath, kind) : undefined
    const baseSeries =
      (mode.value === 'meta' && metaInferParent.value && inferredParent) ||
      comic.series?.trim() ||
      inferredParent ||
      seriesOf(comic.title)
    const cleanTitle = cleanTitleNoise(comic.title) || comic.title

    if (mode.value === 'meta') {
      let nextTitle = metaCleanNoise.value ? cleanTitle : comic.title
      if (metaUseTemplate.value && metaTitleTemplate.value.trim()) {
        nextTitle = renderTemplate(metaTitleTemplate.value, comic, baseSeries, cleanTitle, '').trim() || nextTitle
      }
      nextTitle = applyRegex(nextTitle, metaRegexFind.value, metaRegexReplace.value).trim() || comic.title
      const nextSeries = metaInferParent.value
        ? (inferredParent || seriesOf(nextTitle))
        : (comic.series?.trim() || seriesOf(nextTitle))
      const changed = nextTitle !== comic.title || nextSeries !== (comic.series || '')
      rows.push({
        comic,
        oldDisplay: `${comic.series ? `[${comic.series}] ` : ''}${comic.title}`,
        newDisplay: `[${nextSeries}] ${nextTitle}`,
        isDir,
        newTitle: nextTitle,
        newSeries: nextSeries,
        changed,
        disabled: !changed,
      })
      continue
    }

    // Disk rename / archive mode
    if (!isNative || !oldPath) {
      rows.push({
        comic,
        oldDisplay: comic.title,
        newDisplay: '非本机文件来源，已跳过',
        isDir,
        newTitle: comic.title,
        newSeries: baseSeries,
        changed: false,
        issue: '仅支持桌面端本机文件/目录',
        disabled: true,
      })
      continue
    }

    const { sep, dir, ext } = splitDirAndExt(oldPath, isDir)
    let rawRel = renderTemplate(diskTemplate.value || '{cleanTitle}{ext}', comic, baseSeries, cleanTitle, isDir ? '' : ext)
    rawRel = applyRegex(rawRel, diskRegexFind.value, diskRegexReplace.value)
    const rawParts = rawRel.replace(/\\/g, '/').split('/').filter(Boolean)
    const safeParts = rawParts.map((part, idx) => {
      if (idx === rawParts.length - 1 && !isDir && ext && part.toLowerCase().endsWith(ext.toLowerCase())) {
        const stem = part.slice(0, part.length - ext.length)
        return sanitizePathSegment(stem) + ext
      }
      return sanitizePathSegment(part)
    })
    if (!safeParts.length) safeParts.push(sanitizePathSegment(cleanTitle) + (isDir ? '' : ext))

    const baseRoot = diskTargetRoot.value.trim()
      ? diskTargetRoot.value.trim().replace(/[\\/]+$/, '')
      : (safeParts.length > 1 ? dir : dir)
    // When原地归档 (no target root) and template starts with `{series}/`, avoid nesting `Series/Series/...`
    let joinedDir = baseRoot
    if (!diskTargetRoot.value.trim() && safeParts.length > 1) {
      const parentName = dir.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase()
      if (parentName && parentName === safeParts[0]!.toLowerCase()) {
        safeParts.shift()
      }
    }
    const newPath = [joinedDir, ...safeParts].filter(Boolean).join(sep)
    const normOld = oldPath.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
    const normNew = newPath.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
    const changed = oldPath.replace(/\//g, '\\') !== newPath.replace(/\//g, '\\')

    let issue: string | undefined
    if (newPath.length > 248) issue = `路径过长（${newPath.length} 字符）`
    if (changed) {
      const count = (seenTargets.get(normNew) || 0) + 1
      seenTargets.set(normNew, count)
      if (count > 1) issue = '目标路径与同批另一本书重名冲突'
    }
    if (normOld === normNew && changed) {
      // Case-only rename is allowed
    }

    const leafName = safeParts[safeParts.length - 1] || cleanTitle
    const stemTitle = !isDir && ext && leafName.toLowerCase().endsWith(ext.toLowerCase())
      ? leafName.slice(0, -ext.length)
      : leafName

    rows.push({
      comic,
      oldDisplay: oldPath,
      newDisplay: newPath,
      oldPath,
      newPath,
      isDir,
      newTitle: diskSyncTitle.value ? stemTitle : comic.title,
      newSeries: baseSeries,
      changed,
      issue,
      disabled: !changed || !!issue,
    })
  }

  // Second pass to also flag the first item of any collision pair
  if (mode.value === 'disk') {
    for (const row of rows) {
      if (row.changed && row.newPath && !row.issue) {
        const key = row.newPath.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
        if ((seenTargets.get(key) || 0) > 1) {
          row.issue = '目标路径与同批另一本书重名冲突'
          row.disabled = true
        }
      }
    }
  }
  return rows
})

const actionableRows = computed(() =>
  previewRows.value.filter((r) => !r.disabled && !excludedIds.value.has(r.comic.id)),
)
const conflictCount = computed(() => previewRows.value.filter((r) => !!r.issue).length)
const changedCount = computed(() => previewRows.value.filter((r) => r.changed).length)

function toggleRow(id: string) {
  const next = new Set(excludedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  excludedIds.value = next
}

async function pickTargetRoot() {
  const dir = await pickNativeDirectory()
  if (dir) diskTargetRoot.value = dir
}

async function runOrganize() {
  const rows = actionableRows.value
  if (!rows.length || executing.value) return

  if (mode.value === 'meta') {
    executing.value = true
    try {
      await lib.patchComicsBatch(
        rows.map((r) => ({
          id: r.comic.id,
          title: r.newTitle,
          series: r.newSeries,
        })),
      )
      toast.success(`已整理 ${rows.length} 本书目的标题与合集信息`)
      emit('update:modelValue', false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '书库整理失败')
    } finally {
      executing.value = false
    }
    return
  }

  const confirmed = await confirmDialog({
    title: '确认磁盘整理与重命名',
    message: `将在本机磁盘移动/重命名 ${rows.length} 项文件或目录，并自动同步书库路径（保留全部阅读进度、书签与翻译缓存）。操作完成后可在顶部一键撤销。`,
    confirmText: '开始整理',
  })
  if (!confirmed) return

  executing.value = true
  try {
    const ops: OrganizeOp[] = rows.map((r) => ({
      comicId: r.comic.id,
      oldPath: r.oldPath!,
      newPath: r.newPath!,
      isDir: r.isDir,
    }))
    const results = await invoke<OrganizeResultItem[]>('execute_library_organize', {
      ops,
      pruneEmptyDirs: diskPruneEmpty.value,
      keepRoot: diskTargetRoot.value.trim() || null,
    })
    const rowById = new Map(rows.map((r) => [r.comic.id, r]))
    const succeededOps: OrganizeOp[] = []
    const dbUpdates: {
      comicId: string
      oldPath: string
      newPath: string
      isDir: boolean
      newTitle?: string
      newSeries?: string
    }[] = []
    let failed = 0
    for (const res of results) {
      if (!res.ok) {
        failed++
        continue
      }
      const row = rowById.get(res.comicId)
      if (!row) continue
      succeededOps.push({ comicId: res.comicId, oldPath: res.oldPath, newPath: res.newPath, isDir: row.isDir })
      dbUpdates.push({
        comicId: res.comicId,
        oldPath: res.oldPath,
        newPath: res.newPath,
        isDir: row.isDir,
        newTitle: row.newTitle,
        newSeries: row.newSeries,
      })
    }

    if (dbUpdates.length) {
      await lib.applyDiskOrganizeUpdates(dbUpdates)
      saveJournal([
        { id: String(Date.now()), createdAt: Date.now(), ops: succeededOps },
        ...undoJournal.value,
      ])
    }
    if (failed > 0) {
      toast.error(`整理完成：成功 ${dbUpdates.length} 项，失败 ${failed} 项（已跳过冲突或被占用项）`)
    } else {
      toast.success(`已完成 ${dbUpdates.length} 项磁盘整理，书库路径已同步`)
    }
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '磁盘整理失败')
  } finally {
    executing.value = false
  }
}

async function undoLastDiskOrganize() {
  const latest = undoJournal.value[0]
  if (!latest || executing.value) return
  const ok = await confirmDialog({
    title: '撤销上次磁盘整理',
    message: `将把上次整理的 ${latest.ops.length} 项文件/目录移回原来的路径并同步书库记录，是否继续？`,
    confirmText: '撤销还原',
  })
  if (!ok) return
  executing.value = true
  try {
    const results = await invoke<OrganizeResultItem[]>('undo_library_organize', { ops: latest.ops })
    const opById = new Map(latest.ops.map((o) => [o.comicId, o]))
    const dbUpdates: { comicId: string; oldPath: string; newPath: string; isDir: boolean }[] = []
    let failed = 0
    for (const res of results) {
      if (!res.ok) {
        failed++
        continue
      }
      const orig = opById.get(res.comicId)
      if (!orig) continue
      dbUpdates.push({
        comicId: res.comicId,
        oldPath: orig.newPath,
        newPath: orig.oldPath,
        isDir: orig.isDir,
      })
    }
    if (dbUpdates.length) await lib.applyDiskOrganizeUpdates(dbUpdates)
    saveJournal(undoJournal.value.slice(1))
    if (failed > 0) toast.error(`已还原 ${dbUpdates.length} 项，${failed} 项未能还原`)
    else toast.success(`已成功撤销并还原 ${dbUpdates.length} 项路径`)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '撤销失败')
  } finally {
    executing.value = false
  }
}
</script>

<template>
  <Transition name="view">
    <div
      v-if="modelValue"
      class="library-dialog-scrim"
      @click.self="emit('update:modelValue', false)"
      @keydown.esc.stop.prevent="emit('update:modelValue', false)"
      @keydown="trapFocus($event, dialogEl)"
    >
      <section
        ref="dialogEl"
        class="card flex max-h-[88vh] w-[min(94vw,920px)] flex-col p-5"
        role="dialog"
        aria-modal="true"
        aria-labelledby="organize-title"
      >
        <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="organize-title" class="text-xl font-bold text-[color:var(--text)]">漫画批量整理与重命名</h2>
            <p class="mt-0.5 text-xs text-[color:var(--text-dim)]">支持纯书库元数据清洗或磁盘重命名归档，实时预览变更并自动保留阅读进度与翻译缓存。</p>
          </div>
          <div class="flex items-center gap-2">
            <button
              v-if="nativeSupported && undoJournal.length"
              type="button"
              class="comic-btn comic-btn--ghost !min-h-8 !py-1 text-xs"
              :disabled="executing"
              @click="undoLastDiskOrganize"
            >
              <Icon name="refresh" :size="14" /> 撤销上次磁盘整理（{{ undoJournal[0]!.ops.length }}）
            </button>
            <button type="button" class="icon-button" aria-label="关闭整理工作台" @click="emit('update:modelValue', false)">
              <Icon name="x" :size="19" />
            </button>
          </div>
        </div>

        <!-- Mode tabs + scope -->
        <div class="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[color:var(--line)] pb-3">
          <div class="flex items-center gap-1 rounded-lg bg-[color:var(--surface-2)] p-1">
            <button
              type="button"
              class="rounded-md px-3 py-1.5 text-xs font-semibold transition"
              :class="mode === 'meta' ? 'bg-[color:var(--surface-1)] text-[color:var(--text)] shadow-sm' : 'text-[color:var(--text-dim)] hover:text-[color:var(--text)]'"
              @click="mode = 'meta'"
            >
              仅整理书库元数据（安全）
            </button>
            <button
              v-if="nativeSupported"
              type="button"
              class="rounded-md px-3 py-1.5 text-xs font-semibold transition"
              :class="mode === 'disk' ? 'bg-[color:var(--surface-1)] text-[color:var(--text)] shadow-sm' : 'text-[color:var(--text-dim)] hover:text-[color:var(--text)]'"
              @click="mode = 'disk'"
            >
              磁盘重命名与目录归档
            </button>
          </div>
          <UiSelect v-model="scope" :options="scopeOptions" size="sm" aria-label="整理范围" trigger-class="!w-48" />
        </div>

        <!-- Rule editor -->
        <div class="mb-4 space-y-3 rounded-xl border border-[color:var(--line)] bg-[color:var(--surface-2)] p-3.5 text-xs">
          <template v-if="mode === 'meta'">
            <div class="flex flex-wrap items-center gap-4">
              <label class="flex items-center gap-2 text-[color:var(--text)]">
                <input v-model="metaCleanNoise" type="checkbox" class="rounded" />
                清理书名噪声（移除 [汉化组] / (2024) / (Digital) 等标签）
              </label>
              <label class="flex items-center gap-2 text-[color:var(--text)]">
                <input v-model="metaInferParent" type="checkbox" class="rounded" />
                优先按父文件夹重新归并合集
              </label>
              <label class="flex items-center gap-2 text-[color:var(--text)]">
                <input v-model="metaUseTemplate" type="checkbox" class="rounded" />
                使用模板统一书名
              </label>
            </div>
            <div v-if="metaUseTemplate" class="space-y-1.5">
              <input
                v-model="metaTitleTemplate"
                class="w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-3 py-2 text-xs text-[color:var(--text)]"
                placeholder="{series} 第{chapter:03}话"
              />
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="v in templateVars.filter(x => x.token !== '{ext}')"
                  :key="v.token"
                  type="button"
                  class="rounded border border-[color:var(--line)] bg-[color:var(--surface-1)] px-2 py-0.5 text-[11px] text-[color:var(--text-dim)] hover:text-[color:var(--text)]"
                  @click="insertToken(v.token)"
                >
                  {{ v.token }} · {{ v.label }}
                </button>
              </div>
            </div>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input v-model="metaRegexFind" class="rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-2.5 py-1.5 text-xs" placeholder="可选：正则查找（如 ^\[.*?\]\s*）" />
              <input v-model="metaRegexReplace" class="rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-2.5 py-1.5 text-xs" placeholder="替换为（留空表示删除）" />
            </div>
          </template>

          <template v-else>
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-[color:var(--text-dim)]">预设模板：</span>
              <button
                v-for="p in diskPresets"
                :key="p.label"
                type="button"
                class="rounded-full border border-[color:var(--line)] bg-[color:var(--surface-1)] px-2.5 py-1 text-[11px] text-[color:var(--text)] hover:border-[color:var(--accent)]"
                @click="diskTemplate = p.template"
              >
                {{ p.label }}
              </button>
            </div>
            <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label class="block">
                <span class="mb-1 block text-[color:var(--text-dim)]">目标根目录（留空则在原目录内重命名）</span>
                <div class="flex gap-1.5">
                  <input v-model="diskTargetRoot" class="min-w-0 flex-1 rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-2.5 py-1.5 text-xs" placeholder="留空 = 原地整理" />
                  <button type="button" class="comic-btn comic-btn--ghost !min-h-8 !py-1 text-xs" @click="pickTargetRoot">选择</button>
                  <button v-if="diskTargetRoot" type="button" class="icon-button !h-8 !w-8" title="清空" @click="diskTargetRoot = ''"><Icon name="x" :size="14" /></button>
                </div>
              </label>
              <label class="block">
                <span class="mb-1 block text-[color:var(--text-dim)]">路径 / 文件名模板</span>
                <input v-model="diskTemplate" class="w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-2.5 py-1.5 text-xs font-mono" />
              </label>
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              <button
                v-for="v in templateVars"
                :key="v.token"
                type="button"
                class="rounded border border-[color:var(--line)] bg-[color:var(--surface-1)] px-2 py-0.5 text-[11px] text-[color:var(--text-dim)] hover:text-[color:var(--text)]"
                @click="insertToken(v.token)"
              >
                {{ v.token }} · {{ v.label }}
              </button>
            </div>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input v-model="diskRegexFind" class="rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-2.5 py-1.5 text-xs" placeholder="可选：结果路径正则查找" />
              <input v-model="diskRegexReplace" class="rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] px-2.5 py-1.5 text-xs" placeholder="替换为" />
            </div>
            <div class="flex flex-wrap items-center gap-4 pt-0.5">
              <label class="flex items-center gap-2 text-[color:var(--text)]">
                <input v-model="diskSyncTitle" type="checkbox" class="rounded" />
                同步更新书库中的显示书名
              </label>
              <label class="flex items-center gap-2 text-[color:var(--text)]">
                <input v-model="diskPruneEmpty" type="checkbox" class="rounded" />
                移动后自动清理残留空文件夹
              </label>
            </div>
          </template>
        </div>

        <!-- Preview stats -->
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex flex-wrap items-center gap-3 tabular-nums">
            <span class="text-[color:var(--text-dim)]">共 {{ previewRows.length }} 本</span>
            <span class="font-semibold text-[color:var(--accent-text)]">将变更 {{ actionableRows.length }} 本</span>
            <span v-if="conflictCount" class="font-semibold text-[color:var(--danger)]">冲突/跳过 {{ conflictCount }} 本</span>
            <span class="text-[color:var(--text-dim)]">无变化 {{ previewRows.length - changedCount }} 本</span>
          </div>
          <span class="text-[11px] text-[color:var(--text-dim)]">预览最多显示前 200 条变更，执行时覆盖全部勾选项</span>
        </div>

        <!-- Diff preview list -->
        <div class="min-h-0 flex-1 overflow-y-auto rounded-xl border border-[color:var(--line)] bg-[color:var(--surface-1)]">
          <div v-if="!previewRows.length" class="py-12 text-center text-sm text-[color:var(--text-dim)]">当前范围内没有可整理的书目。</div>
          <ul v-else class="divide-y divide-[color:var(--line)] text-xs">
            <li
              v-for="row in previewRows.slice(0, 200)"
              :key="row.comic.id"
              class="flex items-start gap-2.5 px-3 py-2"
              :class="row.issue ? 'bg-[color:var(--danger-soft)]/50' : !row.changed ? 'opacity-55' : ''"
            >
              <input
                type="checkbox"
                class="mt-0.5 rounded"
                :disabled="row.disabled"
                :checked="!row.disabled && !excludedIds.has(row.comic.id)"
                @change="toggleRow(row.comic.id)"
              />
              <div class="min-w-0 flex-1 space-y-0.5">
                <p class="truncate text-[color:var(--text-dim)]" :title="row.oldDisplay">{{ row.oldDisplay }}</p>
                <p class="flex items-center gap-1.5 truncate font-medium" :class="row.issue ? 'text-[color:var(--danger)]' : row.changed ? 'text-[color:var(--text)]' : 'text-[color:var(--text-dim)]'" :title="row.newDisplay">
                  <span aria-hidden="true">→</span>
                  <span class="truncate">{{ row.newDisplay }}</span>
                </p>
                <p v-if="row.issue" class="text-[11px] text-[color:var(--danger)]">{{ row.issue }}</p>
              </div>
            </li>
          </ul>
        </div>

        <!-- Footer -->
        <div class="mt-4 flex items-center justify-end gap-3 border-t border-[color:var(--line)] pt-3">
          <button type="button" class="comic-btn comic-btn--ghost" :disabled="executing" @click="emit('update:modelValue', false)">关闭</button>
          <button
            type="button"
            class="comic-btn comic-btn--accent"
            :disabled="executing || !actionableRows.length"
            @click="runOrganize"
          >
            {{ executing ? '整理中…' : mode === 'meta' ? `应用元数据整理（${actionableRows.length}）` : `执行磁盘整理（${actionableRows.length}）` }}
          </button>
        </div>
      </section>
    </div>
  </Transition>
</template>
