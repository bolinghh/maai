<div align="center">

<img src="apps/nsh/assets/logo.png" width="92" height="92" alt="Maai Logo" />

# Maai · 间合

**追求 MangaMeeya 级极速响应与东方纸墨克制质感的原生跨平台漫画阅读器**

**简体中文** · [English](README.en.md) · [日本語](README.ja.md)

[![Website](https://img.shields.io/badge/Website-bolinghh.github.io%2Fmaai-c84b31?style=flat-square)](https://bolinghh.github.io/maai/)
[![Rust](https://img.shields.io/badge/Rust-1.97%2B-1c1917?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![UI](https://img.shields.io/badge/UI-NSH%20Native-c04832?style=flat-square)](https://nsh.dev)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Android-2f5d62?style=flat-square)](apps/nsh)
[![i18n](https://img.shields.io/badge/i18n-%E4%B8%AD%E6%96%87%20%C2%B7%20EN%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-4a5568?style=flat-square)](apps/nsh/src/i18n.ts)
[![License](https://img.shields.io/badge/License-GPL--3.0--or--later-3b3632?style=flat-square)](Cargo.toml)

</div>

> [!NOTE]
> 本项目专注本地、局域网与 NAS 漫画阅读体验。原翻译、本地 OCR 与嵌字工作流已独立拆分为 `Maai Studio`。

---

## 核心特性

### 极速解码与大图内存治理
- **纯 Rust `maai-core` 引擎**：无锁并发读取归档，完整支持 `ZIP / CBZ`、`RAR / CBR`、`7z / CB7`、`EPUB`、`MOBI / AZW3`、`PDF (PDFium)` 与本地图片目录。
- **高分辨率大图、动图与超大 PDF 专项优化**：支持 `zune-jpeg` RGB 直通解码 + `fast_image_resize` SIMD 视口自适应下采样、有界重解码并发门控、超长竖图单次解码 2400px 自动切片、`GIF / 动态 WebP / APNG` 原画透传播放，以及 32 MiB 有界 LRU 稀疏分块缓冲的本地/远程流式 PDF 读取。
- **三级缓存与有界内存回收**：共享 `BookSession` LRU 池、内存热字节缓存（L2c）、磁盘缓存（L3）与可取消预热队列；切书与关闭阅读器时自动裁剪会话并释放原始图像内存。
- **并行画质增强**：基于 `rayon` 并行计算的亮度通道 USM 线条锐化（带网点噪点保护）与扫描页白边 / 黑边自动裁切。

### 沉浸式阅读体验
- **零闪烁双页与跨页拆分**：原子化双页切换、无缝贴合中缝布局、智能跨页识别、封面单页偏移，以及单页/条漫下的横向跨页智能拆半阅读。
- **流畅条漫与无缝连读**：窗口化虚拟渲染百页长卷，支持条漫画面宽度自由缩放（40%–100%）、自动滚屏、精确滚动恢复，以及同系列跨卷/跨话无缝自动衔接。
- **暗室专属阅读 HUD 与单本独立设置**：2.5 秒静止自动隐退，支持夜间柔和调光（0%–75% 不伤彩页）、亮度/对比度/暖色护眼、夜间反色、单本独立阅读设置覆盖、鼠标中心滚轮缩放、高清放大镜及 `?` 快捷键指南。

### 东方美学与三语界面
- **一体化自绘桌面壳层**：无边框自定义 `TitleBar` 与原生命中测试窗口控制按钮，明暗主题与暗室模式对比清晰。
- **四套东方主题色板**：和纸朱印 · 静谧群青 · 松烟青瓷 · 暗室纯银，均支持「跟随系统 / 浅色 / 深色」外观切换。
- **三语实时切换**：内置**简体中文、English、日本語**完整界面翻译，可在「设置 → 界面语言」中随时切换并持久化保存。

### 书库整理与局域网 / NAS 闭环
- **智能书库管理**：按系列自动聚合与叠页卡片视觉、监听目录自动扫描入库、批量编辑元数据、支持一键撤销的规范文件重命名、Bangumi / AniList 元数据与封面检索，以及全局 `Ctrl+K` 命令面板。
- **多端远程阅读与轻量同步**：内置一键局域网共享（`axum` + `mDNS`），支持 WebDAV / SMB / 独立 `maai-server` 流式直连，以及基于 WebDAV 的进度、书签与阅读设置智能双向同步。

---

## 支持格式

| 类别 | 支持格式 |
| --- | --- |
| **漫画归档** | `.cbz` · `.zip` · `.cbr` · `.rar` · `.cb7` · `.7z` |
| **电子书与文档** | `.epub` · `.mobi` · `.azw3` · `.pdf`（需 PDFium） |
| **图片与目录** | 本地图片文件夹（`JPEG` · `PNG` · `WebP` · `GIF` · `BMP` · `TIFF`） |
| **远程源** | `Maai Server (LAN / mDNS)` · `WebDAV` · `SMB` |

---

## 仓库架构

| 模块 | 路径 | 技术栈与职责 |
| --- | --- | --- |
| **共享核心引擎** | [`crates/maai-core`](crates/maai-core) | 纯 Rust：并发归档读取、`zune-jpeg` + `fast_image_resize` Lanczos3、`rayon` 并行 USM 锐化、`moka` 多级缓存、SQLite WAL、ComicInfo / Bangumi / AniList、WebDAV / SMB / LAN 客户端 |
| **局域网 / NAS 服务** | [`crates/maai-server`](crates/maai-server) | `axum` HTTP 服务 + `mdns-sd` 局域网广播 + Token 鉴权 + 零拷贝 `Bytes` 图像响应 + WebDAV/SMB 流式代理 + 跨设备阅读进度同步 |
| **跨端原生客户端** | [`apps/nsh`](apps/nsh) | **NSH 统一原生壳层 + Rust `maai-native` 扩展**：统一支持 Windows、macOS（AppKit 原生红绿灯/菜单栏/触控板捏合）与 Android（响应式底部导航/多指触控手势/SAF 导入），见 [`docs/ANDROID_TODO.md`](docs/ANDROID_TODO.md) |
| **NAS Docker 部署** | [`deploy/docker`](deploy/docker) | 轻量 `maai-server` 独立镜像与 `docker-compose.yml` |
| **旧 Android 原型** | `apps/android` · `crates/maai-ffi` | 早期 Kotlin/Compose + UniFFI 原型，将在 `apps/nsh` Android 打包落地后归档清理 |

---

## 快速开始

### 1. 运行或打包原生客户端（Windows / macOS / Android，`apps/nsh`）

> 需要 **Rust `1.97+`** 工具链与 **[nsh](https://nsh.dev)** CLI。

```powershell
# Windows (PowerShell)
cd apps/nsh
$env:RUSTUP_TOOLCHAIN = "1.97.0"
nsh check
nsh run
nsh package --target windows
```

```bash
# macOS (AppKit · Apple Silicon / Intel / Universal)
./scripts/package-macos.sh --arch arm64 --sign "-" --dmg

# Android (APK / AAB，需配置 Android SDK 36 + NDK + aarch64-linux-android target)
./scripts/package-android.sh --abi arm64-v8a --format apk
```

> [!TIP]
> **全平台 PDF 漫画支持**：`maai-core` 动态加载 PDFium（Windows `pdfium.dll`、macOS `libpdfium.dylib`、Android `libpdfium.so`）。Windows 可放在可执行程序同级或 `%LOCALAPPDATA%\MaaiReader\bin\pdfium.dll`；macOS 打包脚本会自动将 `runtime/macos-*/libpdfium.dylib` 嵌入 `.app/Contents/Frameworks/`。

### 2. 运行独立 NAS / 局域网服务端

```powershell
$env:MAAI_BOOKS_DIR = "D:\Manga"
$env:MAAI_TOKEN = "my-secret"
cargo run --release --bin maai-server
```

或使用 [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) 在群晖 / 飞牛 / Unraid 等 NAS 上一键部署。

---

<details>
<summary><strong>常用快捷键一览（点击展开）</strong></summary>

| 场景 | 快捷键 | 功能 |
| --- | --- | --- |
| **全局 / 书库** | `Ctrl + K` | 打开全局命令面板 |
| **全局 / 书库** | `Ctrl + F` | 聚焦书库搜索框 |
| **阅读器** | `←` / `→` 或 `A` / `D` / `Space` | 翻页（自动适配右开 / 左开） |
| **阅读器** | `1` / `2` / `3` | 单页 / 双页 / 条漫模式切换 |
| **阅读器** | `R` / `O` | 切换右开·左开 / 封面单页偏移 |
| **阅读器** | `F` / `F11` | 切换全屏阅读 |
| **阅读器** | `Ctrl + 滚轮` / `0` | 以鼠标为中心缩放 / 重置缩放 |
| **阅读器** | `Z` / `B` / `G` | 放大镜 / 添加书签 / 跳转页码 |
| **阅读器** | `S` / `T` / `?` | 阅读设置 / 缩略图抽屉 / 快捷键指南 |

</details>

---

## 路线图

- Android 统一打包与触控交互适配清单：[`docs/ANDROID_TODO.md`](docs/ANDROID_TODO.md)

---

## 开源项目致谢

Maai · 间合的诞生离不开以下优秀开源项目与社区基础设施的支持，谨致诚挚谢意：

| 领域 | 项目 | 致谢说明 |
| --- | --- | --- |
| **原生界面与系统集成** | [nsh](https://nsh.dev) · [kubai-icons-nsh](https://crates.io/crates/kubai-icons-nsh) · [rfd](https://github.com/PolyMeilex/rfd) | 原生桌面渲染壳层、矢量图标体系与跨平台系统文件对话框 |
| **图像解码、缩放与 PDF** | [zune-jpeg](https://github.com/etemesi254/zune-image) · [fast_image_resize](https://github.com/Cykooz/fast_image_resize) · [image-rs](https://github.com/image-rs/image) · [imagesize](https://github.com/Roughsketch/imagesize) · [PDFium](https://pdfium.googlesource.com/pdfium/) | 高速 JPEG 解码、SIMD Lanczos3 缩放、全格式图像解码、快速尺寸探测与 PDF 渲染 |
| **归档与电子书解析** | [zip-rs](https://github.com/zip-rs/zip2) · [unrar.rs](https://github.com/muja/unrar.rs) · [sevenz-rust](https://github.com/dyz1990/sevenz-rust) · [flate2](https://github.com/rust-lang/flate2-rs) · [quick-xml](https://github.com/tafia/quick-xml) | CBZ/ZIP、CBR/RAR、CB7/7z、EPUB/MOBI 与 `ComicInfo.xml` 解析支持 |
| **并发、缓存与存储** | [Tokio](https://tokio.rs) · [Rayon](https://github.com/rayon-rs/rayon) · [Moka](https://github.com/moka-rs/moka) · [rusqlite](https://github.com/rusqlite/rusqlite) · [parking_lot](https://github.com/Amanieu/parking_lot) · [notify](https://github.com/notify-rs/notify) | 异步运行时、并行画质管线、高并发 LRU 缓存、SQLite 持久化与目录变动监听 |
| **网络与远程协议** | [Axum](https://github.com/tokio-rs/axum) · [reqwest](https://github.com/seanmonstar/reqwest) · [mdns-sd](https://github.com/keepsimple1/mdns-sd) · [smb](https://crates.io/crates/smb) | 局域网 HTTP 共享服务、mDNS 自动发现、WebDAV 与 SMB 远程流式读取 |
| **元数据与灵感** | [Bangumi](https://bgm.tv) · [AniList](https://anilist.co) | 开放漫画元数据检索服务；并向经典极速看图软件 **MangaMeeya** 致敬 |

---

## 开源协议

本项目基于 **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** 协议开源。
