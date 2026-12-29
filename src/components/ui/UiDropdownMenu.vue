<script setup lang="ts">
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from 'reka-ui'
import Icon from '../Icon.vue'

export type DropdownMenuEntry =
  | {
      type: 'item'
      label: string
      description?: string
      icon?: string
      danger?: boolean
      disabled?: boolean
      action: () => void
    }
  | { type: 'separator' }
  | { type: 'label'; label: string }
  | { type: 'hint'; text: string }

withDefaults(
  defineProps<{
    items: DropdownMenuEntry[]
    align?: 'start' | 'center' | 'end'
    contentClass?: string
  }>(),
  {
    align: 'end',
    contentClass: '',
  },
)
</script>

<template>
  <DropdownMenuRoot>
    <DropdownMenuTrigger as-child>
      <slot />
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        class="ui-menu-content"
        :class="contentClass"
        :align="align"
        :side-offset="6"
        :collision-padding="10"
      >
        <template v-for="(entry, idx) in items" :key="idx">
          <DropdownMenuSeparator v-if="entry.type === 'separator'" class="ui-menu-sep" />
          <DropdownMenuLabel v-else-if="entry.type === 'label'" class="ui-menu-label">
            {{ entry.label }}
          </DropdownMenuLabel>
          <p v-else-if="entry.type === 'hint'" class="ui-menu-hint">
            {{ entry.text }}
          </p>
          <DropdownMenuItem
            v-else
            class="ui-menu-item"
            :class="[
              entry.danger ? 'is-danger' : '',
              entry.description ? 'is-rich' : '',
            ]"
            :disabled="entry.disabled"
            @select="entry.action()"
          >
            <Icon
              v-if="entry.icon"
              :name="entry.icon"
              :size="16"
              :stroke-width="1.75"
              trigger="parent"
              class="mt-0.5 self-start"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-medium">{{ entry.label }}</span>
              <span v-if="entry.description" class="ui-menu-item__desc">{{ entry.description }}</span>
            </span>
          </DropdownMenuItem>
        </template>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
