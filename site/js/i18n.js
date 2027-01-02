const LANG_KEY = "maai-lang";

const MESSAGES = {
  "zh-CN": {
    "meta.title": "Maai · 间合 — 纯 Rust 原生跨平台漫画阅读器",
    "meta.description":
      "追求 MangaMeeya 级极速响应与东方纸墨克制质感的原生跨平台漫画阅读器。纯 Rust 核心，支持 Windows、macOS、Android 与局域网 NAS。",
    "a11y.skip": "跳至正文内容",
    "brand.name": "Maai · 间合",
    "nav.palettes": "东方色板",
    "nav.features": "核心特性",
    "nav.architecture": "架构与格式",
    "nav.download": "下载部署",
    "nav.getMaai": "立即下载",
    "nav.paletteGroup": "选择主题色板",
    "nav.toggleTheme": "切换浅色或深色外观",
    "nav.menu": "打开导航菜单",

    "hero.platforms": "Windows · macOS · Android · NAS",
    "hero.titleLead": "纸墨克制，",
    "hero.titleAccent": "翻页如风。",
    "hero.subtitle":
      "追求 MangaMeeya 级极速响应与东方纸墨质感的原生跨平台漫画阅读器。纯 Rust 核心驱动，专注本地归档、局域网与 NAS 沉浸式阅读。",
    "hero.ctaDownload": "下载 Maai",
    "hero.ctaWin": "下载 Windows 版",
    "hero.ctaMac": "下载 macOS 版",
    "hero.ctaAndroid": "下载 Android APK",
    "hero.ctaGithub": "GitHub 源码",
    "hero.ctaNas": "NAS Docker 部署 →",
    "hero.studioNote":
      "GPL-3.0 开源 · 专注纯粹阅读体验（翻译 / OCR / 嵌字工作流已独立拆分至 Maai Studio）",

    "showcase.tablist": "产品界面演示切换",
    "showcase.tabReader": "暗室阅读器",
    "showcase.tabLibrary": "和纸书库",
    "showcase.tabScreenshot": "实机截图",
    "showcase.hint": "可交互预览 · 试试切换双页 / 右开 / 柔和调光或上方主题色板",
    "showcase.readerTitle": "月下间合 · Vol.03 — 第 {pages} 页",
    "showcase.libraryTitle": "Maai · 间合 — 本地与 NAS 书库",
    "showcase.screenshotTitle": "Maai · 间合 — 应用实机预览",
    "showcase.prevPage": "上一页",
    "showcase.nextPage": "下一页",
    "showcase.modeGroup": "阅读模式",
    "showcase.modeSingle": "单页",
    "showcase.modeDouble": "双页",
    "showcase.modeWebtoon": "条漫",
    "showcase.dirRtl": "右开 RTL",
    "showcase.dirLtr": "左开 LTR",
    "showcase.nightDim": "夜间调光",
    "showcase.sharpen": "USM 锐化",
    "showcase.autoCrop": "去白边",
    "showcase.shelvesLabel": "书架分类",
    "showcase.shelfAll": "全部漫画",
    "showcase.shelfReading": "阅读中",
    "showcase.shelfFavorite": "我的收藏",
    "showcase.shelfRemote": "局域网 / NAS",
    "showcase.lanReady": "LAN · mDNS 就绪",
    "showcase.cmdHint": "搜索书名、作者或快捷操作",
    "showcase.book1Art": "月下间合",
    "showcase.book1Title": "月下间合 · 完全版",
    "showcase.book1Sub": "第 8 卷 · 68%",
    "showcase.book2Art": "群青纪行",
    "showcase.book2Title": "群青海岸纪行录",
    "showcase.book2Sub": "32 MiB 流式 · 42%",
    "showcase.book3Art": "松烟杂记",
    "showcase.book3Title": "松烟茶屋杂记",
    "showcase.book3Sub": "已读完 · Bangumi 元数据",
    "showcase.book4Art": "暗室物语",
    "showcase.book4Title": "暗室银盐物语",
    "showcase.book4Sub": "SMB / WebDAV · 15%",

    "palettes.eyebrow": "东方纸墨美学",
    "palettes.title": "四套主题色板，点按即刻试色",
    "palettes.desc":
      "本页直接复用客户端真实色板令牌；切换下方任意色板或明暗模式，整页与上方和纸书库即时响应。",
    "palettes.modeGroup": "外观明暗模式",
    "palettes.modeLight": "浅色",
    "palettes.modeDark": "深色",
    "palettes.modeSystem": "跟随系统",
    "palettes.group": "四套东方色板",
    "palette.washi.label": "和纸朱印",
    "palette.washi.subtitle": "宣纸白与朱印红",
    "palette.indigo.label": "静谧群青",
    "palette.indigo.subtitle": "雪花石与群青靛",
    "palette.celadon.label": "松烟青瓷",
    "palette.celadon.subtitle": "象牙白与青瓷绿",
    "palette.monochrome.label": "暗室纯银",
    "palette.monochrome.subtitle": "无色偏画廊黑白",

    "features.eyebrow": "核心能力",
    "features.title": "为真实漫画书库打磨的每一毫秒",
    "features.lead": "纯 Rust 核心驱动，围绕「极速翻页、内存有界、暗室沉浸」三个原则构建。",
    "pillar1.kpi1": "PDF 流式有界缓冲",
    "pillar1.kpi2": "超长图单次自动切片",
    "pillar1.title": "极速解码与内存治理",
    "pillar1.summary":
      "zune-jpeg RGB 直通解码 + SIMD Lanczos3 下采样，搭配三级 LRU 缓存、rayon 并行 USM 锐化与动图原画透传。",

    "pillar2.kpi1": "暗室 HUD 自动隐退",
    "pillar2.kpi2": "不伤彩页柔和调光",
    "pillar2.title": "沉浸式暗室阅读",
    "pillar2.summary":
      "原子化零闪烁双页、无缝中缝与跨页智能拆半；支持 40%–100% 虚拟条漫、单本独立设置与高清放大镜。",
    "pillar2.t1": "零闪烁双页",
    "pillar2.t4": "单本覆盖",

    "pillar3.kpi1": "全局命令面板",
    "pillar3.kpi2": "局域网自动发现",
    "pillar3.title": "智能书库与 LAN / NAS",
    "pillar3.summary":
      "系列叠页聚合、监听目录入库与 Bangumi / AniList 元数据；一键局域网共享，直连 WebDAV / SMB 并双向同步进度。",

    "pillar4.kpi1": "套东方主题色板",
    "pillar4.kpi2": "语种实时切换",
    "pillar4.title": "原生跨端与纸墨美学",
    "pillar4.summary":
      "统一 NSH 原生渲染壳层告别 WebView 开销，支持 Windows、macOS（AppKit）、Android 与轻量 NAS Docker 部署。",

    "arch.eyebrow": "架构与格式",
    "arch.title": "一套共享 Rust 核心，贯穿全端与 NAS",
    "arch.svgLabel": "Maai 架构与数据流",
    "arch.step1Kicker": "01 · 来源",
    "arch.step1Title": "本地归档与远程源",
    "arch.step2Title": "纯 Rust 解码与缓存核心",
    "arch.step3Title": "原生客户端与 NAS 服务",

    "formats.archives": "漫画归档",
    "formats.ebooks": "电子书与文档",
    "formats.images": "图片与动图",
    "formats.remote": "远程与同步",

    "shortcuts.summary": "常用键盘快捷键速查（点击展开）",
    "shortcuts.cmd": "全局命令面板",
    "shortcuts.turn": "按方向翻页",
    "shortcuts.mode": "单页 / 双页 / 条漫",
    "shortcuts.dir": "右开·左开 / 封面偏移",
    "shortcuts.zoom": "鼠标中心缩放 / 重置",
    "shortcuts.tools": "放大镜 / 书签 / 跳转",
    "shortcuts.fullscreen": "切换全屏阅读",
    "shortcuts.panels": "阅读设置 / 缩略图",
    "shortcuts.help": "快捷键指南",

    "download.eyebrow": "获取 Maai",
    "download.title": "全平台原生客户端与 NAS 服务端",
    "download.lead":
      "自动关联 GitHub Releases 最新版本；所有桌面端包均已内置 PDFium 运行时，开箱支持 PDF 漫画。",
    "download.recommended": "当前系统推荐",
    "download.winDesc":
      "免安装绿色便携包，已内置 pdfium.dll（开箱支持 PDF 漫画），解压后直接运行即可。",
    "download.btnWin": "下载 Windows ZIP",
    "download.macDesc":
      "原生 AppKit 集成并内置 libpdfium.dylib。由于当前采用 Ad-hoc 本地签名，首次拖入应用程序后如提示无法验证，请在终端运行一次：",
    "download.macCmdLabel": "解除隔离命令",
    "download.btnMac": "下载 macOS DMG",
    "download.androidDesc":
      "支持 Android 8.0 (API 26)+ 侧载安装，共享纯 Rust 核心引擎，适配触控手势、底部导航与局域网书库流式直连。",
    "download.btnAndroid": "下载 Android APK",
    "download.nasTitle": "NAS / Docker 独立服务",
    "download.nasDesc":
      "轻量独立服务端，支持 host 网络下 mDNS 自动发现、Token 鉴权、零拷贝流式传输与跨设备阅读进度同步。",
    "download.btnDocker": "查看 Docker 配置",
    "download.copy": "复制",
    "download.copiedToast": "已复制到剪贴板",
    "download.copyFailed": "复制失败，请手动选中复制",
    "download.statusDefault": "正在检查 GitHub Releases 最新产物…",
    "download.statusResolved": "已同步 GitHub 最新正式版 {version}（发布于 {date}），点击卡片即可直接下载对应平台安装包。",
    "download.statusFallback": "当前默认展示 {version} 对应产物名；前往 GitHub Releases 页面可查看最新发布包或从源码自行构建。",
    "download.allReleases": "全部 GitHub Releases →",

    "credits.eyebrow": "开源致谢",
    "credits.title": "站在优秀开源社区的肩膀上",
    "credits.c1Area": "原生壳层与界面",
    "credits.c1Role": "跨平台原生桌面渲染壳层、矢量图标体系与系统文件对话框。",
    "credits.c2Area": "图像解码与 PDF",
    "credits.c2Role": "高速 JPEG 解码、SIMD Lanczos3 缩放、全格式图像处理与流式 PDF 渲染。",
    "credits.c3Area": "归档、并发与网络",
    "credits.c3Role": "异步运行时、并行画质管线、多级缓存、局域网服务与全归档解析。",
    "footer.note":
      "向经典极速看图软件 MangaMeeya 致敬；元数据服务鸣谢 Bangumi 与 AniList。本项目基于 GNU GPL-3.0-or-later 开源。",
    "footer.backTop": "回到顶部 ↑",
  },

  en: {
    "meta.title": "Maai — Native Cross-Platform Manga Reader in Pure Rust",
    "meta.description":
      "A native cross-platform manga reader built in pure Rust + NSH — chasing MangaMeeya-class speed with calm Washi paper & ink aesthetics.",
    "a11y.skip": "Skip to main content",
    "brand.name": "Maai",
    "nav.palettes": "Palettes",
    "nav.features": "Features",
    "nav.architecture": "Architecture",
    "nav.download": "Download",
    "nav.getMaai": "Download",
    "nav.paletteGroup": "Choose color palette",
    "nav.toggleTheme": "Toggle light or dark mode",
    "nav.menu": "Open navigation menu",

    "hero.platforms": "Windows · macOS · Android · NAS",
    "hero.titleLead": "Calm paper ink. ",
    "hero.titleAccent": "Instant page turns.",
    "hero.subtitle":
      "A native cross-platform manga reader built in pure Rust + NSH — chasing MangaMeeya-class responsiveness for local archives, LAN, and NAS libraries.",
    "hero.ctaDownload": "Download Maai",
    "hero.ctaWin": "Download for Windows",
    "hero.ctaMac": "Download for macOS",
    "hero.ctaAndroid": "Download Android APK",
    "hero.ctaGithub": "GitHub Source",
    "hero.ctaNas": "NAS Docker Setup →",
    "hero.studioNote":
      "GPL-3.0 Open Source · Focused purely on reading (translation, OCR & typesetting now live in Maai Studio)",

    "showcase.tablist": "Interactive preview tabs",
    "showcase.tabReader": "Darkroom Reader",
    "showcase.tabLibrary": "Washi Library",
    "showcase.tabScreenshot": "App Screenshot",
    "showcase.hint": "Interactive preview · Try double-page, RTL/LTR, night dimming, or the palette switcher above",
    "showcase.readerTitle": "Moonlit Maai · Vol.03 — Pages {pages}",
    "showcase.libraryTitle": "Maai — Local & NAS Library",
    "showcase.screenshotTitle": "Maai — Captured App Preview",
    "showcase.prevPage": "Previous page",
    "showcase.nextPage": "Next page",
    "showcase.modeGroup": "Reading layout",
    "showcase.modeSingle": "Single",
    "showcase.modeDouble": "Spread",
    "showcase.modeWebtoon": "Webtoon",
    "showcase.dirRtl": "RTL",
    "showcase.dirLtr": "LTR",
    "showcase.nightDim": "Night dim",
    "showcase.sharpen": "USM Sharpen",
    "showcase.autoCrop": "Auto-Crop",
    "showcase.shelvesLabel": "Shelves",
    "showcase.shelfAll": "All Manga",
    "showcase.shelfReading": "Reading",
    "showcase.shelfFavorite": "Favorites",
    "showcase.shelfRemote": "LAN / NAS",
    "showcase.lanReady": "LAN · mDNS Ready",
    "showcase.cmdHint": "Search titles, authors, or commands",
    "showcase.book1Art": "Moonlit Maai",
    "showcase.book1Title": "Moonlit Maai — Complete",
    "showcase.book1Sub": "Vol. 8 · 68%",
    "showcase.book2Art": "Quiet Indigo",
    "showcase.book2Title": "Indigo Coast Chronicles",
    "showcase.book2Sub": "32 MiB Stream · 42%",
    "showcase.book3Art": "Pine Celadon",
    "showcase.book3Title": "Tea House Sketchbook",
    "showcase.book3Sub": "Completed · Bangumi Meta",
    "showcase.book4Art": "Silver Halide",
    "showcase.book4Title": "Darkroom Nocturne",
    "showcase.book4Sub": "SMB / WebDAV · 15%",

    "palettes.eyebrow": "Washi & Ink Craft",
    "palettes.title": "Four curated palettes — test them live",
    "palettes.desc":
      "This page shares the exact color tokens from the native app. Switch any palette or appearance mode to repaint the entire page and library preview.",
    "palettes.modeGroup": "Appearance mode",
    "palettes.modeLight": "Light",
    "palettes.modeDark": "Dark",
    "palettes.modeSystem": "System",
    "palettes.group": "Four curated palettes",
    "palette.washi.label": "Washi Vermilion",
    "palette.washi.subtitle": "Warm paper white & cinnabar",
    "palette.indigo.label": "Quiet Indigo",
    "palette.indigo.subtitle": "Alabaster & mineral indigo",
    "palette.celadon.label": "Pine Celadon",
    "palette.celadon.subtitle": "Ivory & celadon glaze",
    "palette.monochrome.label": "Darkroom Silver",
    "palette.monochrome.subtitle": "Color-neutral gallery ink",

    "features.eyebrow": "Core Capabilities",
    "features.title": "Engineered for real, massive comic libraries",
    "features.lead": "Pure Rust core built around instant page turns, bounded memory, and darkroom focus.",
    "pillar1.kpi1": "Bounded PDF cache",
    "pillar1.kpi2": "Long-strip auto slice",
    "pillar1.title": "Fast Decoding & Memory Control",
    "pillar1.summary":
      "RGB-direct zune-jpeg + SIMD Lanczos3 viewport scaling, 3-tier LRU cache, rayon USM sharpening, and animated passthrough.",

    "pillar2.kpi1": "Auto-hide HUD",
    "pillar2.kpi2": "Soft night dimming",
    "pillar2.title": "Darkroom Reading",
    "pillar2.summary":
      "Atomic flicker-free spreads, flush gutters, smart spread split, 40%–100% virtualized Webtoon, per-book overrides, and loupe.",
    "pillar2.t1": "Flicker-Free Spreads",
    "pillar2.t4": "Per-Book Overrides",

    "pillar3.kpi1": "Command palette",
    "pillar3.kpi2": "LAN auto-discovery",
    "pillar3.title": "Smart Library & LAN / NAS",
    "pillar3.summary":
      "Stacked series cards, watched folders, Bangumi / AniList metadata, one-click LAN share, WebDAV / SMB streaming & sync.",

    "pillar4.kpi1": "Eastern palettes",
    "pillar4.kpi2": "Live UI locales",
    "pillar4.title": "Native Shell & Craft",
    "pillar4.summary":
      "Unified NSH native shell with zero WebView bloat across Windows, macOS (AppKit), Android, plus standalone NAS Docker.",

    "arch.eyebrow": "Architecture & Formats",
    "arch.title": "One shared Rust core from desktop to NAS",
    "arch.svgLabel": "Maai architecture pipeline",
    "arch.step1Kicker": "01 · Sources",
    "arch.step1Title": "Local Archives & Remote",
    "arch.step2Title": "Pure Rust Decode & Cache Core",
    "arch.step3Title": "Native Clients & NAS Server",

    "formats.archives": "Comic Archives",
    "formats.ebooks": "E-Books & PDF",
    "formats.images": "Images",
    "formats.remote": "Remote & Sync",

    "shortcuts.summary": "Keyboard shortcuts reference (click to expand)",
    "shortcuts.cmd": "Command palette",
    "shortcuts.turn": "Turn page (RTL/LTR)",
    "shortcuts.mode": "Single / Double / Webtoon",
    "shortcuts.dir": "Direction / Cover offset",
    "shortcuts.zoom": "Cursor zoom / Reset",
    "shortcuts.tools": "Loupe / Bookmark / Jump",
    "shortcuts.fullscreen": "Toggle fullscreen",
    "shortcuts.panels": "Settings / Thumbnails",
    "shortcuts.help": "Shortcut guide",

    "download.eyebrow": "Get Maai",
    "download.title": "Native builds & self-hosted NAS server",
    "download.lead":
      "Automatically linked to the latest GitHub Releases; desktop packages bundle PDFium for out-of-the-box PDF support.",
    "download.recommended": "Recommended for your OS",
    "download.winDesc":
      "Portable Windows ZIP with pdfium.dll bundled out of the box. Extract and launch directly with no installer required.",
    "download.btnWin": "Download Windows ZIP",
    "download.macDesc":
      "Native AppKit integration with embedded libpdfium.dylib. Builds use ad-hoc signing; if Gatekeeper warns on first open, run once:",
    "download.macCmdLabel": "Clear quarantine",
    "download.btnMac": "Download macOS DMG",
    "download.androidDesc":
      "Android 8.0 (API 26)+ sideload APK powered by the same pure Rust core, tuned for touch gestures and LAN streaming.",
    "download.btnAndroid": "Download Android APK",
    "download.nasTitle": "NAS / Docker Server",
    "download.nasDesc":
      "Lightweight standalone maai-server with host-network mDNS discovery, token auth, zero-copy streaming, and progress sync.",
    "download.btnDocker": "View Docker Files",
    "download.copy": "Copy",
    "download.copiedToast": "Copied to clipboard",
    "download.copyFailed": "Copy failed — please copy manually",
    "download.statusDefault": "Checking latest GitHub Releases…",
    "download.statusResolved": "Synced with GitHub Release {version} ({date}). Click any platform card to download directly.",
    "download.statusFallback": "Showing expected {version} package names. Visit GitHub Releases for published builds or build from source.",
    "download.allReleases": "All GitHub Releases →",

    "credits.eyebrow": "Open-Source Acknowledgments",
    "credits.title": "Built on the shoulders of open source",
    "credits.c1Area": "Native UI & Platform",
    "credits.c1Role": "Cross-platform native rendering shell, vector icons, and native OS file pickers.",
    "credits.c2Area": "Imaging & PDF",
    "credits.c2Role": "High-speed JPEG decoding, SIMD Lanczos3 scaling, multi-format imaging, and PDFium rendering.",
    "credits.c3Area": "Archives, Cache & Net",
    "credits.c3Role": "Async runtime, parallel sharpening, concurrent LRU caching, LAN HTTP server, and archive readers.",
    "footer.note":
      "With heartfelt inspiration from MangaMeeya, and open metadata APIs from Bangumi & AniList. Released under GNU GPL-3.0-or-later.",
    "footer.backTop": "Back to top ↑",
  },

  ja: {
    "meta.title": "Maai · 間合 — 純 Rust 製ネイティブ漫画リーダー",
    "meta.description":
      "MangaMeeya 級の軽快なレスポンスと和紙・墨の静謐な佇まいを目指した純 Rust + NSH 製ネイティブ漫画リーダー。Windows・macOS・Android・NAS 対応。",
    "a11y.skip": "本文へスキップ",
    "brand.name": "Maai · 間合",
    "nav.palettes": "和色パレット",
    "nav.features": "主な特徴",
    "nav.architecture": "構成と対応形式",
    "nav.download": "ダウンロード",
    "nav.getMaai": "入手する",
    "nav.paletteGroup": "カラーパレットを選択",
    "nav.toggleTheme": "ライト・ダーク切替",
    "nav.menu": "メニューを開く",

    "hero.platforms": "Windows · macOS · Android · NAS",
    "hero.titleLead": "和紙の静謐、",
    "hero.titleAccent": "めくる一瞬の軽快さ。",
    "hero.subtitle":
      "MangaMeeya 級の高速レスポンスと和紙・墨の落ち着いた意匠を追求した、純 Rust + NSH 製ネイティブ漫画リーダー。ローカル・LAN・NAS 閲覧に特化。",
    "hero.ctaDownload": "Maai をダウンロード",
    "hero.ctaWin": "Windows 版をダウンロード",
    "hero.ctaMac": "macOS 版をダウンロード",
    "hero.ctaAndroid": "Android APK を入手",
    "hero.ctaGithub": "GitHub ソース",
    "hero.ctaNas": "NAS Docker 配備 →",
    "hero.studioNote":
      "GPL-3.0 オープンソース · 快適な閲覧体験に特化（翻訳・OCR・写植は Maai Studio へ分離）",

    "showcase.tablist": "インタラクティブプレビュー切替",
    "showcase.tabReader": "暗室リーダー",
    "showcase.tabLibrary": "和紙本棚",
    "showcase.tabScreenshot": "実機スクリーンショット",
    "showcase.hint": "操作可能なプレビュー · 見開き・右開き・夜間減光やパレット切替をお試しください",
    "showcase.readerTitle": "月下の間合 · 第3巻 — {pages} ページ",
    "showcase.libraryTitle": "Maai · 間合 — ローカル＆NAS 本棚",
    "showcase.screenshotTitle": "Maai · 間合 — 実機プレビュー",
    "showcase.prevPage": "前のページ",
    "showcase.nextPage": "次のページ",
    "showcase.modeGroup": "表示モード",
    "showcase.modeSingle": "単ページ",
    "showcase.modeDouble": "見開き",
    "showcase.modeWebtoon": "縦読み",
    "showcase.dirRtl": "右開き RTL",
    "showcase.dirLtr": "左開き LTR",
    "showcase.nightDim": "夜間減光",
    "showcase.sharpen": "USM 鮮鋭化",
    "showcase.autoCrop": "余白除去",
    "showcase.shelvesLabel": "本棚フィルター",
    "showcase.shelfAll": "すべて",
    "showcase.shelfReading": "閲覧中",
    "showcase.shelfFavorite": "お気に入り",
    "showcase.shelfRemote": "LAN / NAS",
    "showcase.lanReady": "LAN · mDNS 待機中",
    "showcase.cmdHint": "作品名・著者・コマンドを検索",
    "showcase.book1Art": "月下の間合",
    "showcase.book1Title": "月下の間合 · 完全版",
    "showcase.book1Sub": "第 8 巻 · 68%",
    "showcase.book2Art": "群青紀行",
    "showcase.book2Title": "群青海岸紀行録",
    "showcase.book2Sub": "32 MiB ストリーム · 42%",
    "showcase.book3Art": "松煙茶話",
    "showcase.book3Title": "松煙茶屋雑記",
    "showcase.book3Sub": "読了 · Bangumi 書誌",
    "showcase.book4Art": "暗室銀塩",
    "showcase.book4Title": "暗室銀塩物語",
    "showcase.book4Sub": "SMB / WebDAV · 15%",

    "palettes.eyebrow": "和紙と墨の意匠",
    "palettes.title": "4 種の和色パレットをその場で体感",
    "palettes.desc":
      "ネイティブ版と同一のカラートークンを採用。パレットやライト・ダークを切り替えると、ページ全体と本棚プレビューが即座に変化します。",
    "palettes.modeGroup": "外観モード",
    "palettes.modeLight": "ライト",
    "palettes.modeDark": "ダーク",
    "palettes.modeSystem": "システム",
    "palettes.group": "4 種のカラーパレット",
    "palette.washi.label": "和紙朱印",
    "palette.washi.subtitle": "和紙の白と朱印の紅",
    "palette.indigo.label": "静謐群青",
    "palette.indigo.subtitle": "雪花石膏と群青藍",
    "palette.celadon.label": "松煙青磁",
    "palette.celadon.subtitle": "象牙白と青磁緑",
    "palette.monochrome.label": "暗室純銀",
    "palette.monochrome.subtitle": "色偏りのないギャラリー白黒",

    "features.eyebrow": "主な特徴",
    "features.title": "膨大な蔵書を軽快にさばく設計",
    "features.lead": "純 Rust コアにより「高速めくり・有界メモリ・暗室没入」の 3 軸を磨き上げました。",
    "pillar1.kpi1": "有界 PDF キャッシュ",
    "pillar1.kpi2": "長尺画像自動スライス",
    "pillar1.title": "高速デコードとメモリ最適化",
    "pillar1.summary":
      "zune-jpeg 直接デコード＋SIMD Lanczos3 縮小、3 階層 LRU、rayon 並列 USM 鮮鋭化、動的画像パススルーに対応。",

    "pillar2.kpi1": "暗室 HUD 自動非表示",
    "pillar2.kpi2": "カラー保持夜間減光",
    "pillar2.title": "没入感のある暗室リーダー",
    "pillar2.summary":
      "原子的見開き・密着ノド・横長自動 2 分割に加え、40%–100% 縦読み、作品別設定、ルーペを搭載。",
    "pillar2.t1": "原子的見開き",
    "pillar2.t4": "作品別設定",

    "pillar3.kpi1": "コマンドパレット",
    "pillar3.kpi2": "LAN 自動検出",
    "pillar3.title": "スマート本棚と LAN / NAS",
    "pillar3.summary":
      "シリーズ自動集計・監視フォルダー・Bangumi / AniList 書誌検索。ワンクリック LAN 共有と WebDAV / SMB 同期。",

    "pillar4.kpi1": "種の和色パレット",
    "pillar4.kpi2": "言語リアルタイム切替",
    "pillar4.title": "ネイティブ実装と意匠",
    "pillar4.summary":
      "WebView に頼らない統合 NSH ネイティブシェルで Windows・macOS（AppKit）・Android・NAS Docker に対応。",

    "arch.eyebrow": "構成と対応形式",
    "arch.title": "単一の Rust コアで全端末と NAS を駆動",
    "arch.svgLabel": "Maai アーキテクチャ構成",
    "arch.step1Kicker": "01 · ソース",
    "arch.step1Title": "ローカル書庫＆リモート",
    "arch.step2Title": "純 Rust デコード＆キャッシュ中核",
    "arch.step3Title": "ネイティブ版＆NAS サーバー",

    "formats.archives": "コミック書庫",
    "formats.ebooks": "電子書籍・PDF",
    "formats.images": "画像・アニメ",
    "formats.remote": "リモート＆同期",

    "shortcuts.summary": "主なキーボードショートカット（クリックして展開）",
    "shortcuts.cmd": "コマンドパレット",
    "shortcuts.turn": "ページ送り（右/左開き）",
    "shortcuts.mode": "単ページ / 見開き / 縦読み",
    "shortcuts.dir": "読み方向 / 表紙オフセット",
    "shortcuts.zoom": "カーソル拡大 / リセット",
    "shortcuts.tools": "ルーペ / しおり / 移動",
    "shortcuts.fullscreen": "全画面表示切替",
    "shortcuts.panels": "閲覧設定 / サムネイル",
    "shortcuts.help": "ショートカット一覧",

    "download.eyebrow": "ダウンロード",
    "download.title": "クロスプラットフォーム版＆NAS サーバー",
    "download.lead":
      "GitHub Releases の最新パッケージへ自動リンク。デスクトップ版は PDFium 同梱で PDF 漫画もすぐ開けます。",
    "download.recommended": "お使いの OS に推奨",
    "download.winDesc":
      "インストール不要のポータブル ZIP。pdfium.dll を同梱しており、解凍してすぐ PDF を含む全形式を閲覧できます。",
    "download.btnWin": "Windows ZIP をダウンロード",
    "download.macDesc":
      "AppKit 統合＋libpdfium.dylib 同梱。Ad-hoc 署名のため、初回起動時に警告が出た場合はターミナルで一度だけ実行してください：",
    "download.macCmdLabel": "検疫属性の解除",
    "download.btnMac": "macOS DMG をダウンロード",
    "download.androidDesc":
      "Android 8.0 (API 26)+ 対応のサイドロード APK。純 Rust コアを共有し、タッチ操作と LAN 配信に最適化。",
    "download.btnAndroid": "Android APK をダウンロード",
    "download.nasTitle": "NAS / Docker 独立サーバー",
    "download.nasDesc":
      "軽量な独立版 maai-server。host ネットワークでの mDNS 自動検出、トークン認証、ゼロコピー配信、進捗同期に対応。",
    "download.btnDocker": "Docker 構成を見る",
    "download.copy": "コピー",
    "download.copiedToast": "クリップボードにコピーしました",
    "download.copyFailed": "コピーに失敗しました",
    "download.statusDefault": "GitHub Releases の最新情報を確認中…",
    "download.statusResolved": "GitHub 最新リリース {version}（{date}）と同期済み。各カードから直接ダウンロードできます。",
    "download.statusFallback": "現在 {version} 相当のファイル名を表示中。最新ビルドは GitHub Releases をご確認ください。",
    "download.allReleases": "すべての GitHub Releases →",

    "credits.eyebrow": "オープンソース謝辞",
    "credits.title": "優れたオープンソースの力に支えられて",
    "credits.c1Area": "ネイティブ UI・OS 連携",
    "credits.c1Role": "クロスプラットフォーム描画シェル、ベクターアイコン、標準ファイルダイアログ。",
    "credits.c2Area": "画像処理・PDF",
    "credits.c2Role": "高速 JPEG デコード、SIMD Lanczos3 縮小、各種画像デコード、PDFium 描画。",
    "credits.c3Area": "書庫・並列・ネットワーク",
    "credits.c3Role": "非同期ランタイム、並列シャープネス、多層 LRU キャッシュ、LAN 配信、各種書庫解析。",
    "footer.note":
      "往年の高速ビューア MangaMeeya への敬意と、Bangumi・AniList のオープン API に感謝します。GNU GPL-3.0-or-later ライセンス。",
    "footer.backTop": "トップへ戻る ↑",
  },
};

