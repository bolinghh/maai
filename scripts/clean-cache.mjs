import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const deep = process.argv.includes('--all')

function sizeOf(target) {
  if (!existsSync(target)) return 0
  const st = statSync(target)
  if (!st.isDirectory()) return st.size
  let total = 0
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    total += sizeOf(path.join(target, entry.name))
  }
  return total
}

function fmt(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

// Default cleanup keeps src-tauri/target/release/deps, final Maai binaries, and dist-desktop/ocr-runtime.
const targets = [
  'src-tauri/target/debug',
  'src-tauri/target/x86_64-pc-windows-msvc',
  'src-tauri/target/release-fast/deps',
  'src-tauri/target/release-fast/build',
  'src-tauri/target/release-fast/.fingerprint',
  'src-tauri/target/release-fast/incremental',
  'src-tauri/target/release/bundle/nsis/Manga Reader_0.1.0_x64-setup.exe',
  'src-tauri/target/release/bundle/nsis/MangaReader_0.1.0_x64-setup.exe',
  'src-tauri/target/release/bundle/nsis/Koma_0.1.0_x64-setup.exe',
  'dist-desktop/mangareader-ocr',
  'dist-desktop/ocr-build',
  'dist',
  '.qa',
  '.workbuddy',
  '.hypothesis',
  'ocr/__pycache__',
]

if (deep) {
  targets.push(
    'src-tauri/target/release/deps',
    'src-tauri/target/release/build',
    'src-tauri/target/release/.fingerprint',
    'src-tauri/target/release/incremental',
    'src-tauri/target/release/examples',
    'src-tauri/target/release/nsis',
    'src-tauri/target/release/ocr',
    'src-tauri/target/release/ocr-runtime',
    'src-tauri/target/release/libmangareader_lib.rlib',
    'src-tauri/target/release/libmangareader_lib.d',
    'src-tauri/target/release/mangareader_lib.d',
    'src-tauri/target/release/mangareader.pdb',
    'src-tauri/target/release/mangareader.d',
  )
}

let freed = 0
let removed = 0
for (const rel of targets) {
  const full = path.join(root, rel)
  if (!existsSync(full)) continue
  const bytes = sizeOf(full)
  rmSync(full, { recursive: true, force: true })
  freed += bytes
  removed += 1
  console.log(`removed ${rel} (${fmt(bytes)})`)
}

if (removed === 0) {
  console.log('No unnecessary build caches found.')
} else {
  console.log(`Done: removed ${removed} item(s), freed ${fmt(freed)}.${deep ? '' : ' (kept target/release/deps for fast rebuilds; pass --all for deep clean)'}`)
}
