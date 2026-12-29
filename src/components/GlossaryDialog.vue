<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Comic } from '../types'
import type { GlossaryEntry, TranslationConfig } from '../types/translation'
import { collectComicDialogueSamples, deleteGlossary, getEffectiveGlossary, getGlossary, glossaryScopeKeys, parseGlossaryText, saveGlossary } from '../services/translationCache'
import { extractGlossaryCandidates } from '../services/translation'
import { useOverlayFocus } from '../composables/useOverlayFocus'
import { confirmDialog } from '../composables/useDialog'
import Icon from './Icon.vue'

const props = defineProps<{ modelValue: boolean; comic: Comic; translationConfig?: TranslationConfig }>()
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void; (e: 'updated'): void }>()

const open = ref(props.modelValue)
const dialog = ref<HTMLElement>()
const overlay = useOverlayFocus(open, dialog)

type Scope = 'series' | 'book' | 'global'
const scope = ref<Scope>('series')
const entries = ref<GlossaryEntry[]>([])
const savedSnapshot = ref('[]')
const effectiveCount = ref(0)
const draftSource = ref('')
const draftTarget = ref('')
const draftNote = ref('')
const filterQuery = ref('')
const editingIndex = ref<number | null>(null)
const editTarget = ref('')
const editNote = ref('')
const busy = ref(false)
const extracting = ref(false)
const candidates = ref<(GlossaryEntry & { selected: boolean })[]>([])
const message = ref('')
const error = ref('')
const importInput = ref<HTMLInputElement>()
let extractController: AbortController | null = null
const canAiExtract = computed(() => props.translationConfig?.provider === 'compatible' || props.translationConfig?.provider === 'indextranslate')
const dirty = computed(() => JSON.stringify(entries.value) !== savedSnapshot.value)
const selectedCandidateCount = computed(() => candidates.value.filter(c => c.selected).length)
const filteredEntries = computed(() => {
  const q = filterQuery.value.trim().toLowerCase()
  return entries.value
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => !q || entry.source.toLowerCase().includes(q) || entry.target.toLowerCase().includes(q) || (entry.note || '').toLowerCase().includes(q))
})

const scopes = computed(() => glossaryScopeKeys(props.comic))
const activeScopeKey = computed(() => scope.value === 'series' ? scopes.value.series : scope.value === 'book' ? scopes.value.book : scopes.value.global)
const activeScopeLabel = computed(() => scope.value === 'series' ? `系列：${scopes.value.seriesLabel}` : scope.value === 'book' ? `本书：${props.comic.title}` : '全局通用')

async function loadScope() {
  busy.value = true; error.value = ''
  try {
    const [rec, eff] = await Promise.all([
      getGlossary(activeScopeKey.value),
      getEffectiveGlossary(props.comic),
    ])
    entries.value = (rec?.entries || []).map(item => ({ ...item }))
    savedSnapshot.value = JSON.stringify(entries.value)
    editingIndex.value = null
    effectiveCount.value = eff.length
  } catch {
    error.value = '无法读取术语表。'
  } finally {
    busy.value = false
  }
}

watch(() => props.modelValue, (value) => {
  open.value = value
  if (value) { message.value = ''; error.value = ''; candidates.value = []; filterQuery.value = ''; editingIndex.value = null; void loadScope() }
  else { extractController?.abort(); extractController = null; extracting.value = false }
}, { immediate: true })

onBeforeUnmount(() => { extractController?.abort() })

async function switchScope(nextScope: Scope) {
  if (nextScope === scope.value) return
  if (dirty.value) {
    const discard = await confirmDialog({
      title: '放弃未保存的修改？',
      message: '当前作用域的术语表修改尚未保存，切换作用域将丢失未保存的内容。',
      confirmText: '放弃并切换',
      danger: true,
    })
    if (!discard) return
  }
  scope.value = nextScope
  message.value = ''
  void loadScope()
}

async function close() {
  if (dirty.value) {
    const discard = await confirmDialog({
      title: '放弃未保存的术语表修改？',
      message: '你有尚未保存的词条变更，关闭后将不会生效。',
      confirmText: '放弃并关闭',
      danger: true,
    })
    if (!discard) return
  }
  emit('update:modelValue', false)
}

