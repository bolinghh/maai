<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { sharpenImageToCanvas } from '../../utils/sharpen'
import type { AutoCropBox } from '../../utils/autoCrop'

const props = defineProps<{
  image: HTMLImageElement | null | undefined
  crop?: AutoCropBox | null
  radius: number
  strength: number
  threshold: number
}>()

const canvasEl = ref<HTMLCanvasElement | null>(null)
const ready = ref(false)
let rafId = 0
let debounceTimer = 0
let generation = 0

function scheduleRender() {
  const current = ++generation
  if (debounceTimer) {
    window.clearTimeout(debounceTimer)
    debounceTimer = 0
  }
  if (rafId) cancelAnimationFrame(rafId)
  rafId = requestAnimationFrame(() => {
    rafId = 0
    const cv = canvasEl.value
    const img = props.image
    if (!cv || !img || !img.complete || !img.naturalWidth || !img.naturalHeight) {
      ready.value = false
      return
    }
    void sharpenImageToCanvas(
      img,
      cv,
      { radius: props.radius, strength: props.strength, threshold: props.threshold },
      props.crop?.cropped ? props.crop : null,
    ).then((ok) => {
      if (current === generation) ready.value = ok
    })
  })
}

function scheduleSliderRender() {
  if (debounceTimer) window.clearTimeout(debounceTimer)
  debounceTimer = window.setTimeout(() => {
    debounceTimer = 0
    scheduleRender()
  }, 140)
}

watch(
  () => [
    props.image,
    props.crop?.x,
    props.crop?.y,
    props.crop?.width,
    props.crop?.height,
    props.crop?.cropped,
  ] as const,
  scheduleRender,
)

watch(
  () => [props.radius, props.strength, props.threshold] as const,
  scheduleSliderRender,
)

onMounted(scheduleRender)

onBeforeUnmount(() => {
  generation++
  if (debounceTimer) window.clearTimeout(debounceTimer)
  if (rafId) cancelAnimationFrame(rafId)
  if (canvasEl.value) {
    canvasEl.value.width = 0
    canvasEl.value.height = 0
  }
})
</script>

<template>
  <canvas v-show="ready" ref="canvasEl" aria-hidden="true" />
</template>
