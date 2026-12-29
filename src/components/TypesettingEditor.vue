<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { TranslationBlock, TranslationRect, TypesettingEdit } from '../types/translation'
import { allTypesettingFonts, TYPESETTING_STYLE_PRESETS, type TypesettingStylePreset } from '../services/typesettingRenderer'
import { importCustomFont, loadCustomFonts } from '../services/customFonts'
import { normalizeRect } from '../utils/translationImage'
import { confirmDialog } from '../composables/useDialog'
import { useToast } from '../composables/useToast'
import UiSelect from './ui/UiSelect.vue'

const directionOptions = [
  { value: 'auto', label: '自动' },
  { value: 'h', label: '横排' },
  { value: 'v', label: '竖排' },
]
const alignOptions = [
  { value: 'center', label: '居中' },
  { value: 'left', label: '左对齐' },
  { value: 'right', label: '右对齐' },
]
const eraseShapeOptions = [
  { value: 'rect', label: '矩形' },
  { value: 'rounded', label: '圆角矩形' },
  { value: 'ellipse', label: '椭圆气泡' },
]

const props = defineProps<{ block: TranslationBlock; edit?: TypesettingEdit; busy: boolean }>()
const emit = defineEmits<{
  (e: 'save', value: Partial<TypesettingEdit> | null): void
  (e: 'apply-style-page', value: Partial<TypesettingEdit>): void
}>()

const toast = useToast()
const fontInput = ref<HTMLInputElement>()
const text = ref(''), manual = ref(false), autoSize = ref(true), size = ref(20), skip = ref(false), direction = ref<'auto' | 'h' | 'v'>('auto'), error = ref('')
const fontFamily = ref(''), fontWeight = ref<'normal' | 'bold'>('normal')
const fgColor = ref('#000000'), bgColor = ref('#ffffff'), strokeColor = ref('#ffffff'), strokeWidth = ref(0), lineHeight = ref(1.25)
const angle = ref(0), textAlign = ref<'left' | 'center' | 'right'>('center'), eraseShape = ref<'rect' | 'rounded' | 'ellipse'>('rect')
const erase = ref<TranslationRect>({ x: 0, y: 0, width: 1, height: 1 }), layout = ref<TranslationRect>({ ...erase.value })
const dirty = ref(false)
const fields = [{ key: 'x', label: '左侧' }, { key: 'y', label: '顶部' }, { key: 'width', label: '宽度' }, { key: 'height', label: '高度' }] as const
const asPercent = (rect: TranslationRect) => Object.fromEntries(Object.entries(rect).map(([key, value]) => [key, Math.round(value * 10000) / 100])) as unknown as TranslationRect

const fontOptions = computed(() => [
  { value: '', label: '跟随默认' },
  ...allTypesettingFonts().map((font) => ({ value: font.key, label: font.label })),
])

onMounted(() => { void loadCustomFonts() })

function syncAllFromProps() {
  text.value = props.edit?.translation ?? props.block.translation
  manual.value = !!props.edit?.eraseRect
  autoSize.value = !props.edit?.fontSize
  size.value = (props.edit?.fontSize || .02) * 1000
  skip.value = !!props.edit?.skip
  direction.value = props.edit?.direction || 'auto'
  fontFamily.value = props.edit?.fontFamily || ''
  fontWeight.value = props.edit?.fontWeight || 'normal'
  fgColor.value = props.edit?.fgColor || props.block.typesetting?.fgColor || '#000000'
  bgColor.value = props.edit?.bgColor || props.block.typesetting?.bgColor || '#ffffff'
  strokeColor.value = props.edit?.strokeColor || props.block.typesetting?.strokeColor || '#ffffff'
  strokeWidth.value = props.edit?.strokeWidth ?? (props.block.typesetting?.strokeColor ? 2 : 0)
  lineHeight.value = props.edit?.lineHeight ?? 1.25
  angle.value = props.edit?.angle ?? Math.round(props.block.typesetting?.angle ?? 0)
  textAlign.value = props.edit?.textAlign || 'center'
  eraseShape.value = props.edit?.eraseShape || 'rect'
  erase.value = asPercent(props.edit?.eraseRect || props.block.rect)
  layout.value = asPercent(props.edit?.layoutRect || props.block.typesetting?.layoutRect || props.block.rect)
  dirty.value = false
}

watch(() => props.block.id, () => { syncAllFromProps() }, { immediate: true })
watch(() => props.edit, (next, prev) => {
  if (!dirty.value || !next) { syncAllFromProps(); return }
  const nextRect = next.layoutRect || props.block.typesetting?.layoutRect || props.block.rect
  const prevRect = prev?.layoutRect || props.block.typesetting?.layoutRect || props.block.rect
  if (JSON.stringify(nextRect) !== JSON.stringify(prevRect)) {
    layout.value = asPercent(nextRect)
  }
}, { deep: true })

