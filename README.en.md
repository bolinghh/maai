<div align="center">

<img src="apps/nsh/assets/logo.png" width="92" height="92" alt="Maai Logo" />

# Maai · 间合

**A native cross-platform manga reader built in pure Rust + NSH — chasing MangaMeeya-class speed with calm Washi paper & ink aesthetics.**

[简体中文](README.md) · **English** · [日本語](README.ja.md)

[![Website](https://img.shields.io/badge/Website-bolinghh.github.io%2Fmaai-c84b31?style=flat-square)](https://bolinghh.github.io/maai/)
[![Rust](https://img.shields.io/badge/Rust-1.97%2B-1c1917?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![UI](https://img.shields.io/badge/UI-NSH%20Native-c04832?style=flat-square)](https://nsh.dev)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Android-2f5d62?style=flat-square)](apps/nsh)
[![i18n](https://img.shields.io/badge/i18n-%E4%B8%AD%E6%96%87%20%C2%B7%20EN%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-4a5568?style=flat-square)](apps/nsh/src/i18n.ts)
[![License](https://img.shields.io/badge/License-GPL--3.0--or--later-3b3632?style=flat-square)](Cargo.toml)

</div>

> [!NOTE]
> Maai focuses purely on fast local, LAN, and NAS manga reading. Translation, local OCR, and typesetting workflows have been split out into `Maai Studio`.

---

## Highlights

### Fast Decoding & Large-Image Memory Control
- **Pure Rust `maai-core` engine**: Lock-free concurrent archive reading for `ZIP / CBZ`, `RAR / CBR`, `7z / CB7`, `EPUB`, `MOBI / AZW3`, `PDF (PDFium)`, and local image folders.
- **Built for high-res scans, animations & huge PDFs**: RGB-direct `zune-jpeg` decoding paired with SIMD `fast_image_resize` viewport downscaling, a bounded heavy-decode concurrency gate, single-decode 2400px vertical slicing for long strips, lossless passthrough for animated `GIF / WebP / APNG`, and a 32 MiB bounded sparse LRU block cache for local & remote streaming PDFs.
- **3-tier caching & bounded memory reclamation**: Shared `BookSession` LRU pool, hot encoded-byte RAM cache (L2c), disk cache (L3), and cancellable prewarm queue; sessions and raw image buffers are trimmed automatically when switching or closing books.
- **Parallel image enhancement**: `rayon`-parallelized luminance-channel USM line sharpening (with halftone screentone protection) and automatic scan margin trimming.

### Distraction-Free Reading Experience
- **Flicker-free spreads & smart split**: Atomic spread swapping, flush zero-gap gutter alignment, wide-spread detection, cover-page offset, and smart landscape spread splitting into directional halves for single-page & webtoon reading.
- **Virtualized Webtoon & seamless chapters**: Windowed strip rendering for hundred-page volumes with adjustable Webtoon width (40%–100%), auto-scroll, pixel-accurate scroll restoration, and seamless cross-chapter auto-advance across sibling volumes.
- **Darkroom HUD & per-book settings**: Auto-hides after 2.5s of stillness, with soft night dimming (0%–75% preserving full-color pages), brightness/contrast/warmth tuning, night invert, per-book reading setting overrides, cursor-centered wheel zoom, rotation-aware magnifier, and `?` shortcut overlay.

### Editorial Craft & Trilingual UI
- **Frameless native desktop chrome**: Integrated custom `TitleBar` with native hit-tested window controls that maintain clear contrast across light Washi and darkroom HUD states.
- **Four curated palettes**: *Washi Vermilion*, *Still Ultramarine*, *Pine Celadon*, and *Darkroom Silver* — each with *Follow System / Light / Dark* appearance switching.
- **Live trilingual interface**: Built-in **Simplified Chinese, English, and Japanese** UI, switchable anytime under **Settings → Display language** and persisted to SQLite.

### Library Organization & LAN / NAS Streaming
- **Smart library management**: Automatic series grouping with stacked-page card visuals, watched folders with auto-import, batch metadata editing, undoable canonical file renaming, Bangumi / AniList metadata & cover lookup, and a global `Ctrl+K` command palette.
- **Built-in LAN, remote streaming & WebDAV sync**: One-click LAN sharing (`axum` + `mDNS`), direct streaming from WebDAV, SMB, and self-hosted `maai-server`, plus lightweight WebDAV two-way sync for reading progress, bookmarks, and settings.

---

## Supported Formats

| Category | Formats |
| --- | --- |
| **Comic Archives** | `.cbz` · `.zip` · `.cbr` · `.rar` · `.cb7` · `.7z` |
| **E-Books & Documents** | `.epub` · `.mobi` · `.azw3` · `.pdf` (via PDFium) |
| **Images & Folders** | Local image directories (`JPEG` · `PNG` · `WebP` · `GIF` · `BMP` · `TIFF`) |
| **Remote Sources** | `Maai Server (LAN / mDNS)` · `WebDAV` · `SMB` |

---

## Repository Architecture

| Module | Path | Stack & Responsibilities |
| --- | --- | --- |
| **Shared Core Engine** | [`crates/maai-core`](crates/maai-core) | Pure Rust: concurrent archive readers, `zune-jpeg` + `fast_image_resize` Lanczos3, `rayon` parallel USM sharpen, `moka` multi-tier cache, SQLite WAL, ComicInfo / Bangumi / AniList, WebDAV / SMB / LAN clients |
| **LAN / NAS Server** | [`crates/maai-server`](crates/maai-server) | `axum` HTTP server + `mdns-sd` discovery + token auth + zero-copy `Bytes` image responses + WebDAV/SMB streaming proxy + cross-device progress sync |
| **Native Client (Primary)** | [`apps/nsh`](apps/nsh) | **Unified NSH native shell + Rust `maai-native` extension**: supports Windows, macOS (AppKit traffic lights, menu bar, trackpad pinch), and Android (responsive mobile nav, touch gestures, SAF import); see [`docs/ANDROID_TODO.md`](docs/ANDROID_TODO.md) |
| **NAS Docker Deploy** | [`deploy/docker`](deploy/docker) | Lightweight standalone `maai-server` image and `docker-compose.yml` |
| **Legacy Android Prototype** | `apps/android` · `crates/maai-ffi` | Earlier Kotlin/Compose + UniFFI prototype, slated for archival once `apps/nsh` Android builds land |

---

## Quick Start

### 1. Run or Package the Native Client (Windows / macOS / Android, `apps/nsh`)

> Requires **Rust `1.97+`** and the **[nsh](https://nsh.dev)** CLI.

```powershell
# Windows (PowerShell)
cd apps/nsh
$env:RUSTUP_TOOLCHAIN = "1.97.0"
nsh check
nsh run
nsh package --target windows
```

```bash
# macOS (AppKit · arm64 / x86_64 / universal)
./scripts/package-macos.sh --arch arm64 --sign "-" --dmg

# Android (APK / AAB; requires Android SDK 36 + NDK + aarch64-linux-android target)
./scripts/package-android.sh --abi arm64-v8a --format apk
```

> [!TIP]
> **Cross-platform PDF support**: `maai-core` dynamically loads PDFium (`pdfium.dll` on Windows, `libpdfium.dylib` on macOS, `libpdfium.so` on Android). On Windows place `pdfium.dll` next to the executable or in `%LOCALAPPDATA%\MaaiReader\bin\`; on macOS `scripts/package-macos.sh` embeds `runtime/macos-*/libpdfium.dylib` into `.app/Contents/Frameworks/`.

### 2. Run the Standalone LAN / NAS Server

```powershell
$env:MAAI_BOOKS_DIR = "D:\Manga"
$env:MAAI_TOKEN = "my-secret"
cargo run --release --bin maai-server
```

Or deploy via [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) on Synology, fnOS, Unraid, or any Docker host.

---

<details>
<summary><strong>Keyboard Shortcuts (click to expand)</strong></summary>

| Context | Shortcut | Action |
| --- | --- | --- |
| **Global / Library** | `Ctrl + K` | Open command palette |
| **Global / Library** | `Ctrl + F` | Focus library search |
| **Reader** | `←` / `→` or `A` / `D` / `Space` | Turn page (respects RTL / LTR direction) |
| **Reader** | `1` / `2` / `3` | Single / Double / Webtoon layout |
| **Reader** | `R` / `O` | Toggle reading direction / Cover offset |
| **Reader** | `F` / `F11` | Toggle fullscreen |
| **Reader** | `Ctrl + Wheel` / `0` | Cursor-centered zoom / Reset zoom |
| **Reader** | `Z` / `B` / `G` | Magnifier / Toggle bookmark / Go to page |
| **Reader** | `S` / `T` / `?` | Reader settings / Thumbnails / Shortcuts |

</details>

---

## Roadmap

- Unified Android packaging and touch-ergonomics checklist: [`docs/ANDROID_TODO.md`](docs/ANDROID_TODO.md)

---

## Open-Source Acknowledgments

Maai stands on the shoulders of these remarkable open-source projects and community services:

| Area | Projects | Role in Maai |
| --- | --- | --- |
| **Native UI & Platform** | [nsh](https://nsh.dev) · [kubai-icons-nsh](https://crates.io/crates/kubai-icons-nsh) · [rfd](https://github.com/PolyMeilex/rfd) | Native desktop rendering shell, vector icon set, and native OS file dialogs |
| **Imaging, Resizing & PDF** | [zune-jpeg](https://github.com/etemesi254/zune-image) · [fast_image_resize](https://github.com/Cykooz/fast_image_resize) · [image-rs](https://github.com/image-rs/image) · [imagesize](https://github.com/Roughsketch/imagesize) · [PDFium](https://pdfium.googlesource.com/pdfium/) | High-speed JPEG decode, SIMD Lanczos3 scaling, multi-format imaging, header dimension probing, and PDF rendering |
| **Archives & E-Books** | [zip-rs](https://github.com/zip-rs/zip2) · [unrar.rs](https://github.com/muja/unrar.rs) · [sevenz-rust](https://github.com/dyz1990/sevenz-rust) · [flate2](https://github.com/rust-lang/flate2-rs) · [quick-xml](https://github.com/tafia/quick-xml) | CBZ/ZIP, CBR/RAR, CB7/7z, EPUB/MOBI containers, and `ComicInfo.xml` parsing |
| **Concurrency, Cache & Storage** | [Tokio](https://tokio.rs) · [Rayon](https://github.com/rayon-rs/rayon) · [Moka](https://github.com/moka-rs/moka) · [rusqlite](https://github.com/rusqlite/rusqlite) · [parking_lot](https://github.com/Amanieu/parking_lot) · [notify](https://github.com/notify-rs/notify) | Async runtime, parallel sharpening pipeline, concurrent LRU caches, SQLite persistence, and folder watching |
| **Networking & Remote** | [Axum](https://github.com/tokio-rs/axum) · [reqwest](https://github.com/seanmonstar/reqwest) · [mdns-sd](https://github.com/keepsimple1/mdns-sd) · [smb](https://crates.io/crates/smb) | Built-in LAN HTTP sharing, mDNS auto-discovery, WebDAV, and SMB streaming |
| **Metadata & Inspiration** | [Bangumi](https://bgm.tv) · [AniList](https://anilist.co) | Open manga metadata APIs; plus heartfelt inspiration from **MangaMeeya** |

---

## License

Released under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)**.
