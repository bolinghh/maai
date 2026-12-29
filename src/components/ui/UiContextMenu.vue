<script setup lang="ts">
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuPortal,
  ContextMenuRoot,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from 'reka-ui'
import Icon from '../Icon.vue'

export type ContextMenuEntry =
  | {
      type: 'item'
      label: string
      icon?: string
      filled?: boolean
      shortcut?: string
      danger?: boolean
      disabled?: boolean
      action: () => void
    }
  | { type: 'separator' }
  | { type: 'label'; label: string }

withDefaults(
  defineProps<{
    items: ContextMenuEntry[]
    disabled?: boolean
  }>(),
  { disabled: false },
)
</script>

<template>
  <ContextMenuRoot v-if="!disabled && items.length">
    <ContextMenuTrigger as-child>
      <slot />
    </ContextMenuTrigger>
    <ContextMenuPortal>
      <ContextMenuContent class="ui-menu-content" :collision-padding="10">
        <template v-for="(entry, idx) in items" :key="idx">
          <ContextMenuSeparator v-if="entry.type === 'separator'" class="ui-menu-sep" />
          <ContextMenuLabel v-else-if="entry.type === 'label'" class="ui-menu-label">
            {{ entry.label }}
          </ContextMenuLabel>
          <ContextMenuItem
            v-else
            class="ui-menu-item"
            :class="entry.danger ? 'is-danger' : ''"
            :disabled="entry.disabled"
            @select="entry.action()"
          >
            <Icon
              v-if="entry.icon"
              :name="entry.icon"
              :size="15"
              :stroke-width="1.75"
              :filled="entry.filled"
              trigger="parent"
            />
            <span class="truncate">{{ entry.label }}</span>
            <span v-if="entry.shortcut" class="ui-menu-shortcut">{{ entry.shortcut }}</span>
          </ContextMenuItem>
        </template>
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
  <slot v-else />
</template>
