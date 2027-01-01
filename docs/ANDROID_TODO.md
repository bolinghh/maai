# Android 移动端统一打包规划（基于 `apps/nsh`）

> **架构决策**：移动端统一由 `apps/nsh` 单代码库通过 `nsh package --target android` 出包，共享全部 Rust 核心引擎（`maai-core` + `maai-server`）与 TSX 界面设计系统（四套东方色板、暗室阅读 HUD、等宽数字排印与 Kubai 线框图标），不再长期维护独立的 Kotlin / Jetpack Compose UI（`apps/android` 与 `crates/maai-ffi` 待迁移验证完成后下线归档）。

---

## 一、Rust 扩展层（`apps/nsh/ext/maai-native`）Android 适配

- [ ] **桌面专属依赖条件编译**：将 `rfd`（桌面文件框）、`notify`（桌面目录监听）与 `explorer.exe` / `open` / `xdg-open` 定位逻辑用 `#[cfg(not(any(target_os = "android", target_os = "ios")))]` 隔离。
- [ ] **Android 沙盒存储路径**：在 `app_dirs()` 中为 `target_os = "android"` 对接应用私有目录（`filesDir` / `cacheDir`），替换桌面端 `LOCALAPPDATA` / `HOME`。
- [ ] **移动端缓存预算**：Android 构建启用 `CoreConfig::mobile_default(...)`（48 MB 原始字节缓存、64 MB 帧/热编码缓存、1 GB 磁盘缓存上限、3 路解码并发）。
- [ ] **SAF 文件与目录导入**：对接 Android Storage Access Framework（文件/目录授权 URI 与 `RawFd`），将选中的漫画压缩包或文件夹映射为 `BookSource::RawFd` 或本地同步索引。
- [ ] **Android PDF 渲染后端**：接入 Android 原生 `PdfRenderer` 桥接或交叉编译 `libpdfium.so`，补齐移动端 PDF 漫画支持。
- [ ] **局域网 mDNS 自动发现**：在 `maai-native` 暴露局域网 `_maai._tcp.local.` 服务扫描接口（或在 Android 侧桥接 `NsdManager`），自动发现同一 Wi-Fi 下的电脑与 NAS `maai-server`。

---

## 二、UI / UX 移动端响应式适配（`apps/nsh/src/`）

- [ ] **自适应断点导航壳层**：当视口宽度 `< 768` 时，隐藏桌面 248px 左侧栏与 `<TitleBar>`，切换为移动端底部导航栏（书架 / 书签 / 局域网 / 设置）+ 顶部紧凑搜索条与筛选抽屉。
- [ ] **系统安全区与沉浸状态栏**：适配刘海屏、状态栏与手势指示条内边距；进入阅读器隐藏系统状态栏与导航栏，呼出 HUD 时叠加半透暗室安全区。
- [ ] **触控阅读交互**：
  - [ ] 补齐双指捏合缩放（Pinch-to-Zoom）与边界惯性回弹；
  - [ ] 补齐左右滑动手势翻页（遵循 RTL / LTR 阅读方向与速度阈值）；
  - [ ] 触控端隐藏桌面专属元素（`Ctrl+K` 键帽提示、鼠标悬浮放大镜、Hover Tooltip），并将顶/底栏触控热区扩大至 `44 × 44`。
- [ ] **扫码快速配对**：支持扫描桌面端 / NAS 的 `maai://connect?...` 配对二维码，一键写入 `MaaiServer` 书源并开启跨端阅读进度双向同步。

---

## 三、构建、真机验证与旧模块清理

- [ ] 安装 Android NDK 与 Rust 目标工具链（`aarch64-linux-android`、`armv7-linux-androideabi`）。
- [ ] 跑通 `RUSTUP_TOOLCHAIN=1.97.0 nsh package --target android --abi arm64-v8a` 生成可安装 APK。
- [ ] 真机回归验证：本地 CBZ/RAR/7z/EPUB/MOBI 秒开、条漫虚拟化长滑内存占用、局域网 `maai-server` 流式缩图与进度同步。
- [ ] 验证通过后，归档或移除旧原型目录 `apps/android`、`crates/maai-ffi` 与 `scripts/build-android-ffi.ps1`。
