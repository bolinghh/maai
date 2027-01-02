# Android 移动端统一打包规划（基于 `apps/nsh`）

> **架构决策**：移动端统一由 `apps/nsh` 单代码库通过 `nsh package --target android` 出包，共享全部 Rust 核心引擎（`maai-core` + `maai-server`）与 TSX 界面设计系统（四套东方色板、暗室阅读 HUD、等宽数字排印与 Kubai 线框图标），不再长期维护独立的 Kotlin / Jetpack Compose UI（`apps/android` 与 `crates/maai-ffi` 待真机回归验证完成后下线归档）。

---

## 一、Rust 扩展层（`apps/nsh/ext/maai-native`）Android 适配

- [x] **桌面专属依赖条件编译**：已彻底移除 `rfd`（改由 NSH 原生主线程 `FileDialog` / `Picker`），将 `notify` 目录监听与系统文件管理器定位按 `#[cfg(not(any(target_os = "android", target_os = "ios")))]` 隔离。
- [x] **Android 沙盒存储路径**：在 `app_dirs()` 中对接 `nsh_core::data_dir()`（`filesDir/nsh/com.maai.reader`）与 `nsh_core::cache_dir()`（`cacheDir/nsh/com.maai.reader`），并同时适配 macOS `~/Library/Application Support/MaaiReader` 与 Windows `%LOCALAPPDATA%\MaaiReader`。
- [x] **移动端缓存预算**：Android 构建自动启用 `CoreConfig::mobile_default(...)`（48 MiB 原始字节缓存、64 MiB 帧/热编码缓存、1 GiB 磁盘缓存上限、3 路解码并发）与 64 MiB NSH 位图预算。
- [x] **SAF 文件导入与私有副本管理**：通过 NSH `Picker.pickFiles` 与 `Application.on("openFiles")` 导入本地漫画，经 `MaaiApi.importBytes` 写入 `${dataDir}/imports/` 索引，并在删除书目时自动清理私有副本；超大书库推荐通过局域网 / WebDAV / 纯 Rust SMB2/3 直连。
- [x] **跨平台 PDFium 渲染后端**：`crates/maai-core/src/pdf.rs` 已扩展为全平台动态加载（Windows `pdfium.dll` / macOS `libpdfium.dylib` / Android `libpdfium.so`），复用 32 MiB 有界稀疏 LRU 流式缓存。
- [x] **局域网 mDNS 自动发现与 `maai://` 配对**：新增 `discover_lan_servers`（浏览 `_maai._tcp.local.`）及 `maai://connect?...` 配对链接生成、复制与 `UrlScheme` / 剪贴板一键接入。

---

## 二、UI / UX 移动端响应式适配（`apps/nsh/src/`）

- [x] **自适应断点导航壳层**：当移动设备或视口宽度 `< 768` 时，自动隐藏桌面 248px 左侧栏与 `<TitleBar>`，切换为移动端底部导航栏（书架 / 书签 / 远程 / 设置）+ 顶部安全区紧凑搜索条与书架筛选抽屉。
- [x] **系统安全区与返回键**：全面接入 `safeArea()` 处理状态栏、刘海屏与底部手势指示条，接入 `BackHandler` 逐层关闭弹窗/抽屉/阅读器。
- [x] **触控阅读交互**：
  - [x] 补齐双指捏合缩放（Pinch-to-Zoom）与边界回弹及放大后单指平移；
  - [x] 补齐左右滑动手势翻页（遵循 RTL / LTR 阅读方向与速度阈值）及双击居中 200% 缩放；
  - [x] 触控端隐藏桌面专属元素（`Ctrl+K` 键帽提示、鼠标悬浮放大镜、Hover Tooltip），扩大顶/底栏触控热区至 42–44pt 并接入轻触觉反馈。
- [x] **快速配对链接**：支持 `maai://connect?...` Deep Link 与一键粘贴配对写入 `MaaiServer` 书源（后续可按需接入摄像头扫码 `nsh-extra`）。

---

## 三、构建、真机验证与旧模块清理

- [x] 提供跨平台打包脚本（`scripts/package-android.ps1` / `scripts/package-android.sh` / `scripts/package-macos.sh`）与 GitHub Actions 三端构建工作流（`.github/workflows/build-release.yml`）。
- [ ] 在具备 Android SDK/NDK 的环境或 GitHub Actions 中构建 `arm64-v8a` APK 并在真机完成回归验证（本地 CBZ/RAR/7z/EPUB/MOBI 秒开、条漫虚拟化长滑内存、局域网 `maai-server` 发现与进度同步）。
- [ ] 真机验收通过后，归档或移除旧原型目录 `apps/android`、`crates/maai-ffi` 与 `scripts/build-android-ffi.ps1`。
