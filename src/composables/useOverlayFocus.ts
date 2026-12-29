import { nextTick, onBeforeUnmount, watch, type Ref } from 'vue'
import { focusFirst, trapFocus } from '../utils/focus'

/**
 * 浮层焦点管理：打开时把焦点移入浮层首个可聚焦元素，关闭或卸载时回填到「打开浮层的那个元素」。
 */
export function useOverlayFocus(
  visible: Ref<boolean>,
  root: Ref<HTMLElement | undefined>,
  onAfterClose?: () => void,
) {
  let opener: HTMLElement | null = null

  function restoreOpener() {
    const target = opener
    opener = null
    if (target && target.isConnected) target.focus()
  }

  watch(visible, async (isOpen) => {
    if (isOpen) {
      // 打开瞬间记录触发元素; 由快捷键等非指针方式打开时 activeElement 可能是 body, 回填时跳过
      const active = document.activeElement as HTMLElement | null
      if (!opener) opener = active && active !== document.body ? active : null
      await nextTick()
      if (visible.value) focusFirst(root.value ?? null)
    } else {
      await nextTick()
      restoreOpener()
    }
  }, { immediate: true })

  onBeforeUnmount(() => {
    restoreOpener()
  })

  /** 打开浮层：统一入口（集中记录 opener） */
  function open() {
    visible.value = true
  }

  /** 关闭浮层：可见性复位 + 可选收尾回调 */
  function close() {
    visible.value = false
    onAfterClose?.()
  }

  function trap(event: KeyboardEvent) {
    trapFocus(event, root.value ?? null)
  }

  return { open, close, trap }
}
