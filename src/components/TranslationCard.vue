<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { TranslationActivation } from '../types/translation'
import TranslationText from './TranslationText.vue'
import Icon from './Icon.vue'

const props = defineProps<{ active: TranslationActivation; busy: boolean; error?: string; topbarVisible?: boolean }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'correct', source: string): void; (e: 'edit-position'): void; (e: 'delete'): void }>()
const style = ref({ left: '16px', top: '124px', width: '320px', visibility: 'hidden' as 'visible' | 'hidden' })
const card = ref<HTMLElement>()
let frame = 0
let ro: ResizeObserver | undefined

function updatePosition() {
  frame = 0
  const anchor = props.active.anchor
  if (!anchor.isConnected) { emit('close'); return }
  const rect = anchor.getBoundingClientRect()
  const stage = anchor.closest('.reader-stage')?.getBoundingClientRect()
  const stageLeft = stage?.left || 0, stageRight = stage?.right ?? window.innerWidth
  const width = Math.min(320, Math.max(220, stageRight - stageLeft - 24))
  const height = card.value?.offsetHeight || 240
  const minTop = props.topbarVisible === false ? 16 : 84
  const left = Math.max(stageLeft + 12, Math.min(rect.right + 12 + width < stageRight ? rect.right + 12 : rect.left - width - 12, stageRight - width - 12))
  const top = Math.max(minTop, Math.min(rect.top, window.innerHeight - height - 12))
  const next = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, width: `${Math.round(width)}px`, visibility: (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < stageLeft || rect.left > stageRight ? 'hidden' : 'visible') as 'visible' | 'hidden' }
  if (next.left !== style.value.left || next.top !== style.value.top || next.width !== style.value.width || next.visibility !== style.value.visibility) style.value = next
}

function schedulePosition() {
  if (frame) return
  frame = requestAnimationFrame(updatePosition)
}

function bindObservers() {
  ro?.disconnect()
  if (typeof ResizeObserver === 'undefined') return
  ro = new ResizeObserver(schedulePosition)
  if (props.active.anchor.isConnected) ro.observe(props.active.anchor)
  const stage = props.active.anchor.closest('.reader-stage')
  if (stage) ro.observe(stage)
  if (card.value) ro.observe(card.value)
}

function onOutsidePointerDown(event: PointerEvent) {
  const target = event.target as Node | null
  if (!target) return
  if (card.value?.contains(target)) return
  if (props.active.anchor.contains(target)) return
  if ((target as HTMLElement).closest?.('.translation-region')) return
  emit('close')
}

function closeAndRestore() {
  const anchor = props.active.anchor
  emit('close')
  if (anchor.isConnected) anchor.focus()
}

watch(() => [props.active, props.topbarVisible], () => {
  bindObservers()
  schedulePosition()
})

onMounted(async () => {
  bindObservers()
  schedulePosition()
  window.addEventListener('resize', schedulePosition, { passive: true })
  window.addEventListener('scroll', schedulePosition, { capture: true, passive: true })
  window.addEventListener('pointerdown', onOutsidePointerDown, true)
  await nextTick()
  card.value?.focus({ preventScroll: true })
})
onBeforeUnmount(() => {
  if (frame) cancelAnimationFrame(frame)
  ro?.disconnect()
  window.removeEventListener('resize', schedulePosition)
  window.removeEventListener('scroll', schedulePosition, true)
  window.removeEventListener('pointerdown', onOutsidePointerDown, true)
})
</script>
<template>
  <Teleport to="body">
    <section ref="card" tabindex="-1" class="translation-card" :style="style" role="region" aria-label="对白译文" @wheel.stop @keydown.esc.stop.prevent="closeAndRestore">
      <header class="translation-row justify-between mb-2.5">
        <span class="translation-muted font-medium">第 {{ active.pageIndex + 1 }} 页 · 对白译文</span>
        <div class="flex items-center gap-0.5">
          <button type="button" class="icon-button !h-8 !w-8 !basis-8" title="调整此条位置" aria-label="调整此条位置" :disabled="busy" @click="emit('edit-position')"><Icon name="move" :size="15" /></button>
          <button type="button" class="icon-button !h-8 !w-8 !basis-8 text-[color:var(--text-dim)] hover:text-[color:var(--danger)]" title="删除此条对白" aria-label="删除此条对白" :disabled="busy" @click="emit('delete')"><Icon name="trash-2" :size="15" /></button>
          <button type="button" class="icon-button !h-8 !w-8 !basis-8" aria-label="关闭对白译文" @click="closeAndRestore"><Icon name="x" :size="15" /></button>
        </div>
      </header>
      <TranslationText :block="active.block" :busy="busy" @correct="emit('correct', $event)" />
      <p v-if="error" class="translation-error mt-3" role="alert">{{ error }}</p>
    </section>
  </Teleport>
</template>
