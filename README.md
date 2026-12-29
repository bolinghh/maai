<div align="center">
  <img src="public_root/logo.png" alt="Maai Logo" width="96" height="96" style="border-radius: 22px;" />
  <h1>Maai · 间合</h1>
  <p><strong>桌面优先的本地漫画阅读器与 AI 译文嵌字工具</strong></p>
  <p>
    <em>「間合い」—— 在黑白分镜的留白之间，安静阅读每一页漫画。</em>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Tauri-2.x-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Vue-3-4FC08D?style=flat-square&logo=vuedotjs&logoColor=white" alt="Vue 3" />
    <img src="https://img.shields.io/badge/TypeScript-6-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Rust-SQLite-DEA584?style=flat-square&logo=rust&logoColor=white" alt="Rust" />
    <img src="https://img.shields.io/badge/OCR-Local%20RapidOCR-1F2328?style=flat-square" alt="Local OCR" />
  </p>
  <p>
    <a href="#核心特性">核心特性</a> ·
    <a href="#支持格式">支持格式</a> ·
    <a href="#本地-ocr-与翻译">翻译与嵌字</a> ·
    <a href="#快捷键">快捷键</a> ·
    <a href="#开发与构建">开发与构建</a> ·
    <a href="#致谢与开源项目">致谢</a>
  </p>
</div>

---

**Maai（间合）** 使用 **Vue 3 + TypeScript + Vite + Tauri 2 (Rust)** 构建。所有漫画原文件始终保留在你选择的本地路径，应用仅在本地数据库保存书目索引、阅读进度、书签与偏好设置。

## 核心特性

### 阅读体验
- **多模式翻页与排版**：支持单页 / 双页（含自动判断）、LTR / RTL（日漫右开）、翻页与条漫纵向滚动、三种缩放适应方式与自由拖拽。
- **画面增强与细节**：内置 WebGL2 轻量 USM 锐化、实时裁边、亮度 / 对比度 / 暖色护眼 / 夜间反色，以及图片漫画局部放大镜（按住 `Z`）。
- **流畅加载**：桌面端基于自定义 `manga-resource` 协议分级并发读取、零拷贝内存缓存与懒加载缩略图，兼顾大卷压缩包与长目录书库。
- **主题与观感**：支持亮色、暗色与跟随系统主题，内置 **和纸朱印（默认）/ 静谧群青 / 松烟青瓷 / 暗室纯银** 4 套主题色板、桌面自定义无边框紧凑标题栏与减少动态效果偏好。

### 书库管理
- **无侵入本地管理**：原生文件/目录递归导入、稳定来源去重、文件缺失提示、来源重新关联、目录增量重扫与变更摘要。
- **元数据与高效交互**：自动解析 `ComicInfo.xml`（系列、作者、简介、标签与 RTL 方向），支持在线元数据刮削（Bangumi / AniList）、桌面右键菜单、全局 `Ctrl+K` 命令面板、封面/标签/系列编辑、智能书架与带备注书签。
- **安全备份与清理**：支持元数据、进度、书签与阅读设置的 JSON 备份/恢复；“移出书架”与“删除源文件”严格分离（删源文件需二次确认，不递归删目录）。

### 本地 OCR、AI 翻译与嵌字
- **离线识别，按需翻译**：图片仅发送到本机 OCR 服务（默认 `http://127.0.0.1:8876`），不上传原图、不记录内容；文本翻译服务仅接收识别后的对白文字。
- **阅读级翻译交互**：当前页翻译、翻页自动翻译与下一页静默预译、气泡点读、双语对照侧栏、手动框选补译、原文纠错、系列术语表与后台批量翻译任务。
- **无损自动嵌字与导出**：支持横排/竖排译文、多字体与描边行距、拖拽微调擦除/排版框、按住 `Alt` 对比原图；支持导出当前页 PNG 或整本译文 CBZ（保留原文件不变）。

---

## 支持格式

