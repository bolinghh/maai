<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { TranslationBlock, TranslationDisplayMode, TranslationRecord, TranslationRect, TypesettingEdit } from '../types/translation'
import { translationLanguages, useTranslationSettings } from '../stores/translation'
import { allTypesettingFonts } from '../services/typesettingRenderer'
import { loadCustomFonts } from '../services/customFonts'
import Icon from './Icon.vue'
import TranslationText from './TranslationText.vue'
import TypesettingEditor from './TypesettingEditor.vue'
import UiSelect from './ui/UiSelect.vue'
import UiTooltip from './ui/UiTooltip.vue'

const sourceLanguageOptions = translationLanguages.map((l) => ({ value: l.value, label: l.label }))
const targetLanguageOptions = translationLanguages.filter((l) => l.value !== 'auto').map((l) => ({ value: l.value, label: l.label }))
const typesetFontOptions = computed(() => allTypesettingFonts().map((f) => ({ value: f.key, label: f.label })))
onMounted(() => { void loadCustomFonts() })
const exportFormatOptions = [
  { value: 'webp', label: 'WebP（推荐，体积小）' },
  { value: 'jpeg', label: 'JPEG（通用兼容）' },
  { value: 'png', label: 'PNG（无损）' },
]

const settings = useTranslationSettings()
const props = defineProps<{
  pageIndex: number; records: TranslationRecord[]; busy: boolean; busyPage: number | null; phase: string; error: string; notice: string; ready: boolean
  sourceLanguage: string; targetLanguage: string; activeId: string | null; displayMode?: TranslationDisplayMode; edits?: Record<number, Record<string, TypesettingEdit>>
  exporting?: boolean; exportStatus?: string; prefetching?: boolean; prefetchPage?: number | null; editingTypeset?: boolean; editingBlockId?: string | null; glossaryCount?: number
  canUndoDelete?: boolean; canUndo?: boolean; canRedo?: boolean
}>()
const emit = defineEmits<{
  (e: 'close'): void; (e: 'settings'): void; (e: 'translate', force: boolean): void; (e: 'region'): void; (e: 'cancel'): void; (e: 'retry'): void; (e: 'clear'): void
  (e: 'batch'): void; (e: 'glossary'): void; (e: 'proofread'): void; (e: 'add-manual-block'): void; (e: 'undo'): void; (e: 'redo'): void
  (e: 'display-mode', value: TranslationDisplayMode): void; (e: 'geometry'): void; (e: 'edit-typesetting', page: number, id: string, value: Partial<TypesettingEdit> | null): void
  (e: 'apply-style-page', value: Partial<TypesettingEdit>): void
  (e: 'export-page'): void; (e: 'export-book'): void; (e: 'cancel-export'): void; (e: 'peek-original', value: boolean): void; (e: 'toggle-edit-typeset'): void
  (e: 'update:sourceLanguage', value: string): void; (e: 'update:targetLanguage', value: string): void
  (e: 'locate', pageIndex: number, block: TranslationBlock): void; (e: 'correct', pageIndex: number, id: string, source: string): void
  (e: 'toggle-edit-block', pageIndex: number, id: string): void
  (e: 'move-block', pageIndex: number, id: string, rect: TranslationRect): void
  (e: 'reset-block-position', pageIndex: number, id: string): void
  (e: 'delete-block', pageIndex: number, id: string): void
  (e: 'undo-delete'): void
}>()

const studioTab = ref<'blocks' | 'typeset' | 'export'>('blocks')
watch(() => props.displayMode, (m) => { if (m !== 'typeset') studioTab.value = 'blocks' })

function blockRect(pageIndex: number, block: TranslationBlock): TranslationRect {
  if (props.displayMode === 'typeset') {
    return props.edits?.[pageIndex]?.[block.id]?.layoutRect || block.typesetting?.layoutRect || block.rect
  }
  return block.rect
}

function hasCustomPosition(pageIndex: number, block: TranslationBlock): boolean {
  if (props.displayMode === 'typeset') return !!props.edits?.[pageIndex]?.[block.id]?.layoutRect
  return !!block.originalRect
}

const pct = (value: number) => Math.round(value * 1000) / 10