let currentLocale = "zh-CN";
const listeners = new Set();

function normalizeLocale(raw) {
  if (!raw) return "zh-CN";
  const low = String(raw).toLowerCase();
  if (low.startsWith("ja")) return "ja";
  if (low.startsWith("en")) return "en";
  return "zh-CN";
}

export function getLocale() {
  return currentLocale;
}

export function t(key, vars) {
  const table = MESSAGES[currentLocale] || MESSAGES["zh-CN"];
  let text = table[key] ?? MESSAGES["zh-CN"][key] ?? key;
  if (vars) {
    Object.keys(vars).forEach((k) => {
      text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(vars[k]));
    });
  }
  return text;
}

export function onLocaleChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function applyLocaleToDom() {
  document.documentElement.lang = currentLocale;
  document.title = t("meta.title");

  const metaDesc = document.querySelector('meta[name="description"]');
  if (metaDesc) metaDesc.setAttribute("content", t("meta.description"));

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  });

  document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
    const key = el.dataset.i18nAria;
    if (key) el.setAttribute("aria-label", t(key));
  });

  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    const key = el.dataset.i18nTitle;
    if (key) el.setAttribute("title", t(key));
  });

  document.querySelectorAll("[data-lang-select]").forEach((btn) => {
    const active = btn.dataset.langSelect === currentLocale;
    btn.setAttribute("aria-pressed", String(active));
  });

  listeners.forEach((fn) => fn(currentLocale));
}

export function setLocale(locale) {
  currentLocale = normalizeLocale(locale);
  try {
    localStorage.setItem(LANG_KEY, currentLocale);
  } catch (_) {}
  applyLocaleToDom();
}

export function initI18n() {
  const params = new URLSearchParams(window.location.search);
  const queryLang = params.get("lang");
  let savedLang = null;
  try {
    savedLang = localStorage.getItem(LANG_KEY);
  } catch (_) {}

  currentLocale = normalizeLocale(queryLang || savedLang || navigator.language || "zh-CN");
  applyLocaleToDom();

  document.querySelectorAll("[data-lang-select]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setLocale(btn.dataset.langSelect);
    });
  });
}
