<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { dismissDialog, resolveDialog, useDialogState } from '../composables/useDialog'
import { focusFirst, trapFocus } from '../utils/focus'
import Icon from './Icon.vue'

const state = useDialogState()
const dialog = ref<HTMLElement>()
let opener: HTMLElement | null = null

watch(
  () => [state.visible, state.generation] as const,
  async ([open], prev) => {
    if (open) {
      if (!prev?.[0]) opener = document.activeElement as HTMLElement | null
      await nextTick()
      focusFirst(dialog.value)
    } else {
      const target = opener
      opener = null
      if (target?.isConnected) target.focus()
    }
  },
)
</script>

<template>
  <Teleport to="body">
    <Transition name="view">
      <div
        v-if="state.visible"
        class="app-dialog-scrim fixed inset-0 z-[120] grid place-items-center p-6"
        @click.self="dismissDialog()"
        @keydown.esc.stop.prevent="dismissDialog()"
        @keydown="trapFocus($event, dialog)"
      >
        <section
          ref="dialog"
          class="card app-confirmation-dialog flex w-[420px] max-w-full flex-col gap-4 p-5"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="app-dialog-title"
          aria-describedby="app-dialog-message"
        >
          <div class="app-dialog-heading flex items-start justify-between gap-3">
            <h2 id="app-dialog-title" class="font-display text-lg font-bold text-[color:var(--text)]">{{ state.title }}</h2>
            <button type="button" class="icon-button" aria-label="关闭" title="关闭" @click="dismissDialog()"><Icon name="x" :size="19" /></button>
          </div>
          <p id="app-dialog-message" class="app-dialog-body whitespace-pre-line text-sm leading-6 text-[color:var(--text)]">{{ state.message }}</p>
          <div v-if="state.kind === 'prompt'" class="flex flex-col gap-2">
            <input
              v-model="state.inputValue"
              data-autofocus
              :type="state.inputType"
              :placeholder="state.placeholder"
              autocomplete="off"
              class="h-10 w-full rounded-lg border border-[color:var(--line)] bg-[color:var(--canvas)] px-3 text-sm text-[color:var(--text)] outline-none focus:border-[color:var(--accent)]"
              @keyup.enter="!$event.isComposing && resolveDialog(true)"
            />
            <label v-if="state.checkboxLabel" class="flex items-center gap-2 text-xs text-[color:var(--text-dim)] cursor-pointer">
              <input v-model="state.checked" type="checkbox" />
              <span>{{ state.checkboxLabel }}</span>
            </label>
          </div>
          <div class="app-dialog-actions flex flex-wrap justify-end gap-2">
            <button v-if="state.kind === 'confirm' || state.kind === 'prompt' || state.kind === 'choice'" type="button" class="btn btn--ghost" @click="resolveDialog('cancel')">{{ state.cancelText }}</button>
            <button v-if="state.kind === 'choice' && state.secondaryText" type="button" class="btn" @click="resolveDialog('secondary')">{{ state.secondaryText }}</button>
            <button
              type="button"
              class="btn"
              :class="state.danger ? 'btn--danger' : 'btn--primary'"
              @click="resolveDialog('confirm')"
            >{{ state.confirmText }}</button>
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>
