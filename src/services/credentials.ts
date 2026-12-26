import { invoke, isTauri } from '@tauri-apps/api/core'

export type CredentialKey =
  | 'deepl'
  | 'tencent'
  | 'libretranslate'
  | 'compatible'
  | 'indextranslate'
  | 'mymemory-email'
  | 'archive-passwords'

const ALL_KEYS: CredentialKey[] = [
  'deepl',
  'tencent',
  'libretranslate',
  'compatible',
  'indextranslate',
  'mymemory-email',
]

export async function getStoredCredential(key: CredentialKey): Promise<string> {
  if (!isTauri()) return ''
  try {
    const value = await invoke<string | null>('get_stored_credential', { key })
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

export async function setStoredCredential(key: CredentialKey, value: string): Promise<void> {
  if (!isTauri()) return
  if (!value.trim()) {
    await deleteStoredCredential(key)
    return
  }
  await invoke('set_stored_credential', { key, value: value.trim() })
}

export async function deleteStoredCredential(key: CredentialKey): Promise<void> {
  if (!isTauri()) return
  await invoke('delete_stored_credential', { key }).catch(() => undefined)
}

export async function clearAllStoredCredentials(): Promise<void> {
  if (!isTauri()) return
  await Promise.all(ALL_KEYS.map((key) => deleteStoredCredential(key)))
}

export async function getArchivePasswords(): Promise<string[]> {
  if (!isTauri()) return []
  const raw = await getStoredCredential('archive-passwords')
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
  } catch {
    return []
  }
}

export async function rememberArchivePassword(password: string): Promise<void> {
  const pw = password
  if (!isTauri() || !pw) return
  const current = await getArchivePasswords()
  const next = [pw, ...current.filter(item => item !== pw)].slice(0, 32)
  await setStoredCredential('archive-passwords', JSON.stringify(next))
}