| 格式类别 | 扩展名 | 说明 |
| --- | --- | --- |
| **图片目录** | `JPG` / `PNG` / `WebP` / `GIF` / `AVIF` / `BMP` | 原生目录直读，支持 `ComicInfo.xml` |
| **漫画压缩包** | `CBZ` / `ZIP`、`CBR` / `RAR`、`CB7` / `7z` | 桌面端原生按需解压，`CB7/7z` 为桌面端专享 |
| **文档** | `PDF` | 页码跳转、快速缩略浏览、按需高清栅格化 |

> 当前不支持 EPUB、MOBI、云同步或 AI 超分。

---

## 本地 OCR 与翻译

Windows x64 完整安装包已内置独立 OCR 运行环境及**日语、英语、简体中文**模型，无需安装 Python 或手动配环境。

### 快速上手
1. 打开 **Maai（间合）** 并进入任意漫画，点击顶部 **「翻译」** 或按快捷键 `T`。
2. 在 **「翻译服务设置」** 中选择文字翻译服务并填写凭据，测试 OCR 与翻译连通性后保存。
3. 选择原文与目标语言，点击 **「翻译当前页」**；点击页内编号点读译文，切换 **「嵌字」** 查看自动排版效果。

> 首次识别或准备模型时会自动在后台启动内置 OCR，闲置一段时间后自动释放模型内存；关闭应用会自动退出由应用拉起的 OCR 进程。

### 已支持的文字翻译服务

