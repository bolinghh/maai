import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const runtimeDir = path.join(root, 'dist-desktop', 'ocr-runtime')
const outZip = path.join(root, 'dist-desktop', 'mangareader-ocr-runtime-win-x64.zip')

// Ensure OCR runtime is present and intact before packing.
const verify = spawnSync(process.execPath, [path.join(root, 'scripts', 'verify-ocr-runtime.mjs')], {
  cwd: root,
  stdio: 'inherit',
})
if (verify.status !== 0) process.exit(verify.status ?? 1)

const python = existsSync(path.join(root, 'ocr', '.venv', 'Scripts', 'python.exe'))
  ? path.join(root, 'ocr', '.venv', 'Scripts', 'python.exe')
  : 'python'

const pyScript = `
import os, sys, zipfile
src, dst = sys.argv[1], sys.argv[2]
tmp = dst + '.tmp'
if os.path.exists(tmp):
    os.remove(tmp)
count = 0
with zipfile.ZipFile(tmp, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for base, _, files in os.walk(src):
        for name in sorted(files):
            full = os.path.join(base, name)
            rel = os.path.relpath(full, src).replace('\\\\', '/')
            zf.write(full, 'ocr-runtime/' + rel)
            count += 1
os.replace(tmp, dst)
print(f'Packed {count} files -> {dst}')
`

const res = spawnSync(python, ['-c', pyScript, runtimeDir, outZip], { cwd: root, stdio: 'inherit' })
if (res.error) {
  console.error(res.error.message)
  process.exit(1)
}
if (res.status !== 0) process.exit(res.status ?? 1)
const mb = (statSync(outZip).size / (1024 * 1024)).toFixed(1)
console.log(`OCR expansion pack ready: ${outZip} (${mb} MB)`)
