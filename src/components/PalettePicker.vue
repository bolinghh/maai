<script setup lang="ts">
import { useTheme } from '../composables/useTheme'

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false })

const { palette, isDark, setPalette, palettes } = useTheme()
</script>

<template>
  <div
    class="palette-picker"
    :class="compact ? 'is-compact' : ''"
    role="radiogroup"
    aria-label="主题色板"
  >
    <button
      v-for="item in palettes"
      :key="item.v"
      type="button"
      class="palette-swatch"
      :class="{ 'is-active': palette === item.v }"
      role="radio"
      :aria-checked="palette === item.v"
      :title="`${item.label} · ${item.subtitle}`"
      :aria-label="`${item.label}：${item.subtitle}`"
      @click="setPalette(item.v)"
    >
      <span
        class="palette-swatch__dot"
        :style="{ backgroundColor: isDark ? item.swatchDark : item.swatchLight }"
        aria-hidden="true"
      />
      <span v-if="!compact" class="palette-swatch__label">{{ item.label }}</span>
    </button>
  </div>
</template>
