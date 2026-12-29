import Dexie, { type Table } from 'dexie'
import { ref } from 'vue'

export interface CustomFontEntry {
  key: string
  label: string
  family: string
  data: ArrayBuffer
  addedAt: number
}

class CustomFontDB extends Dexie {
  fonts!: Table<CustomFontEntry, string>
  constructor() {
    super('mangareader-custom-fonts')
    this.version(1).stores({ fonts: 'key, addedAt' })
  }
}

const fontDb = new CustomFontDB()
const registered = new Set<string>()
export const customFonts = ref<{ key: string; label: string; family: string }[]>([])
let loadedPromise: Promise<void> | null = null

async function registerFace(entry: CustomFontEntry) {
  if (registered.has(entry.key) || typeof FontFace === 'undefined' || typeof document === 'undefined') return
  try {
    const face = new FontFace(entry.family, entry.data.slice(0))
    await face.load()
    document.fonts.add(face)
    registered.add(entry.key)
  } catch (err) {
    console.warn('[customFonts] 注册字体失败:', entry.label, err)
  }
}

export function loadCustomFonts() {
  if (loadedPromise) return loadedPromise
  loadedPromise = (async () => {
    try {
      const all = await fontDb.fonts.orderBy('addedAt').toArray()
      customFonts.value = all.map(({ key, label, family }) => ({ key, label, family }))
      await Promise.all(all.map(registerFace))
    } catch {
      /* IndexedDB unavailable in tests */
    }
  })()
  return loadedPromise
}

export async function importCustomFont(file: File): Promise<{ key: string; label: string; family: string }> {
  if (file.size > 40 * 1024 * 1024) throw new Error('字体文件超过 40 MB 上限。')
  const rawName = file.name.replace(/\.(ttf|otf|woff2?|ttc)$/i, '').trim() || '自定义字体'
  const key = `custom:${Date.now().toString(36)}`
  const family = `MaaiCustom_${key.slice(7)}`
  const data = await file.arrayBuffer()
  const entry: CustomFontEntry = { key, label: rawName, family, data, addedAt: Date.now() }
  await registerFace(entry)
  await fontDb.fonts.put(entry)
  customFonts.value = [...customFonts.value, { key, label: rawName, family }]
  return { key, label: rawName, family }
}

export async function removeCustomFont(key: string) {
  await fontDb.fonts.delete(key)
  customFonts.value = customFonts.value.filter((f) => f.key !== key)
}

export function getCustomFontCss(key: string | undefined): string | undefined {
  if (!key?.startsWith('custom:')) return undefined
  const found = customFonts.value.find((f) => f.key === key)
  return found ? `"${found.family}", "MangaReader Dialogue", sans-serif` : undefined
}