function applyPreset(preset: TypesettingStylePreset) {
  const p = preset.patch
  if (p.fontFamily !== undefined) fontFamily.value = p.fontFamily
  if (p.fontWeight !== undefined) fontWeight.value = p.fontWeight
  if (p.fgColor !== undefined) fgColor.value = p.fgColor
  if (p.bgColor !== undefined) bgColor.value = p.bgColor
  if (p.strokeColor !== undefined) strokeColor.value = p.strokeColor
  if (p.strokeWidth !== undefined) strokeWidth.value = p.strokeWidth
  if (p.textAlign !== undefined) textAlign.value = p.textAlign
  if (p.lineHeight !== undefined) lineHeight.value = p.lineHeight
  dirty.value = true
  save()
}

async function onCustomFontFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const added = await importCustomFont(file)
    fontFamily.value = added.key
    dirty.value = true
    toast.success(`已导入本地字体「${added.label}」`)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '导入字体失败')
  }
}

function applyCurrentStyleToPage() {
  emit('apply-style-page', {
    direction: direction.value === 'auto' ? undefined : direction.value,
    fontFamily: fontFamily.value || undefined,
    fontWeight: fontWeight.value === 'bold' ? 'bold' : undefined,
    fgColor: fgColor.value,
    bgColor: bgColor.value,
    strokeColor: strokeWidth.value > 0 ? strokeColor.value : undefined,
    strokeWidth: strokeWidth.value,
    lineHeight: lineHeight.value !== 1.25 ? lineHeight.value : undefined,
    textAlign: textAlign.value !== 'center' ? textAlign.value : undefined,
  })
}

async function resetAuto() {
  const ok = await confirmDialog({
    title: '恢复自动嵌字设置',
    message: '确定要清除此条对白的所有自定义嵌字调整（译文、字体、配色与区域）并恢复自动排版吗？',
    confirmText: '恢复自动',
    danger: true,
  })
  if (!ok) return
  dirty.value = false
  emit('save', null)
}

