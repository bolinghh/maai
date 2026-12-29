<script setup lang="ts">
import { TooltipContent, TooltipPortal, TooltipRoot, TooltipTrigger } from 'reka-ui'

withDefaults(
  defineProps<{
    text: string
    shortcut?: string
    side?: 'top' | 'bottom' | 'left' | 'right'
    disabled?: boolean
  }>(),
  {
    side: 'top',
    disabled: false,
  },
)
</script>

<template>
  <TooltipRoot v-if="!disabled && text">
    <TooltipTrigger as-child>
      <slot />
    </TooltipTrigger>
    <TooltipPortal>
      <TooltipContent :side="side" :side-offset="7" class="ui-tooltip-content">
        <span>{{ text }}</span>
        <kbd v-if="shortcut" class="ui-tooltip-kbd">{{ shortcut }}</kbd>
      </TooltipContent>
    </TooltipPortal>
  </TooltipRoot>
  <slot v-else />
</template>
