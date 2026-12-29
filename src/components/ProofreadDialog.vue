<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Comic } from '../types'
import type { TranslationBlock, TranslationRecord, TypesettingEdit } from '../types/translation'
import { getBookTranslationPages, getBookTypesettingEdits } from '../services/translationCache'
import { useOverlayFocus } from '../composables/useOverlayFocus'
import { useToast } from '../composables/useToast'
import Icon from './Icon.vue'

interface ProofItem {
  pageIndex: number
  blockIndex: number
  block: TranslationBlock
  edit?: TypesettingEdit
  effectiveText: string
  unsafeTypeset: boolean
  edited: boolean
}

const props = defineProps<{
  modelValue: boolean
  comic: Comic
  onReplaceAll: (findText: string, replaceText: string, caseSensitive: boolean) => Promise<{ blocks: number; pages: number }>
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'jump', pageIndex: number, block: TranslationBlock): void
}>()

const toast = useToast()
const open = ref(props.modelValue)
const dialog = ref<HTMLElement>()
useOverlayFocus(open, dialog)

const loading = ref(false)
const items = ref<ProofItem[]>([])
const filter = ref<'all' | 'uncertain' | 'unsafe' | 'edited'>('all')
const searchText = ref('')
const findQuery = ref('')
const replaceQuery = ref('')
const caseSensitive = ref(false)
const replacing = ref(false)

async function loadAll() {
  loading.value = true
  try {
    const [pages, edits] = await Promise.all([
      getBookTranslationPages(props.comic.id),
      getBookTypesettingEdits(props.comic.id),
    ])
    const editByKey = new Map<string, TypesettingEdit>()
    for (const e of edits) editByKey.set(`${e.recordKey}:${e.blockId}`, e)
    // Deduplicate by pageIndex keeping most recently updated record
    const latestByPage = new Map<number, TranslationRecord>()
    for (const p of pages) {
      const prev = latestByPage.get(p.pageIndex)
      if (!prev || p.updatedAt > prev.updatedAt) latestByPage.set(p.pageIndex, p)
    }
    const list: ProofItem[] = []
    for (const rec of [...latestByPage.values()].sort((a, b) => a.pageIndex - b.pageIndex)) {
      rec.blocks.forEach((block, idx) => {
        const edit = editByKey.get(`${rec.key}:${block.id}`)
        const effectiveText = edit?.translation ?? block.translation
        const unsafeTypeset = !edit?.eraseRect && (!block.typesetting?.safe || !block.typesetting.bubblePolygon?.length)
        list.push({
          pageIndex: rec.pageIndex,
          blockIndex: idx,
          block,
          edit,
          effectiveText,
          unsafeTypeset,
          edited: !!edit,
        })
      })
    }
    items.value = list
  } finally {
    loading.value = false
  }
}

watch(() => props.modelValue, (v) => {
  open.value = v
  if (v) void loadAll()
}, { immediate: true })

const counts = computed(() => ({
  all: items.value.length,
  uncertain: items.value.filter((i) => i.block.uncertain).length,
  unsafe: items.value.filter((i) => i.unsafeTypeset).length,
  edited: items.value.filter((i) => i.edited).length,
}))

const filtered = computed(() => {
  const q = searchText.value.trim().toLowerCase()
  return items.value.filter((i) => {
    if (filter.value === 'uncertain' && !i.block.uncertain) return false
    if (filter.value === 'unsafe' && !i.unsafeTypeset) return false
    if (filter.value === 'edited' && !i.edited) return false
    if (q) return i.effectiveText.toLowerCase().includes(q) || i.block.source.toLowerCase().includes(q)
    return true
  })
})

async function runReplaceAll() {
  if (!findQuery.value || replacing.value) return
  replacing.value = true
  try {
    const res = await props.onReplaceAll(findQuery.value, replaceQuery.value, caseSensitive.value)
    if (res.blocks > 0 || res.pages > 0) {
      toast.success(`已完成全书替换`, `共更新 ${res.pages} 页、${res.blocks} 条对白，未消耗翻译额度`)
      await loadAll()
    } else {
      toast.info('未找到匹配的对白内容')
    }
  } finally {
    replacing.value = false
  }
}

function close() {
  emit('update:modelValue', false)
}
</script>

