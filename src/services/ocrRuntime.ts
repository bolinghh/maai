import { invoke, isTauri } from '@tauri-apps/api/core'
import { waitWithSignal } from '../utils/taskQueue'

export interface OcrRuntimeStatus {
  installed: boolean
  source: 'appdata' | 'bundled' | 'portable' | 'dev' | 'none'
  path: string
  removable: boolean
}

const starts = new Map<string, Promise<void>>()
/** Start ownership lives in Rust; callers can cancel their wait without cancelling other readers. */
export async function ensureOCRRuntime(endpoint: string, signal: AbortSignal) {
  if (!isTauri()) return
  endpoint = new URL(endpoint).origin
  let task = starts.get(endpoint)
  if (!task) {
    task = invoke<void>('start_local_ocr', { endpoint }).finally(() => starts.delete(endpoint))
    starts.set(endpoint, task)
  }
  await waitWithSignal(task, signal)
}

export async function getOCRRuntimeStatus(): Promise<OcrRuntimeStatus | null> {
  if (!isTauri()) return null
  return invoke<OcrRuntimeStatus>('get_ocr_runtime_status')
}

export async function installOCRRuntimePack(path: string): Promise<OcrRuntimeStatus> {
  return invoke<OcrRuntimeStatus>('install_ocr_runtime_pack', { path })
}

export async function removeOCRRuntimePack(): Promise<OcrRuntimeStatus> {
  return invoke<OcrRuntimeStatus>('remove_ocr_runtime_pack')
}
