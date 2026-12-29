import { computed, ref, watch } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { ThemeMode, ThemePalette } from '../types'

const STORAGE_KEY = 'lumina.theme'
const PALETTE_KEY = 'lumina.palette'

export interface PaletteOption {
  v: ThemePalette
  label: string
  subtitle: string
  swatchLight: string
  swatchDark: string
  canvasLight: string
  canvasDark: string
}

export const PALETTES: PaletteOption[] = [
  {
    v: 'washi',
    label: '和纸朱印',
    subtitle: '宣纸白与朱印红',
    swatchLight: '#c84b31',
    swatchDark: '#e4694f',
    canvasLight: '#faf9f6',
    canvasDark: '#111214',
  },
  {
    v: 'indigo',
    label: '静谧群青',
    subtitle: '雪花石与群青靛',
    swatchLight: '#3b5bdb',
    swatchDark: '#7c92ff',
    canvasLight: '#f7f8fa',
    canvasDark: '#0e1117',
  },
  {
    v: 'celadon',
    label: '松烟青瓷',
    subtitle: '象牙白与青瓷绿',
    swatchLight: '#2b6f63',
    swatchDark: '#5bb8a6',
    canvasLight: '#f8f9f7',
    canvasDark: '#101514',
  },
  {
    v: 'monochrome',
    label: '暗室纯银',
    subtitle: '无色偏画廊黑白',
    swatchLight: '#18181b',
    swatchDark: '#e4e4e7',
    canvasLight: '#fafafa',
    canvasDark: '#0c0c0e',
  },
]

const VALID_PALETTES = new Set<ThemePalette>(PALETTES.map((p) => p.v))

function readInitialPalette(): ThemePalette {
  const saved = localStorage.getItem(PALETTE_KEY) as ThemePalette | null
  return saved && VALID_PALETTES.has(saved) ? saved : 'washi'
}

const mode = ref<ThemeMode>((localStorage.getItem(STORAGE_KEY) as ThemeMode) || 'light')
const palette = ref<ThemePalette>(readInitialPalette())
const isDark = ref(false)

function syncThemeColor(dark: boolean, pal: ThemePalette) {
  const entry = PALETTES.find((p) => p.v === pal) ?? PALETTES[0]!
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) meta.content = dark ? entry.canvasDark : entry.canvasLight
}

function syncNativeWindowTheme(m: ThemeMode) {
  if (!isTauri()) return
  try {
    const target = m === 'system' ? null : m
    void getCurrentWindow().setTheme(target).catch(() => {})
  } catch {
    // Ignore outside Tauri runtime or in tests
  }
}

function apply(m: ThemeMode, pal: ThemePalette) {
  const dark = m === 'dark' || (m === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  isDark.value = dark
  document.documentElement.classList.toggle('dark', dark)
  document.documentElement.setAttribute('data-palette', pal)
  syncThemeColor(dark, pal)
  syncNativeWindowTheme(m)
}

apply(mode.value, palette.value)

// React to OS theme changes when in system mode
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (mode.value === 'system') apply('system', palette.value)
})

watch(mode, (m) => {
  localStorage.setItem(STORAGE_KEY, m)
  apply(m, palette.value)
})

watch(palette, (p) => {
  localStorage.setItem(PALETTE_KEY, p)
  apply(mode.value, p)
})

const MODES: { v: ThemeMode; icon: string; label: string }[] = [
  { v: 'light', icon: 'sun', label: '亮色' },
  { v: 'dark', icon: 'moon', label: '暗色' },
  { v: 'system', icon: 'monitor', label: '跟随系统' },
]

export function useTheme() {
  const set = (m: ThemeMode) => {
    mode.value = m
  }
  const setPalette = (p: ThemePalette) => {
    if (VALID_PALETTES.has(p)) palette.value = p
  }
  const cycle = () => {
    const i = MODES.findIndex((x) => x.v === mode.value)
    set(MODES[(i + 1) % MODES.length]!.v)
  }
  const icon = () => MODES.find((x) => x.v === mode.value)?.icon ?? 'sun'
  const label = () => MODES.find((x) => x.v === mode.value)?.label ?? '亮色'
  const paletteInfo = computed(() => PALETTES.find((p) => p.v === palette.value) ?? PALETTES[0]!)
  return {
    mode,
    palette,
    isDark,
    set,
    setPalette,
    cycle,
    icon,
    label,
    paletteInfo,
    modes: MODES,
    palettes: PALETTES,
  }
}
