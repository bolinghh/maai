const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function visibleFocusable(root: HTMLElement | null | undefined): HTMLElement[] {
  if (!root) return []
  return [...root.querySelectorAll<HTMLElement>(focusableSelector)].filter(
    (el) => !el.hasAttribute('disabled') && el.offsetParent !== null,
  )
}

function isCloseOrDangerButton(el: HTMLElement): boolean {
  if (el.tagName !== 'BUTTON') return false
  if (el.classList.contains('btn--danger') || el.classList.contains('comic-btn--danger')) return true
  const label = el.getAttribute('aria-label') || el.getAttribute('title') || ''
  if (el.classList.contains('icon-button') && label.includes('关闭')) return true
  return false
}

export function focusFirst(root: HTMLElement | null | undefined) {
  if (!root) return
  const items = visibleFocusable(root)
  if (!items.length) return
  const explicit = items.find((el) => el.hasAttribute('data-autofocus') || el.hasAttribute('autofocus'))
  if (explicit) { explicit.focus(); return }
  const field = items.find((el) => el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')
  if (field) { field.focus(); return }
  const safe = items.find((el) => !isCloseOrDangerButton(el))
  ;(safe ?? items[0])!.focus()
}

export function trapFocus(event: KeyboardEvent, root: HTMLElement | null | undefined) {
  if (event.key !== 'Tab' || !root) return
  const items = visibleFocusable(root)
  if (!items.length) return
  const first = items[0]
  const last = items[items.length - 1]
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

/** Menu navigation skips unavailable actions and wraps at either end. */
export function navigateMenu(event: KeyboardEvent, root: HTMLElement | null | undefined) {
  trapFocus(event, root)
  if (!root || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const items = [...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].filter(item => !item.disabled)
  if (!items.length) return
  const current = items.indexOf(document.activeElement as HTMLButtonElement)
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : event.key === 'ArrowDown' ? (current + 1) % items.length : (current - 1 + items.length) % items.length
  event.preventDefault()
  items[index].focus()
}