<template>
  <Teleport to="body">
    <Transition name="view">
      <div
        v-if="modelValue"
        class="translation-settings-scrim"
        @click.self="close"
        @keydown.esc.stop.prevent="close"
        @wheel.stop
        @pointerdown.stop
      >
        <section
          ref="dialog"
          class="card flex max-h-[86vh] w-[min(92vw,720px)] flex-col p-5"
          role="dialog"
          aria-modal="true"
          aria-labelledby="proofread-title"
        >
          <header class="flex items-start justify-between gap-3 border-b border-[color:var(--line)] pb-3">
            <div>
              <h2 id="proofread-title" class="text-lg font-bold text-[color:var(--text)]">全书校对与导出质检</h2>
              <p class="mt-0.5 text-xs text-[color:var(--text-dim)]">{{ comic.title }} · 共缓存 {{ counts.all }} 条对白</p>
            </div>
            <button type="button" class="icon-button !h-8 !w-8 !basis-8" aria-label="关闭全书校对" @click="close">
              <Icon name="x" :size="17" />
            </button>
          </header>

          <!-- Cross-page Find & Replace -->
          <form class="mt-3 rounded-lg border border-[color:var(--line)] bg-[color:var(--canvas)] p-3" @submit.prevent="runReplaceAll">
            <div class="flex flex-wrap items-center gap-2">
              <input v-model="findQuery" class="translation-input !min-h-8 flex-1 !py-1 text-xs" placeholder="跨页查找译文（如：旧译名）" aria-label="跨页查找译文" />
              <input v-model="replaceQuery" class="translation-input !min-h-8 flex-1 !py-1 text-xs" placeholder="替换为（不重调 API）" aria-label="替换为" />
              <button type="submit" class="comic-btn comic-btn--accent !min-h-8 !py-1 text-xs" :disabled="!findQuery || replacing">
                {{ replacing ? '替换中…' : '全书替换' }}
              </button>
            </div>
            <div class="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[color:var(--text-dim)]">
              <label class="inline-flex items-center gap-1.5 cursor-pointer"><input v-model="caseSensitive" type="checkbox" />区分大小写</label>
              <input v-model="searchText" type="search" class="translation-input !min-h-7 !w-48 !py-0.5 text-xs" placeholder="筛选列表中的原文/译文…" aria-label="筛选对白" />
            </div>
          </form>

          <!-- Filter pills -->
          <div class="mt-3 flex flex-wrap items-center gap-1.5" role="tablist" aria-label="校对筛选">
            <button type="button" class="chip !min-h-8 !px-2.5 !py-1 text-xs" :class="{ 'chip--active': filter === 'all' }" @click="filter = 'all'">全部 ({{ counts.all }})</button>
            <button type="button" class="chip !min-h-8 !px-2.5 !py-1 text-xs" :class="{ 'chip--active': filter === 'uncertain' }" @click="filter = 'uncertain'">识别不确定 ({{ counts.uncertain }})</button>
            <button type="button" class="chip !min-h-8 !px-2.5 !py-1 text-xs" :class="{ 'chip--active': filter === 'unsafe' }" @click="filter = 'unsafe'">待补气泡边界 ({{ counts.unsafe }})</button>
            <button type="button" class="chip !min-h-8 !px-2.5 !py-1 text-xs" :class="{ 'chip--active': filter === 'edited' }" @click="filter = 'edited'">已手动精修 ({{ counts.edited }})</button>
          </div>

          <!-- List -->
          <div class="mt-3 min-h-0 flex-1 overflow-y-auto space-y-2 pr-1">
            <p v-if="loading" class="py-10 text-center text-sm text-[color:var(--text-dim)]">正在扫描全书译文缓存…</p>
            <p v-else-if="!filtered.length" class="py-10 text-center text-sm text-[color:var(--text-dim)]">当前筛选下暂无对白记录。</p>
            <button
              v-for="item in filtered"
              :key="`${item.pageIndex}:${item.block.id}`"
              type="button"
              class="block w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--surface-1)] p-3 text-left transition hover:border-[color:var(--accent)] hover:bg-[color:var(--wash)]"
              @click="emit('jump', item.pageIndex, item.block); close()"
            >
              <div class="flex items-center justify-between gap-2 text-xs">
                <span class="font-mono font-semibold text-[color:var(--accent-text)]">第 {{ item.pageIndex + 1 }} 页 · #{{ item.blockIndex + 1 }}</span>
                <div class="flex items-center gap-1.5">
                  <span v-if="item.block.uncertain" class="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-[color:var(--warning-soft)] text-[color:var(--warning)]">不确定</span>
                  <span v-if="item.unsafeTypeset" class="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-[color:var(--danger-soft)] text-[color:var(--danger)]">缺边界</span>
                  <span v-if="item.edited" class="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-[color:var(--success-soft)] text-[color:var(--success)]">已精修</span>
                </div>
              </div>
              <p class="mt-1 text-sm text-[color:var(--text)] line-clamp-2">{{ item.effectiveText }}</p>
              <p class="mt-0.5 text-xs text-[color:var(--text-dim)] truncate">{{ item.block.source }}</p>
            </button>
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>