function startEditEntry(index: number) {
  const item = entries.value[index]
  if (!item) return
  editingIndex.value = index
  editTarget.value = item.target
  editNote.value = item.note || ''
}

function commitEditEntry() {
  const idx = editingIndex.value
  if (idx === null || !entries.value[idx]) return
  const target = editTarget.value.trim()
  const note = editNote.value.trim()
  if (!target) return
  entries.value = entries.value.map((item, i) => i === idx ? { source: item.source, target, ...(note ? { note } : {}) } : item)
  editingIndex.value = null
}

function toggleAllCandidates(selected: boolean) {
  candidates.value = candidates.value.map(c => ({ ...c, selected }))
}

function addEntry() {
  const source = draftSource.value.trim(), target = draftTarget.value.trim(), note = draftNote.value.trim()
  if (!source || !target) return
  const next = entries.value.filter(item => item.source !== source)
  next.unshift({ source, target, ...(note ? { note } : {}) })
  entries.value = next
  draftSource.value = ''; draftTarget.value = ''; draftNote.value = ''
}

function removeEntry(index: number) {
  entries.value = entries.value.filter((_, idx) => idx !== index)
}

async function saveCurrent() {
  busy.value = true; error.value = ''; message.value = ''
  try {
    if (!entries.value.length) await deleteGlossary(activeScopeKey.value)
    else await saveGlossary({ scopeKey: activeScopeKey.value, label: activeScopeLabel.value, entries: entries.value, updatedAt: Date.now() })
    savedSnapshot.value = JSON.stringify(entries.value)
    effectiveCount.value = (await getEffectiveGlossary(props.comic)).length
    message.value = '术语表已保存，后续翻译将优先套用这些词条。'
    emit('updated')
  } catch {
    error.value = '术语表保存失败，请重试。'
  } finally {
    busy.value = false
  }
}

async function onImportFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  ;(event.target as HTMLInputElement).value = ''
  if (!file) return
  try {
    const text = await file.text()
    const parsed = parseGlossaryText(text)
    if (!parsed.length) { error.value = '未识别到有效词条（支持“原文=译文”“原文->译文”或 Tab 分隔）。'; return }
    const merged = new Map(entries.value.map(item => [item.source, item]))
    for (const item of parsed) merged.set(item.source, item)
    entries.value = [...merged.values()]
    error.value = ''
    message.value = `已导入 ${parsed.length} 条词条，请点击“保存术语表”生效。`
  } catch {
    error.value = '读取词表文件失败。'
  }
}

