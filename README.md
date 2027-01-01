# Maai · 间合（v0.2 纯 Rust + NSH 原生全速漫画阅读器）

追求 **MangaMeeya 级速度与东方纸墨克制质感** 的跨平台本地 / 局域网 / NAS 漫画阅读器。  
*(原翻译、本地 OCR 与嵌字功能已独立拆分为 `Maai Studio`。)*

---

## 核心特性

- **极速解码与三级缓存**：纯 Rust `maai-core` 引擎，支持无锁并发 ZIP/CBZ、RAR/CBR、7z/CB7、EPUB、MOBI/AZW3、PDF（PDFium）与本地图片目录；共享 `BookSession` LRU 缓存 + 内存热编码字节缓存（L2c）+ 磁盘缓存（L3）+ 有界可取消预热队列。
- **并行画质增强**：基于 `rayon` 并行化的亮度通道 USM 线条锐化（带漫画网点噪点保护）与扫描页白边/黑边自动裁切。
- **全能阅读体验**：
  - 零闪烁双缓冲翻页、智能跨页识别、封面单页偏移与无缝中缝双页对开；
  - 窗口化虚拟渲染条漫模式（支持百页长卷低内存流畅滚动、自动滚屏与精确滚动位置恢复）；
  - 暗室专属阅读 HUD（2.5s 静止自动隐退、底部 28px 热区可拖拽缩略图预览进度条、以鼠标为中心的滚轮缩放、双击缩放、双页/旋转精确放大镜、夜间反色、`?` 快捷键指南）。
- **书库与局域网 / NAS 闭环**：
  - 一体化无边框自绘 `TitleBar`、四套东方色板（和纸朱印 / 静谧群青 / 松烟青瓷 / 暗室纯银）× 明暗主题；
  - 智能系列合集聚合与纸页叠边识别、监听目录自动入库、批量编辑与文件规范重命名（支持撤销）、Bangumi/AniList 元数据与封面检索、全局 `Ctrl+K` 键盘命令面板；
  - 内置一键局域网共享（`axum` + `mDNS`），并支持 WebDAV、SMB 与远端 `maai-server` 直连流式阅读。

---

## 仓库架构

| 模块 | 路径 | 技术栈与职责 |
| --- | --- | --- |
| **共享核心引擎** | `crates/maai-core` | 纯 Rust：无锁并发归档读取、`zune-jpeg` + `fast_image_resize` Lanczos3、`rayon` 并行 USM 锐化、`moka` 多级缓存与共享 `BookSession` 池、SQLite WAL、ComicInfo / Bangumi / AniList、WebDAV / SMB / LAN 客户端 |
| **局域网 / NAS 服务** | `crates/maai-server` | `axum` HTTP 服务 + `mdns-sd` 局域网广播 + Token 鉴权 + 零拷贝 `Bytes` 图像响应 + WebDAV/SMB 本地流式代理 + 跨设备阅读进度同步 |
| **跨端原生客户端（主力）** | `apps/nsh` | **NSH 原生桌面壳层 + Rust `maai-native` 扩展**：Windows 桌面端现已完整可用；Android 端后续由本模块统一打包（见 [docs/ANDROID_TODO.md](docs/ANDROID_TODO.md)） |
| **NAS Docker 部署** | `deploy/docker` | 轻量 `maai-server` 独立镜像与 `docker-compose.yml` |
| **旧 Android 原型（待迁移）** | `apps/android`、`crates/maai-ffi` | 早期 Kotlin/Compose + UniFFI 原型，将在 `apps/nsh` Android 打包落地后归档清理 |

---

## 快速开始

### 1. 运行或打包桌面阅读器（`apps/nsh`）

> 需要 Rust `1.97+` 工具链与 [nsh](https://nsh.dev) CLI。

```powershell
cd apps/nsh

# 静态类型与 Rust 扩展检查
$env:RUSTUP_TOOLCHAIN = "1.97.0"
nsh check

# 开发模式运行（热更新）
nsh run

# 打包 Windows 桌面端绿色版目录与 ZIP（输出至 apps/nsh/.nsh/out）
nsh package --target windows
```

> **PDF 漫画支持说明（Windows）**：`runtime/win-x64/pdfium.dll` 为 Windows 端 PDF 渲染依赖；打包分发时可将 `pdfium.dll` 放置于可执行程序同级目录或 `%LOCALAPPDATA%\MaaiReader\bin\pdfium.dll`。

### 2. 运行独立 NAS / 局域网服务端

```powershell
$env:MAAI_BOOKS_DIR = "D:\Manga"
$env:MAAI_TOKEN = "my-secret"
cargo run --release --bin maai-server
```

或使用 `deploy/docker/docker-compose.yml` 在群晖 / 飞牛 / Unraid 等 NAS 上一键部署。

---

## 路线图

- 移动端统一打包与触控适配清单见 [docs/ANDROID_TODO.md](docs/ANDROID_TODO.md)。
