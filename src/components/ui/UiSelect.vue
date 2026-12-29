<script setup lang="ts">
import { computed } from 'vue'
import {
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from 'reka-ui'
import Icon from '../Icon.vue'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

const EMPTY_SENTINEL = '__MAAI_EMPTY_OPTION__'

const props = withDefaults(
  defineProps<{
    modelValue?: string
    options: SelectOption[]
    placeholder?: string
    disabled?: boolean
    ariaLabel?: string
    id?: string
    size?: 'sm' | 'md'
    variant?: 'default' | 'ghost'
    triggerClass?: string
  }>(),
  {
    modelValue: '',
    placeholder: '请选择',
    disabled: false,
    size: 'md',
    variant: 'default',
    triggerClass: '',
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'change', value: string): void
}>()

const internalValue = computed({
  get: () => (props.modelValue === '' ? EMPTY_SENTINEL : props.modelValue),
  set: (v: string) => {
    const decoded = v === EMPTY_SENTINEL ? '' : v
    emit('update:modelValue', decoded)
    emit('change', decoded)
  },
})

const mappedOptions = computed(() =>
  props.options.map((opt) => ({
    ...opt,
    rawValue: opt.value === '' ? EMPTY_SENTINEL : opt.value,
  })),
)

const activeLabel = computed(() => {
  const found = props.options.find((o) => o.value === props.modelValue)
  return found?.label ?? ''
})
</script>

<template>
  <SelectRoot v-model="internalValue" :disabled="disabled">
    <SelectTrigger
      :id="id"
      :aria-label="ariaLabel"
      class="ui-select-trigger"
      :class="[
        size === 'sm' ? 'is-sm' : '',
        variant === 'ghost' ? 'is-ghost' : '',
        triggerClass,
      ]"
    >
      <SelectValue :placeholder="placeholder" class="ui-select-value">
        {{ activeLabel || placeholder }}
      </SelectValue>
      <Icon name="chevron-down" :size="14" :stroke-width="1.9" trigger="none" class="ui-select-chevron" />
    </SelectTrigger>

    <SelectPortal>
      <SelectContent class="ui-select-content" position="popper" :side-offset="5" align="start">
        <SelectViewport class="ui-select-viewport">
          <SelectItem
            v-for="opt in mappedOptions"
            :key="opt.rawValue"
            :value="opt.rawValue"
            :disabled="opt.disabled"
            class="ui-select-item"
          >
            <SelectItemText>{{ opt.label }}</SelectItemText>
            <SelectItemIndicator class="ui-select-indicator">
              <Icon name="check" :size="14" :stroke-width="2" trigger="none" />
            </SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