| 服务 | 免费额度（以官方最新说明为准） | 接入要求 |
| --- | --- | --- |
| [MyMemory](https://mymemory.translated.net/doc/usagelimits.php) | 匿名 5,000 字符/天；填邮箱 50,000 字符/天 | 无需密钥，需指定原文语言 |
| [腾讯云文本翻译](https://cloud.tencent.com/document/product/551/35017) | 500 万字符/月 | SecretId、SecretKey 与地域 |
| [DeepL API Free](https://support.deepl.com/hc/en-us/articles/360021200939-DeepL-API-plans) | 50 万字符/月 | DeepL API Free 密钥 |
| [Index-Translate](https://github.com/bilibili/Index-Translate) | 官方公开接口免费试用 / 支持自托管 | 默认开箱即用，也可填本机地址与模型 |
| [LibreTranslate](https://github.com/LibreTranslate/LibreTranslate) | 自托管开源免费 | 自建服务地址（`zh` 为简体中文） |
| 兼容 Chat Completions API | 取决于服务商 | 接口地址（`/v1` 或完整路径）、模型名与可选密钥 |

<details>
<summary><strong>展开查看：OCR 模型、隐私凭据、缓存与导出细节</strong></summary>

- **识别增强**：日语 OCR 自动合并竖排列与气泡碎片并过滤振假名；安装可选 CTD 与 LaMa 模型包可增强无边框气泡检测与复杂背景修复（Windows 可运行 `ocr/setup-directml.cmd` 启用 DirectML GPU 加速）。
- **凭据与隐私**：API 密钥默认仅保存在当前会话；桌面端可在设置中开启「本机系统凭据管理器安全记住密钥」，重启后按需惰性读取。译文缓存存放在独立本地库中，不包含密钥。
- **缓存与批量任务**：原文识别与译文分离存储，切换目标语言或翻译源可复用 OCR 原文。普通缓存默认保留最近 500 份译文与 1000 份识别结果，支持单本 JSON 导出/合并导入；批量翻译结果自动保留。
- **导出说明**：“导出本页 PNG”与“导出整本 CBZ”会先提示未处理项数且不自动触发翻译，附带 `.unprocessed.json` / `unprocessed.json` 清单。PDF 按 150 DPI 栅格化（单页上限约 1200 万像素），不导出译文 PDF。
- **开发/浏览器模式 OCR**：安装 Python 后运行 `ocr/setup-ocr.cmd` 与 `ocr/start-ocr.cmd` 启动独立服务；桌面开发模式可按需自动拉起该虚拟环境。

</details>

---

## 快捷键

| 快捷键 | 功能 | 快捷键 | 功能 |
| --- | --- | --- | --- |
| `←` / `→` / `Space` / `PgUp` / `PgDn` | 翻页 | `T` | 开启 / 关闭翻译模式 |
| `1` / `2` | 单页 / 双页切换 | `Alt`（按住） | 嵌字模式下对比原图 |
| `L` / `R` | LTR / RTL 阅读方向 | `Z`（按住） | 图片漫画局部放大镜 |
| `F` | 切换适应宽 / 高 / 原大 | `H` | 显示 / 隐藏控制栏 |
| `B` | 添加 / 移除当前页书签 | `Ctrl+Shift+F` | 全屏切换 |
| `Ctrl+K` | 打开全局命令面板（书库） | `G` | 分镜引导阅读 |
| `?` | 打开快捷键面板 | `Esc` | 关闭弹层 / 返回书库 |

---

## 开发与构建

### 常用命令

```bash
npm install
npm run dev              # 浏览器开发模式
npm run tauri dev        # 桌面开发模式（完整原生能力）
npm run check            # TypeScript / Vue 类型检查
npm run test:run         # 单元与组件测试
npm run build            # 类型检查 + PDF.js 资源同步 + 前端生产构建
npm run verify           # 前端测试 + 类型检查 + 生产构建
npm run verify:all       # 全量检查（含 Rust 与 Python OCR）
npm run build:ocr        # 打包 Windows x64 独立 OCR 运行环境
npm run tauri:build      # 构建 Windows 桌面端安装包
npm run tauri:build:fast # 快速构建桌面端主程序（跳过安装包）
```

<details>
<summary><strong>展开查看：OCR 打包规范、兼容性与运行限制说明</strong></summary>

- **独立 OCR 打包**：采用 PyInstaller 目录模式，构建时严格校验 `ocr/requirements-build.lock` 与 `ocr/models-manifest.json`，输出至 `dist-desktop/ocr-runtime`（不提交版本控制）。可用 `ocr/.venv/Scripts/python.exe scripts/smoke-packaged-ocr.py` 在隔离环境下验证打包产物。
- **品牌与数据兼容**：应用名称、窗口、安装包与图标统一为 **Maai · 间合**（图标母版为 `public_root/logo.png`）。底层应用标识 `com.mangareader.reader`、本地数据库名称与用户数据目录保持向后兼容，旧版本书库、进度、书签与译文记录升级后自动保留。
- **浏览器模式限制**：桌面窗口最小尺寸为 `768×600`。浏览器模式按页缓存到 IndexedDB；压缩包上限 500MB、单页解压上限 128MB、解压总量上限 768MB，超大文件与固实 RAR 建议使用桌面版。

</details>

---

## 项目结构

```text
├── src/
│   ├── components/          # 书库、阅读器、翻译面板与设置界面
│   │   └── readers/         # 图片 / PDF 阅读器与 WebGL2 锐化画布
│   ├── composables/         # 阅读会话、图片 URL 与翻译导出逻辑
│   ├── services/            # 压缩包解析、原生文件、SQLite 书库与译文缓存
│   ├── stores/              # Pinia 状态（书库、阅读设置、翻译任务）
│   └── utils/               # 排序、裁边、WebGL2 锐化与工具函数
├── src-tauri/               # Tauri 2 / Rust 后端（SQLite、批量导入、协议与 OCR 管理）
├── ocr/                     # 本机 RapidOCR / CTD / LaMa / MangaOCR 服务与脚本
├── public_root/             # 图标母版、内置字体与静态资源
└── scripts/                 # PDF.js 同步、OCR 打包与缓存清理脚本
```

---

## 致谢与开源项目

Maai（间合）的诞生与迭代离不开众多优秀开源社区项目、模型与创作者的贡献，在此致以诚挚感谢：

### 灵感与核心算法借鉴
- **[manga-image-translator](https://github.com/zyddnys/manga-image-translator)**：Maai 的漫画自动嵌字排版（动态规划平衡折行、中日文禁则标点处理）、白色气泡残留清理、含 Alpha 通道图像预处理与嵌字管线设计均深度借鉴了其优秀工程实践。

### 桌面框架与前端生态
- **[Tauri](https://github.com/tauri-apps/tauri)** — 轻量安全的跨平台桌面应用框架
- **[Vue 3](https://github.com/vuejs/core)** & **[Pinia](https://github.com/vuejs/pinia)** — 响应式前端框架与状态管理
- **[Vite](https://github.com/vitejs/vite)** & **[Tailwind CSS](https://github.com/tailwindlabs/tailwindcss)** — 极速前端构建与原子化样式体系
- **[Reka UI](https://github.com/unovue/reka-ui)** — 高无障碍标准 Headless Vue UI 组件原语
- **[Kubai Icons](https://github.com/kubai087/kubai-icons)**（[icons.kubai.design](https://icons.kubai.design/zh/)）— 细腻的动态 SVG 线性双色图标库
- **[vue-sonner](https://github.com/xiaoluoboding/vue-sonner)** — 轻量化堆栈 Toast 提示组件

### 文档解析、压缩包与本地存储
- **[PDF.js](https://github.com/mozilla/pdf.js)** — 高质量 PDF 渲染与文本检索
- **[JSZip](https://github.com/Stuk/jszip)** & **[node-unrar-js](https://github.com/YuJianrong/node-unrar.js)** — 浏览器端 ZIP/CBZ 与 RAR/CBR 解析
- **[Dexie.js](https://github.com/dexie/Dexie.js)** — 浏览器端 IndexedDB 存储封装
- **[SQLite](https://www.sqlite.org/)** & **[rusqlite](https://github.com/rusqlite/rusqlite)** — 桌面端高性能本地书库数据库
- **[zip-rs](https://github.com/zip-rs/zip2)**、[sevenz-rust](https://github.com/dyz1990/sevenz-rust)、[unrar.rs](https://github.com/muja/unrar.rs)、[image-rs](https://github.com/image-rs/image)、[notify](https://github.com/notify-rs/notify)、[quick-xml](https://github.com/tafia/quick-xml)、[keyring-rs](https://github.com/open-source-credentials/keyring-rs) — Rust 原生压缩包读取、图像处理、目录监听与系统凭据管理

### 本地 OCR、视觉模型与修复引擎
- **[RapidOCR](https://github.com/RapidAI/RapidOCR)** & **[PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR)** — 离线本机文字检测与多语言识别引擎及模型
- **[comic-text-detector (CTD)](https://github.com/dmMaze/comic-text-detector)** — 漫画气泡与无边框文本区域检测模型
- **[manga-ocr](https://github.com/kha-white/manga-ocr)**（ONNX 量化转换：[onnx-community/manga-ocr-base-ONNX](https://huggingface.co/onnx-community/manga-ocr-base-ONNX)）— 日语漫画竖排对白识别模型
- **[LaMa](https://github.com/advimman/lama)**（ONNX 转换：[Carve/LaMa-ONNX](https://huggingface.co/Carve/LaMa-ONNX)）— 复杂漫画背景去字修复模型
- **[ONNX Runtime](https://github.com/microsoft/onnxruntime)** & **[Pillow](https://github.com/python-pillow/Pillow)** — 本机 CPU / DirectML 推理与图像处理

### 翻译、元数据与字体资源
- **[Index-Translate](https://github.com/bilibili/Index-Translate)** & **[LibreTranslate](https://github.com/LibreTranslate/LibreTranslate)** — 开放/开源文字翻译服务生态
- **[Bangumi 番组计划](https://bgm.tv/)** & **[AniList](https://anilist.co/)** — 在线漫画元数据刮削数据源
- **[Noto Sans CJK](https://github.com/notofonts/noto-cjk)**（SIL Open Font License 1.1）— 内置嵌字对白字体

### 测试与工程工具
- **[Vitest](https://github.com/vitest-dev/vitest)**、**[@vue/test-utils](https://github.com/vuejs/test-utils)**、**[fast-check](https://github.com/dubzzz/fast-check)** — 单元测试、组件测试与属性测试框架
