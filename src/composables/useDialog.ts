import { reactive } from 'vue'

export interface DialogOptions {
  signal?: AbortSignal
  title?: string
  message: string
  confirmText?: string
  cancelText?: string
  /** 危险操作(删除等): 确认按钮用强调/危险色 */
  danger?: boolean
}

export interface PromptOptions {
  signal?: AbortSignal
  title?: string
  message: string
  placeholder?: string
  inputType?: 'text' | 'password'
  defaultValue?: string
  confirmText?: string
  cancelText?: string
  checkboxLabel?: string
  defaultChecked?: boolean
}

export interface PromptResult {
  value: string
  checked: boolean
}

interface DialogState {
  kind: 'confirm' | 'alert' | 'prompt'
  visible: boolean
  title: string
  message: string
  confirmText: string
  cancelText: string
  danger: boolean
  inputType: 'text' | 'password'
  inputValue: string
  placeholder: string
  checkboxLabel: string
  checked: boolean
  resolve: ((value: boolean) => void) | null
}

// 单例: 全应用共享一个对话框实例, 由 <AppDialog> 渲染。原生 confirm()/alert() 无法主题化且会阻塞,
// 这里用 Promise 化的应用内对话框替代, 支持亮/暗主题、焦点陷阱与 Esc 取消。
const state = reactive<DialogState>({
  kind: 'alert',
  visible: false,
  title: '',
  message: '',
  confirmText: '',
  cancelText: '',
  danger: false,
  inputType: 'text',
  inputValue: '',
  placeholder: '',
  checkboxLabel: '',
  checked: false,
  resolve: null,
})

function open(kind: 'confirm' | 'alert' | 'prompt', opts: DialogOptions & Partial<PromptOptions>): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (opts.signal?.aborted) { resolve(false); return }
    if (state.resolve) settle(false, 'preempted')
    state.kind = kind
    state.title = opts.title || (kind === 'prompt' ? '请输入' : kind === 'confirm' ? '请确认' : '提示')
    state.message = opts.message
    state.confirmText = opts.confirmText || (kind === 'confirm' || kind === 'prompt' ? '确定' : '好的')
    state.cancelText = opts.cancelText || '取消'
    state.danger = !!opts.danger
    state.inputType = opts.inputType || 'text'
    state.inputValue = opts.defaultValue || ''
    state.placeholder = opts.placeholder || ''
    state.checkboxLabel = opts.checkboxLabel || ''
    state.checked = !!opts.defaultChecked
    const abort = () => { if (state.resolve === complete) settle(false, 'dismiss') }
    const complete = (value: boolean) => { opts.signal?.removeEventListener('abort', abort); resolve(value) }
    state.resolve = complete
    opts.signal?.addEventListener('abort', abort, { once: true })
    state.visible = true
  })
}

/** 结算当前对话框: 清空 resolver 后回调, 保证幂等(重复调用不会二次 resolve) */
function settle(value: boolean, reason: DialogCloseReason) {
  const resolver = state.resolve
  state.resolve = null
  state.visible = false
  lastCloseReason = reason
  resolver?.(value)
}

export function useDialogState() {
  return state
}

/** 替代 window.confirm —— 返回 Promise<boolean> */
export function confirmDialog(opts: DialogOptions | string): Promise<boolean> {
  return open('confirm', typeof opts === 'string' ? { message: opts } : opts)
}

/** 替代 window.alert —— 返回 Promise<void> */
export async function alertDialog(opts: DialogOptions | string): Promise<void> {
  await open('alert', typeof opts === 'string' ? { message: opts } : opts)
}

/** 主题化输入弹窗（支持密码输入与可选记住复选框） */
export async function promptDialog(opts: PromptOptions): Promise<PromptResult | null> {
  const ok = await open('prompt', opts)
  return ok ? { value: state.inputValue, checked: state.checked } : null
}

/** 对话框关闭原因: confirm/cancel 为用户操作, dismiss 为点击遮罩/Esc, preempted 为被新对话框顶替 */
export type DialogCloseReason = 'confirm' | 'cancel' | 'dismiss' | 'preempted'

let lastCloseReason: DialogCloseReason = 'cancel'

/** 最近一次对话框的关闭原因 (供需要区分「被顶替」与「用户取消」的调用方查询) */
export function lastDialogCloseReason(): DialogCloseReason {
  return lastCloseReason
}

/** 由 <AppDialog> 调用以结算当前对话框 */
export function resolveDialog(value: boolean) {
  settle(value, value ? 'confirm' : 'cancel')
}

/** 点击遮罩 / 按 Esc 关闭: 同「取消」结果, 但记录原因便于区分 */
export function dismissDialog() {
  settle(false, 'dismiss')
}