function clampRect(rect: TranslationRect): TranslationRect {
  const minSize = 0.02
  const width = Math.min(1, Math.max(minSize, rect.width))
  const height = Math.min(1, Math.max(minSize, rect.height))
  const x = Math.min(1 - width, Math.max(0, rect.x))
  const y = Math.min(1 - height, Math.max(0, rect.y))
  return { x, y, width, height }
}

function nudgeBlock(pageIndex: number, block: TranslationBlock, dx: number, dy: number) {
  const r = blockRect(pageIndex, block)
  emit('move-block', pageIndex, block.id, clampRect({ ...r, x: r.x + dx, y: r.y + dy }))
}

function updateRectField(pageIndex: number, block: TranslationBlock, field: keyof TranslationRect, raw: string) {
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return
  const r = blockRect(pageIndex, block)
  const next: TranslationRect = { ...r, [field]: parsed / 100 }
  emit('move-block', pageIndex, block.id, clampRect(next))
}
</script>
<template>
  <aside class="translation-panel" aria-labelledby="translation-panel-title" @wheel.stop @pointerdown.stop @touchstart.stop>
    <header class="translation-panel-header">
      <div><h2 id="translation-panel-title" class="text-lg">译文对照 <span class="translation-muted text-xs">第 {{ pageIndex + 1 }} 页</span></h2></div>
      <div class="translation-row">
        <UiTooltip text="翻译服务设置" side="bottom">
          <button type="button" class="icon-button" aria-label="翻译服务设置" @click="emit('settings')"><Icon name="settings" :size="17" /></button>
        </UiTooltip>
        <UiTooltip text="收起对照侧栏" shortcut="T" side="bottom">
          <button type="button" class="icon-button" aria-label="收起对照侧栏" @click="emit('close')"><Icon name="x" :size="17" /></button>
        </UiTooltip>
      </div>
    </header>
    <div class="translation-panel-body">
      <div class="translation-panel-controls">
        <div class="translation-segmented mb-3" role="group" aria-label="译文显示方式">
          <button type="button" class="translation-segmented__btn" :class="{ 'is-active': !displayMode || displayMode === 'point' }" :aria-pressed="!displayMode || displayMode === 'point'" @click="emit('display-mode', 'point')">点读</button>
          <button type="button" class="translation-segmented__btn" :class="{ 'is-active': displayMode === 'hover' }" :aria-pressed="displayMode === 'hover'" title="无遮挡生肉学习模式：悬停气泡浮现译文" @click="emit('display-mode', 'hover')">悬停</button>
          <button type="button" class="translation-segmented__btn" :class="{ 'is-active': displayMode === 'typeset' }" :aria-pressed="displayMode === 'typeset'" @click="emit('display-mode', 'typeset')">嵌字</button>
        </div>
        <div class="translation-language-row">
          <div class="min-w-0 flex-1 text-xs font-semibold">
            <span class="block mb-1">原文</span>
            <UiSelect :model-value="sourceLanguage" :options="sourceLanguageOptions" :disabled="busy" size="sm" aria-label="原文语言" @update:model-value="emit('update:sourceLanguage', $event)" />
          </div>
          <Icon name="arrow-right" :size="15" trigger="none" class="mb-2 shrink-0 text-[color:var(--text-dim)]" />
          <div class="min-w-0 flex-1 text-xs font-semibold">
            <span class="block mb-1">译文</span>
            <UiSelect :model-value="targetLanguage" :options="targetLanguageOptions" :disabled="busy" size="sm" aria-label="译文语言" @update:model-value="emit('update:targetLanguage', $event)" />
          </div>
        </div>
        <div class="translation-row mt-3">
          <button type="button" class="comic-btn comic-btn--accent flex-1" :disabled="busy" @click="ready ? emit('translate', false) : emit('settings')"><Icon name="languages" :size="16" />{{ ready ? '翻译当前页' : '配置翻译服务' }}</button>
          <button type="button" class="comic-btn" :disabled="busy" @click="emit('region')"><Icon name="scan-line" :size="16" />框选</button>
        </div>
        <div v-if="busy" class="translation-row mt-3" role="status" aria-live="polite"><span class="translation-spinner" /><span class="translation-muted flex-1">第 {{ (busyPage ?? pageIndex) + 1 }} 页 · {{ phase }}</span><button type="button" class="translation-link" @click="emit('cancel')">取消</button></div>
        <div v-else-if="prefetching && prefetchPage != null" class="translation-row mt-2" role="status" aria-live="polite"><span class="translation-muted text-xs">后台预译第 {{ prefetchPage + 1 }} 页…</span></div>
        <div class="translation-row flex-wrap mt-3 text-xs">
          <label class="translation-row cursor-pointer"><input v-model="settings.autoTranslate" type="checkbox" /><span>翻页自动翻译</span></label>
          <label class="translation-row cursor-pointer"><input v-model="settings.prefetchNext" type="checkbox" /><span>预译下一页</span></label>
        </div>
        <div v-if="notice || canUndoDelete" role="status" class="translation-notice-bar">
          <span class="min-w-0 flex-1">{{ notice }}</span>
          <button v-if="canUndoDelete" type="button" class="translation-link shrink-0" @click="emit('undo-delete')"><Icon name="undo" :size="13" />撤销</button>
        </div>
        <div v-if="error" role="alert" class="translation-error mt-3"><p>{{ error }}</p><button type="button" class="translation-link mt-2" @click="emit('retry')">重试</button><button type="button" class="translation-link ml-3" @click="emit('settings')">检查设置</button></div>
      </div>

      <div class="translation-panel-tools">
        <div class="translation-btn-grid">
          <button type="button" class="comic-btn translation-tool-btn" :disabled="!ready" @click="emit('batch')"><Icon name="layers" :size="15" />批量翻译</button>
          <button type="button" class="comic-btn translation-tool-btn" @click="emit('glossary')"><Icon name="books" :size="15" />术语表{{ glossaryCount ? ` (${glossaryCount})` : '' }}</button>
          <button type="button" class="comic-btn translation-tool-btn" @click="emit('proofread')"><Icon name="search" :size="14" />全书校对</button>
          <button type="button" class="comic-btn translation-tool-btn" :disabled="busy" @click="emit('add-manual-block')"><Icon name="plus" :size="14" />手动加框</button>
        </div>
        <div v-if="canUndo || canRedo" class="flex items-center justify-end gap-2 text-xs">
          <button type="button" class="translation-link" :disabled="!canUndo" title="撤销 (Ctrl+Z)" @click="emit('undo')"><Icon name="undo" :size="13" />撤销</button>
          <button type="button" class="translation-link" :disabled="!canRedo" title="重做 (Ctrl+Shift+Z)" @click="emit('redo')">重做</button>
        </div>
      </div>

      <div v-if="displayMode === 'typeset'" class="translation-studio-tabs" role="tablist" aria-label="嵌字工作台分区">
        <button type="button" role="tab" class="translation-studio-tab" :class="{ 'is-active': studioTab === 'blocks' }" :aria-selected="studioTab === 'blocks'" @click="studioTab = 'blocks'">对白 ({{ records.reduce((s, r) => s + r.blocks.length, 0) }})</button>
        <button type="button" role="tab" class="translation-studio-tab" :class="{ 'is-active': studioTab === 'typeset' }" :aria-selected="studioTab === 'typeset'" @click="studioTab = 'typeset'">嵌字工具</button>
        <button type="button" role="tab" class="translation-studio-tab" :class="{ 'is-active': studioTab === 'export' }" :aria-selected="studioTab === 'export'" @click="studioTab = 'export'">导出成品</button>
      </div>

      <div v-if="displayMode === 'typeset' && studioTab === 'typeset'" class="translation-panel-tools">
        <section class="translation-tool-group" aria-label="嵌字画布工具">
          <div class="translation-tool-group__head">
            <span class="translation-group-title">嵌字调整</span>
            <span class="text-[11px] text-[color:var(--text-dim)]">按住 Alt 看原图</span>
          </div>
          <div class="translation-btn-grid">
            <button
              type="button"
              class="comic-btn translation-tool-btn"
              title="按住对比原图（快捷键 Alt）"
              @pointerdown="emit('peek-original', true)"
              @pointerup="emit('peek-original', false)"
              @pointerleave="emit('peek-original', false)"
              @pointercancel="emit('peek-original', false)"
              @keydown.space.prevent="emit('peek-original', true)"
              @keydown.enter.prevent="emit('peek-original', true)"
              @keyup.space="emit('peek-original', false)"
              @keyup.enter="emit('peek-original', false)"
              @blur="emit('peek-original', false)"
            ><Icon name="eye" :size="14" />按住看原图</button>
            <button type="button" class="comic-btn translation-tool-btn" :class="{ 'is-active': !!editingTypeset }" :aria-pressed="!!editingTypeset" @click="emit('toggle-edit-typeset')"><Icon name="edit" :size="14" />{{ editingTypeset ? '完成调框' : '全局调框' }}</button>
          </div>
          <button type="button" class="comic-btn translation-tool-btn w-full" :disabled="busy || exporting" @click="emit('geometry')"><Icon name="sparkles" :size="14" />补充气泡边界</button>
          <div class="translation-field-row">
            <span>默认字体</span>
            <UiSelect v-model="settings.defaultTypesetFont" :options="typesetFontOptions" size="sm" aria-label="默认嵌字字体" />
          </div>
        </section>
      </div>

      <div v-if="displayMode === 'typeset' && studioTab === 'export'" class="translation-panel-tools">
        <section class="translation-tool-group" aria-label="嵌字导出">
          <div class="translation-tool-group__head">
            <span class="translation-group-title">导出成品</span>
          </div>
          <div class="translation-field-row">
            <span>CBZ 格式</span>
            <UiSelect v-model="settings.exportFormat" :options="exportFormatOptions" size="sm" aria-label="CBZ 导出格式" />
          </div>
          <div class="translation-btn-grid">
            <button type="button" class="comic-btn translation-tool-btn" :disabled="busy || exporting" @click="emit('export-page')"><Icon name="image" :size="14" />导出本页 PNG</button>
            <button type="button" class="comic-btn translation-tool-btn" :disabled="busy || exporting" @click="emit('export-book')"><Icon name="file-archive" :size="14" />导出整本 CBZ</button>
          </div>
          <div v-if="exportStatus || exporting" class="flex items-center justify-between gap-2 pt-1">
            <p v-if="exportStatus" role="status" class="translation-muted flex-1">{{ exportStatus }}</p>
            <button v-if="exporting" type="button" class="translation-link shrink-0" @click="emit('cancel-export')">取消导出</button>
          </div>
        </section>
      </div>

      <div v-if="displayMode !== 'typeset' || studioTab === 'blocks'" class="translation-panel-results">
        <template v-if="records.some((record) => record.blocks.length)">
          <section v-for="record in records" :key="record.pageIndex">
            <h3 v-if="records.length > 1" class="translation-muted mb-2">第 {{ record.pageIndex + 1 }} 页</h3>
            <article
              v-for="(block, index) in record.blocks"
              :key="block.id"
              class="translation-entry"
              :class="{
                'is-active': activeId === `${record.pageIndex}:${block.id}`,
                'is-editing-pos': editingBlockId === `${record.pageIndex}:${block.id}`,
              }"
            >
              <div class="translation-entry-header">
                <button type="button" class="translation-locate" @click="emit('locate', record.pageIndex, block)">
                  <span class="translation-entry-number">{{ String(index + 1).padStart(2, '0') }}</span>
                  <span>对白 {{ index + 1 }}</span>
                  <span v-if="hasCustomPosition(record.pageIndex, block)" class="translation-entry-badge">已调位</span>
                  <Icon name="locate" :size="14" class="translation-locate-icon" />
                </button>
                <div class="translation-entry-actions">
                  <button
                    type="button"
                    class="translation-entry-action"
                    :class="{ 'is-active': editingBlockId === `${record.pageIndex}:${block.id}` }"
                    :aria-pressed="editingBlockId === `${record.pageIndex}:${block.id}`"
                    :title="editingBlockId === `${record.pageIndex}:${block.id}` ? '完成位置调整' : '调整此条位置'"
                    :aria-label="`${editingBlockId === `${record.pageIndex}:${block.id}` ? '完成调整' : '调整'}对白 ${index + 1} 的位置`"
                    :disabled="busy || !!exporting"
                    @click="emit('toggle-edit-block', record.pageIndex, block.id)"
                  >
                    <Icon name="move" :size="14" />
                  </button>
                  <button
                    type="button"
                    class="translation-entry-action is-danger"
                    title="删除此条译文"
                    :aria-label="`删除对白 ${index + 1}`"
                    :disabled="busy || !!exporting"
                    @click="emit('delete-block', record.pageIndex, block.id)"
                  >
                    <Icon name="trash-2" :size="14" />
                  </button>
                </div>
              </div>

              <div v-if="editingBlockId === `${record.pageIndex}:${block.id}`" class="translation-pos-editor">
                <div class="translation-pos-editor__top">
                  <span class="translation-muted">画布拖拽或微调（%）</span>
                  <div class="flex items-center gap-2">
                    <button
                      v-if="hasCustomPosition(record.pageIndex, block)"
                      type="button"
                      class="translation-link"
                      :disabled="busy || !!exporting"
                      @click="emit('reset-block-position', record.pageIndex, block.id)"
                    >
                      <Icon name="undo" :size="12" />恢复原位
                    </button>
                    <button type="button" class="translation-link" @click="emit('toggle-edit-block', record.pageIndex, block.id)">完成</button>
                  </div>
                </div>
                <div class="translation-pos-nudge">
                  <span class="text-xs text-[color:var(--text-dim)]">方向微移</span>
                  <div class="translation-pos-nudge__btns">
                    <button type="button" class="translation-nudge-btn" title="向左微移 1%" aria-label="向左微移" :disabled="busy || !!exporting" @click="nudgeBlock(record.pageIndex, block, -0.01, 0)"><Icon name="arrow-left" :size="13" /></button>
                    <button type="button" class="translation-nudge-btn" title="向上微移 1%" aria-label="向上微移" :disabled="busy || !!exporting" @click="nudgeBlock(record.pageIndex, block, 0, -0.01)"><Icon name="arrow-up" :size="13" /></button>
                    <button type="button" class="translation-nudge-btn" title="向下微移 1%" aria-label="向下微移" :disabled="busy || !!exporting" @click="nudgeBlock(record.pageIndex, block, 0, 0.01)"><Icon name="arrow-down" :size="13" /></button>
                    <button type="button" class="translation-nudge-btn" title="向右微移 1%" aria-label="向右微移" :disabled="busy || !!exporting" @click="nudgeBlock(record.pageIndex, block, 0.01, 0)"><Icon name="arrow-right" :size="13" /></button>
                  </div>
                </div>
                <div class="translation-pos-grid">
                  <label><span>X</span><input type="number" min="0" max="98" step="0.5" :value="pct(blockRect(record.pageIndex, block).x)" :disabled="busy || !!exporting" @change="updateRectField(record.pageIndex, block, 'x', ($event.target as HTMLInputElement).value)" /></label>
                  <label><span>Y</span><input type="number" min="0" max="98" step="0.5" :value="pct(blockRect(record.pageIndex, block).y)" :disabled="busy || !!exporting" @change="updateRectField(record.pageIndex, block, 'y', ($event.target as HTMLInputElement).value)" /></label>
                  <label><span>宽</span><input type="number" min="2" max="100" step="0.5" :value="pct(blockRect(record.pageIndex, block).width)" :disabled="busy || !!exporting" @change="updateRectField(record.pageIndex, block, 'width', ($event.target as HTMLInputElement).value)" /></label>
                  <label><span>高</span><input type="number" min="2" max="100" step="0.5" :value="pct(blockRect(record.pageIndex, block).height)" :disabled="busy || !!exporting" @change="updateRectField(record.pageIndex, block, 'height', ($event.target as HTMLInputElement).value)" /></label>
                </div>
              </div>

              <TranslationText :block="block" :busy="busy" @correct="emit('correct', record.pageIndex, block.id, $event)" />
              <TypesettingEditor v-if="displayMode === 'typeset'" :block="block" :edit="edits?.[record.pageIndex]?.[block.id]" :busy="busy || !!exporting" @save="emit('edit-typesetting', record.pageIndex, block.id, $event)" @apply-style-page="emit('apply-style-page', $event)" />
            </article>
          </section>
        </template>
        <div v-else class="translation-empty"><Icon name="languages" :size="30" /><p class="mt-3 font-semibold">读懂每一段对白</p><p class="translation-muted mt-2">翻译当前页后，点击漫画中的编号查看译文。漏掉的文字可以框选补译。</p></div>
      </div>
    </div>
    <footer class="translation-panel-footer"><button type="button" class="translation-link" :disabled="busy || !ready" @click="emit('translate', true)"><Icon name="refresh" :size="14" />重新识别本页</button><button type="button" class="translation-link is-danger" :disabled="busy" @click="emit('clear')">清除此书缓存</button></footer>
  </aside>
</template>