function save() {
  error.value = ''
  const rect = (value: TranslationRect) => normalizeRect({ x: value.x / 100, y: value.y / 100, width: value.width / 100, height: value.height / 100 })
  const valid = (value: TranslationRect) => Object.values(value).every(Number.isFinite) && value.x >= 0 && value.y >= 0 && value.width > 0 && value.height > 0 && value.x + value.width <= 100.01 && value.y + value.height <= 100.01
  if (!valid(layout.value) || (manual.value && !valid(erase.value))) { error.value = '区域需位于页面内，宽度和高度必须大于零。'; return }
  if (!autoSize.value && (!Number.isFinite(size.value) || size.value < 8 || size.value > 80)) { error.value = '字号需在 8–80 之间。'; return }
  dirty.value = false
  emit('save', {
    translation: text.value,
    eraseRect: manual.value ? rect(erase.value) : undefined,
    eraseShape: manual.value && eraseShape.value !== 'rect' ? eraseShape.value : undefined,
    layoutRect: rect(layout.value),
    fontSize: autoSize.value ? undefined : size.value / 1000,
    skip: skip.value,
    direction: direction.value === 'auto' ? undefined : direction.value,
    fontFamily: fontFamily.value || undefined,
    fontWeight: fontWeight.value === 'bold' ? 'bold' : undefined,
    fgColor: fgColor.value,
    bgColor: bgColor.value,
    strokeColor: strokeWidth.value > 0 ? strokeColor.value : undefined,
    strokeWidth: strokeWidth.value,
    lineHeight: lineHeight.value !== 1.25 ? lineHeight.value : undefined,
    angle: angle.value !== 0 ? angle.value : undefined,
    textAlign: textAlign.value !== 'center' ? textAlign.value : undefined,
  })
}
</script>
<template>
  <details class="mt-3 border-t border-[color:var(--line)] pt-2">
    <summary class="cursor-pointer text-sm font-semibold">调整嵌字</summary>
    <p class="translation-muted mt-2">{{ block.typesetting?.safe ? '已找到可替换气泡。' : block.typesetting?.reason || '缺少气泡边界，可补做本地识别。' }}</p>

    <!-- 1-click Style Presets -->
    <div class="mt-2.5 flex flex-wrap items-center gap-1.5" role="group" aria-label="嵌字样式预设">
      <button
        v-for="preset in TYPESETTING_STYLE_PRESETS"
        :key="preset.id"
        type="button"
        class="rounded-md border border-[color:var(--line)] bg-[color:var(--surface-2)] px-2 py-1 text-[11px] font-medium text-[color:var(--text)] transition hover:border-[color:var(--accent)] hover:text-[color:var(--accent-text)]"
        :disabled="busy || skip"
        @click="applyPreset(preset)"
      >
        {{ preset.label }}
      </button>
    </div>

    <form class="mt-3 space-y-3" @input="dirty = true" @change="dirty = true" @submit.prevent="save">
      <label class="block text-sm">嵌字译文<textarea v-model="text" class="translation-input mt-1" rows="3" maxlength="6000" :disabled="busy" /></label>
      <label class="translation-row text-sm"><input v-model="skip" type="checkbox" :disabled="busy" />保留此区域原文</label>
      <div class="grid grid-cols-2 gap-2">
        <div class="block text-sm">
          <span class="block">排版方向</span>
          <UiSelect v-model="direction" :options="directionOptions" aria-label="排版方向" size="sm" trigger-class="mt-1" :disabled="busy || skip" @change="dirty = true" />
        </div>
        <div class="block text-sm">
          <div class="flex items-center justify-between gap-1">
            <span>字体</span>
            <button type="button" class="text-[11px] font-medium text-[color:var(--accent-text)] hover:underline" :disabled="busy || skip" @click="fontInput?.click()">+ 导入本地字体</button>
            <input ref="fontInput" type="file" accept=".ttf,.otf,.woff,.woff2" hidden @change="onCustomFontFile" />
          </div>
          <UiSelect v-model="fontFamily" :options="fontOptions" aria-label="嵌字字体" size="sm" trigger-class="mt-1" :disabled="busy || skip" @change="dirty = true" />
        </div>
      </div>
      <div class="grid grid-cols-2 gap-2">
        <div class="block text-sm">
          <span class="block">对齐方式</span>
          <UiSelect v-model="textAlign" :options="alignOptions" aria-label="对齐方式" size="sm" trigger-class="mt-1" :disabled="busy || skip" @change="dirty = true" />
        </div>
        <label class="block text-xs">
          <span class="flex justify-between"><span>旋转角度</span><span class="tabular-nums">{{ angle }}°</span></span>
          <input v-model.number="angle" type="range" min="-45" max="45" step="1" class="range mt-2" :disabled="busy || skip" />
        </label>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <label class="translation-row text-sm"><input type="checkbox" :checked="fontWeight === 'bold'" :disabled="busy || skip" @change="fontWeight = ($event.target as HTMLInputElement).checked ? 'bold' : 'normal'" />粗体</label>
        <label class="flex flex-1 min-w-[140px] items-center justify-end gap-2 text-xs text-[color:var(--text-dim)]"><span class="shrink-0 tabular-nums">行距 {{ lineHeight.toFixed(2) }}</span><input v-model.number="lineHeight" type="range" min="1.05" max="1.6" step="0.05" class="range max-w-[100px]" :disabled="busy || skip" /></label>
      </div>
      <div class="grid grid-cols-3 gap-1.5 text-xs">
        <label class="flex flex-col gap-1"><span>文字</span><input v-model="fgColor" type="color" class="h-7 w-full rounded border border-[color:var(--line)] bg-transparent p-0.5" :disabled="busy || skip" /></label>
        <label class="flex flex-col gap-1"><span>底色</span><input v-model="bgColor" type="color" class="h-7 w-full rounded border border-[color:var(--line)] bg-transparent p-0.5" :disabled="busy || skip" /></label>
        <label class="flex flex-col gap-1"><span>描边</span><input v-model="strokeColor" type="color" class="h-7 w-full rounded border border-[color:var(--line)] bg-transparent p-0.5" :disabled="busy || skip || strokeWidth === 0" /></label>
      </div>
      <label class="block text-xs">描边粗细（{{ strokeWidth }}）<input v-model.number="strokeWidth" type="range" min="0" max="6" step="1" class="range mt-1" :disabled="busy || skip" /></label>
      <label class="translation-row text-sm"><input v-model="manual" type="checkbox" :disabled="busy || skip" />手动指定擦除区域</label>
      <fieldset v-if="manual" :disabled="busy || skip" class="space-y-2">
        <legend class="translation-muted">指定范围将填充底色覆盖原文，可选椭圆避免切边。</legend>
        <div class="block text-xs">
          <span class="block mb-1">擦除形状</span>
          <UiSelect v-model="eraseShape" :options="eraseShapeOptions" aria-label="擦除形状" size="sm" @change="dirty = true" />
        </div>
        <div class="grid grid-cols-2 gap-2"><label v-for="field in fields" :key="field.key" class="text-sm">擦除{{ field.label }}<input v-model.number="erase[field.key]" type="number" min="0" max="100" step="0.1" class="translation-input mt-1" required /></label></div>
      </fieldset>
      <label class="translation-row text-sm"><input v-model="autoSize" type="checkbox" :disabled="busy || skip" />自动适配字号</label>
      <label v-if="!autoSize" class="block text-sm">字号<input v-model.number="size" type="number" min="8" max="80" step="1" class="translation-input mt-1" :disabled="busy || skip" /><span class="translation-muted">文字大小随页面缩放。</span></label>
      <p v-if="error" class="translation-error" role="alert">{{ error }}</p>
      <div class="translation-row flex-wrap">
        <button class="comic-btn comic-btn--accent !min-h-8 !py-1 text-xs" type="submit" :disabled="busy">{{ dirty ? '保存调整 *' : '保存调整' }}</button>
        <button class="comic-btn !min-h-8 !py-1 text-xs" type="button" :disabled="busy || skip" @click="applyCurrentStyleToPage">应用样式到本页</button>
        <button class="comic-btn comic-btn--ghost !min-h-8 !py-1 text-xs" type="button" :disabled="busy" @click="resetAuto">恢复自动</button>
      </div>
    </form>
  </details>
</template>