function exportGlossary() {
  const lines = entries.value.map(item => `${item.source}\t${item.target}${item.note ? `\t${item.note}` : ''}`).join('\n')
  const url = URL.createObjectURL(new Blob([lines], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${(activeScopeLabel.value || 'glossary').replace(/[\\/:*?"<>|]/g, '_')}-术语表.txt`
  document.body.appendChild(link)
  try { link.click() } finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

async function aiExtractGlossary() {
  if (!props.translationConfig || extracting.value) return
  extractController?.abort()
  const control = new AbortController()
  extractController = control
  extracting.value = true
  error.value = ''
  message.value = ''
  try {
    const samples = await collectComicDialogueSamples(props.comic.id, 100)
    if (!samples.length) {
      error.value = '本书暂无已识别的对白记录，请先翻译至少一页后再提取。'
      return
    }
    const existing = await getEffectiveGlossary(props.comic)
    const mergedExisting = [...existing, ...entries.value]
    const extracted = await extractGlossaryCandidates(samples, mergedExisting, props.translationConfig, control.signal)
    if (control.signal.aborted) return
    if (!extracted.length) {
      message.value = '未从当前对白中发现新的专有名词候选。'
      candidates.value = []
      return
    }
    candidates.value = extracted.map(item => ({ ...item, selected: true }))
    message.value = `已提取 ${extracted.length} 条候选词条，勾选后点击“加入当前作用域”。`
  } catch (cause) {
    if (!control.signal.aborted) error.value = cause instanceof Error ? cause.message : 'AI 提取术语失败。'
  } finally {
    if (extractController === control) extracting.value = false
  }
}

function applyCandidates() {
  const chosen = candidates.value.filter(c => c.selected)
  if (!chosen.length) return
  const merged = new Map(entries.value.map(item => [item.source, item]))
  for (const item of chosen) merged.set(item.source, { source: item.source, target: item.target, ...(item.note ? { note: item.note } : {}) })
  entries.value = [...merged.values()]
  candidates.value = []
  message.value = `已加入 ${chosen.length} 条词条，请点击“保存术语表”生效。`
}
</script>

<template>
  <Teleport to="body">
    <Transition name="view">
      <div v-if="modelValue" class="translation-settings-scrim" @click.self="close" @keydown.esc.stop.prevent="close" @keydown="overlay.trap($event)" @wheel.stop @pointerdown.stop>
        <section ref="dialog" role="dialog" aria-modal="true" aria-labelledby="glossary-title" class="translation-settings-card card">
          <header class="translation-row justify-between">
            <div>
              <h2 id="glossary-title" class="mt-1 text-xl">术语表与专有名词<span v-if="dirty" class="ml-2 text-xs font-medium text-[color:var(--accent-text)]">（未保存）</span></h2>
              <p class="translation-muted text-xs mt-1">当前对本书生效共 {{ effectiveCount }} 条（按 全局 → 系列 → 本书 合并）</p>
            </div>
            <button type="button" class="icon-button" aria-label="关闭术语表" @click="close"><Icon name="x" /></button>
          </header>

          <div class="seg mt-4 flex w-full" role="group" aria-label="术语表作用域">
            <button type="button" class="seg-item min-w-0 flex-1 truncate" :class="{ 'is-active': scope === 'series' }" :aria-pressed="scope === 'series'" :title="`系列（${scopes.seriesLabel}）`" @click="switchScope('series')">系列（{{ scopes.seriesLabel }}）</button>
            <button type="button" class="seg-item shrink-0" :class="{ 'is-active': scope === 'book' }" :aria-pressed="scope === 'book'" @click="switchScope('book')">仅本书</button>
            <button type="button" class="seg-item shrink-0" :class="{ 'is-active': scope === 'global' }" :aria-pressed="scope === 'global'" @click="switchScope('global')">全局通用</button>
          </div>

          <form class="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]" @submit.prevent="addEntry">
            <input v-model="draftSource" class="translation-input" aria-label="原文词条" placeholder="原文词条（如：ルフィ）" maxlength="120" />
            <input v-model="draftTarget" class="translation-input" aria-label="译文" placeholder="译文（如：路飞）" maxlength="120" />
            <button type="submit" class="comic-btn comic-btn--accent" :disabled="!draftSource.trim() || !draftTarget.trim()">添加</button>
            <input v-model="draftNote" class="translation-input sm:col-span-3" aria-label="词条备注" placeholder="可选备注（如角色性别/口癖，供大模型参考）" maxlength="120" />
          </form>

          <div class="translation-row flex-wrap mt-3">
            <button type="button" class="comic-btn" @click="importInput?.click()"><Icon name="upload" :size="15" />导入词表 (.txt/.tsv)</button>
            <button type="button" class="comic-btn" :disabled="!entries.length" @click="exportGlossary"><Icon name="download" :size="15" />导出当前作用域</button>
            <button v-if="canAiExtract" type="button" class="comic-btn" :disabled="extracting || busy" @click="aiExtractGlossary"><Icon name="sparkles" :size="15" />{{ extracting ? 'AI 提取中…' : 'AI 提取术语' }}</button>
            <input ref="importInput" type="file" accept=".txt,.tsv,.csv" hidden @change="onImportFile" />
          </div>

          <div v-if="candidates.length" class="mt-3 rounded-lg border border-[color:var(--accent)]/40 bg-[color:var(--wash)] p-3">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
              <span class="text-xs font-semibold">AI 提取候选词条（已选 {{ selectedCandidateCount }}/{{ candidates.length }}）</span>
              <div class="flex items-center gap-2">
                <button type="button" class="translation-link text-xs" @click="toggleAllCandidates(selectedCandidateCount < candidates.length)">{{ selectedCandidateCount < candidates.length ? '全选' : '全不选' }}</button>
                <button type="button" class="translation-link text-xs" @click="candidates = []">忽略</button>
                <button type="button" class="comic-btn comic-btn--accent !min-h-8 !py-1 !px-2.5 text-xs" :disabled="!selectedCandidateCount" @click="applyCandidates">加入当前作用域</button>
              </div>
            </div>
            <ul class="max-h-36 space-y-1 overflow-y-auto pr-1 text-xs">
              <li v-for="cand in candidates" :key="cand.source">
                <label class="flex cursor-pointer items-center gap-2">
                  <input v-model="cand.selected" type="checkbox" :aria-label="`选择词条 ${cand.source} 译为 ${cand.target}`" />
                  <span class="font-medium">{{ cand.source }}</span>
                  <span>→</span>
                  <span class="text-[color:var(--accent-text)]">{{ cand.target }}</span>
                  <span v-if="cand.note" class="translation-muted truncate">({{ cand.note }})</span>
                </label>
              </li>
            </ul>
          </div>

          <div v-if="entries.length > 5" class="mt-3">
            <input v-model="filterQuery" type="search" class="translation-input !min-h-9 text-xs" aria-label="筛选词条" placeholder="筛选当前作用域词条…" />
          </div>

          <ul v-if="filteredEntries.length" class="mt-3 max-h-60 space-y-2 overflow-y-auto pr-1">
            <li v-for="{ entry, index } in filteredEntries" :key="entry.source" class="flex items-center gap-2 rounded-lg border border-[color:var(--line)] p-2 text-sm">
              <form v-if="editingIndex === index" class="flex min-w-0 flex-1 flex-wrap items-center gap-2" @submit.prevent="commitEditEntry">
                <span class="truncate font-medium">{{ entry.source }}</span>
                <Icon name="arrow-right" :size="14" />
                <input v-model="editTarget" class="translation-input !min-h-8 flex-1 min-w-[100px] text-xs" aria-label="编辑译文" required />
                <input v-model="editNote" class="translation-input !min-h-8 flex-1 min-w-[100px] text-xs" aria-label="编辑备注" placeholder="备注" />
                <button type="submit" class="comic-btn comic-btn--accent !min-h-8 !px-2.5 !py-1 text-xs">确定</button>
                <button type="button" class="comic-btn comic-btn--ghost !min-h-8 !px-2 !py-1 text-xs" @click="editingIndex = null">取消</button>
              </form>
              <template v-else>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2 font-medium"><span class="truncate">{{ entry.source }}</span><Icon name="arrow-right" :size="14" /><span class="truncate text-[color:var(--accent-text)]">{{ entry.target }}</span></div>
                  <p v-if="entry.note" class="translation-muted text-xs truncate">{{ entry.note }}</p>
                </div>
                <button type="button" class="icon-button !h-8 !w-8 !basis-8" :aria-label="`编辑词条 ${entry.source}`" title="编辑" @click="startEditEntry(index)"><Icon name="edit" :size="14" /></button>
                <button type="button" class="icon-button !h-8 !w-8 !basis-8 text-[color:var(--text-dim)] hover:text-[color:var(--danger)]" :aria-label="`删除词条 ${entry.source}`" title="删除" @click="removeEntry(index)"><Icon name="trash-2" :size="15" /></button>
              </template>
            </li>
          </ul>
          <p v-else-if="entries.length" class="translation-muted mt-4 py-4 text-center text-sm">没有匹配的词条。</p>
          <p v-else class="translation-muted mt-4 py-4 text-center text-sm">此作用域暂无词条，支持手动添加或导入 Sakura / Tab 格式词表。</p>

          <p v-if="message" class="translation-muted mt-3" role="status">{{ message }}</p>
          <p v-if="error" class="translation-error mt-3" role="alert">{{ error }}</p>

          <div class="flex justify-end gap-2 mt-4">
            <button type="button" class="comic-btn comic-btn--ghost" @click="close">关闭</button>
            <button type="button" class="comic-btn comic-btn--accent" :disabled="busy" @click="saveCurrent">{{ busy ? '保存中…' : '保存术语表' }}</button>
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>
