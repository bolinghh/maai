import {
  cleanup,
  computed,
  effect,
  Image,
  keymap,
  safeArea,
  Scroll,
  signal,
  Text,
  View,
} from "nsh";
import type { GestureResponderEvent, ScrollRef, ViewStyle } from "nsh";
import { Input, Menu, MenuItem, MenuSeparator, Slider, Switch, TitleBar, Tooltip } from "nsh/base";
import { currentWindow, titleBar } from "nsh/desktop";
import { BackHandler } from "nsh/mobile";
import type {
  ActiveReaderSession,
  BookReaderOverride,
  BookRecord,
  BookmarkRecord,
  PageEnhancementOpts,
  ReaderSettings,
} from "./types";
import { callNative, coverUrlFor, pageUrlFor, thumbUrlFor } from "./types";
import {
  focusRingStyle,
  FONT_SANS,
  MOTION_HUD,
  MOTION_INTERACTIVE,
  TABULAR_NUMS,
  tooltipStyle,
  type ThemeTokens,
} from "./theme";
import { MaaiIcon, type IconName } from "./Icons";
import { WindowControls } from "./WindowControls";
import { tr } from "./i18n";
import { hapticSelection, hasDesktopApis, isMac, isMobile } from "./platform";

export interface ReaderViewProps {
  session: () => ActiveReaderSession;
  theme: () => ThemeTokens;
  readerSettings: () => ReaderSettings;
  bookOverrides: () => Record<string, BookReaderOverride>;
  initialStageW?: number;
  initialStageH?: number;
  onUpdateReaderSettings: (patch: Partial<ReaderSettings>) => void;
  onSetBookOverride: (bookId: string, override: BookReaderOverride | null) => void;
  onOpenSibling: (book: BookRecord, startAtEnd?: boolean) => void;
  onBack: () => void;
  onToast: (msg: string) => void;
}

const AUTO_SCROLL_SPEEDS = [0.5, 1.0, 1.5, 2.0, 3.0];
const HUD_IDLE_MS = 2500;
const WEBTOON_OVERSCAN = 2;
const WEBTOON_SLICE_THRESHOLD = 4096;
const WEBTOON_SLICE_TARGET_W = 1440;
const WEBTOON_SLICE_H = 2400;

interface ShortcutGroup {
  title: string;
  items: Array<{ keys: string; desc: string }>;
}

const getShortcutGroups = (): ShortcutGroup[] => [
  {
    title: tr("reader.shortcuts.nav"),
    items: [
      { keys: "← / →", desc: tr("reader.shortcuts.nav.arrows") },
      { keys: "Space", desc: tr("reader.shortcuts.nav.space") },
      { keys: "Home / End", desc: tr("reader.shortcuts.nav.homeEnd") },
      { keys: "J", desc: tr("reader.shortcuts.nav.jump") },
      { keys: "Esc", desc: tr("reader.shortcuts.nav.esc") },
    ],
  },
  {
    title: tr("reader.shortcuts.view"),
    items: [
      { keys: "D / W", desc: tr("reader.shortcuts.view.dw") },
      { keys: "+ / - / 0", desc: tr("reader.shortcuts.view.zoom") },
      {
        keys: isMac ? tr("reader.shortcuts.view.pinchKey") : tr("reader.shortcuts.view.ctrlWheelKey"),
        desc: tr("reader.shortcuts.view.ctrlWheel"),
      },
      { keys: tr("reader.shortcuts.view.dblClickKey"), desc: tr("reader.shortcuts.view.dblClick") },
      { keys: "R / I", desc: tr("reader.shortcuts.view.ri") },
    ],
  },
  {
    title: tr("reader.shortcuts.tools"),
    items: [
      { keys: "Z", desc: tr("reader.shortcuts.tools.z") },
      { keys: "B", desc: tr("reader.shortcuts.tools.b") },
      { keys: "M / T", desc: tr("reader.shortcuts.tools.mt") },
      { keys: "S", desc: tr("reader.shortcuts.tools.s") },
      { keys: "?", desc: tr("reader.shortcuts.tools.q") },
    ],
  },
];

export function ReaderView(props: ReaderViewProps) {
  const s = () => props.session();
  const t = () => props.theme();
  const rs = () => props.readerSettings();

  const initialOverride = props.bookOverrides()[s().bookId];
  const usePerBookSettings = signal(Boolean(initialOverride));

  const currentPage = signal(s().initialPage);
  const splitSubPage = signal<0 | 1>(0);
  const rtl = signal(
    initialOverride?.direction ? initialOverride.direction === "rtl" : s().rtl
  );
  const initialPortraitMobile =
    isMobile && (props.initialStageW ?? 390) < (props.initialStageH ?? 844);
  const doublePage = signal(
    initialOverride?.doublePage ?? (initialPortraitMobile ? false : rs().defaultDoublePage)
  );
  const webtoon = signal(
    (initialOverride?.readMode ?? rs().defaultReadMode) === "webtoon"
  );
  const spreadOffset = signal(s().book?.spreadOffset ?? 0);
  const autoSpread = signal(s().book?.autoSpread ?? true);

  const fitMode = signal<0 | 1 | 2>(initialOverride?.fitMode ?? 0); // 0=适应高度, 1=适应宽度, 2=原始尺寸
  const rotation = signal(0);
  const zoom = signal(1.0);
  const panX = signal(0);
  const panY = signal(0);

  // Visual, layout & enhancement settings (scoped to per-book override when `usePerBookSettings` is ON)
  const brightness = signal(100 + (initialOverride?.brightness ?? rs().brightness));
  const contrast = signal(initialOverride?.contrast ?? rs().contrast);
  const warm = signal(initialOverride?.warmth ?? rs().warmth);
  const nightDim = signal(initialOverride?.nightDim ?? rs().nightDim ?? 0);
  const invert = signal(initialOverride?.invert ?? rs().invert);
  const sharpen = signal(initialOverride?.sharpen ?? rs().sharpen);
  const sharpenStrength = signal(rs().sharpenStrength);
  const sharpenRadius = signal(rs().sharpenRadius);
  const sharpenThreshold = signal(rs().sharpenThreshold);
  const autoCrop = signal(initialOverride?.autoCrop ?? rs().autoCrop);
  const loupeZoom = signal(rs().loupeZoom);
  const splitSpread = signal(initialOverride?.splitSpread ?? rs().splitSpread ?? false);
  const seamlessChapter = signal(rs().seamlessChapter ?? true);
  const webtoonWidthPct = signal(initialOverride?.webtoonWidthPct ?? rs().webtoonWidthPct ?? 85);

  // Runtime-measured page aspect ratios + true original pixel dimensions (from header probes)
  const loadedRatios = signal<Record<number, number>>({});
  const probedOrigDims = signal<Record<number, { w: number; h: number }>>({});

  // Webtoon auto-scroll + scroll tracking + offset restoration
  let webtoonScrollRef: ScrollRef | undefined;
  let webtoonRestoredFor = "";
  const autoScrollOn = signal(false);
  const autoScrollSpeed = signal(rs().autoScrollSpeed || 1.0);
  const webtoonScrollY = signal(0);
  const webtoonMaxY = signal(0);

  // Zero-flicker atomic double-buffered spread swap & scroll-direction pre-decode state
  const prevPrimaryUrl = signal<string | null>(null);
  const prevSecondaryUrl = signal<string | null>(null);
  const prevSpreadSizes = signal<{ w1: number; w2: number; h: number } | null>(null);
  const activePrimaryLoadedUrl = signal("");
  const activeSecondaryLoadedUrl = signal("");
  const activeLoadFailed = signal(false);
  const hasShownFirstPage = signal(false);
  const lastTurnDir = signal<1 | -1>(1);
  const predecodePage = signal(s().initialPage);
  const probedChunks = new Set<number>();
  let wheelDeltaAccum = 0;
  let lastWheelTs = 0;

  // HUD, Idle Auto-Hide & Drawers
  const hudVisible = signal(true);
  const hudLocked = signal(false);
  const hudHovered = signal(false);
  const drawer = signal<"none" | "settings" | "thumbs" | "bookmarks">("none");
  const thumbLimit = signal(60);
  const bookmarks = signal<BookmarkRecord[]>(s().bookmarks);
  const bmNote = signal("");
  const jumpOpen = signal(false);
  const jumpInput = signal("");
  const shortcutsOpen = signal(false);
  const endBannerDismissed = signal(false);

  // Bottom scrubber drag + hover thumbnail preview
  const scrubTrackW = signal(520);
  const scrubbing = signal(false);
  const scrubHoverPage = signal<number | null>(null);
  const scrubHoverX = signal(0);

  // Hover Loupe Magnifier (Z key) + Pointer state
  const loupeOn = signal(false);
  const mouseX = signal(0);
  const mouseY = signal(0);
  const stageW = signal(props.initialStageW && props.initialStageW > 100 ? props.initialStageW : 1280);
  const stageH = signal(props.initialStageH && props.initialStageH > 100 ? props.initialStageH : 800);
  const dragging = signal(false);
  const dragMoved = signal(false);
  const lastDragX = signal(0);
  const lastDragY = signal(0);

  // Double-click detection on stage
  let lastClickTs = 0;
  let lastClickX = 0;
  let lastClickY = 0;

  // Interactive hover flags
  const pagePillHovered = signal(false);
  const chapterTriggerHovered = signal(false);
  const zoomPillHovered = signal(false);
  const resetBtnHovered = signal(false);

  // Boundary overscroll state for seamless next/prev chapter switch
  let lastOverscrollDir: "next" | "prev" | null = null;
  let lastOverscrollTs = 0;
  let chapterSwitching = false;
  let chapterEnteredAt = Date.now();
  let suppressSettingsPersist = false;

  const buildCurrentBookOverride = (): BookReaderOverride => ({
    readMode: webtoon() ? "webtoon" : "paged",
    doublePage: doublePage(),
    direction: rtl() ? "rtl" : "ltr",
    fitMode: fitMode(),
    splitSpread: splitSpread(),
    webtoonWidthPct: webtoonWidthPct(),
    nightDim: nightDim(),
    brightness: brightness() - 100,
    contrast: contrast(),
    warmth: warm(),
    invert: invert(),
    sharpen: sharpen(),
    autoCrop: autoCrop(),
  });

  const applyEffectiveSettingsFor = (bookId: string, defaultRtl: boolean) => {
    const g = rs();
    const ov = props.bookOverrides()[bookId];
    suppressSettingsPersist = true;
    usePerBookSettings.set(Boolean(ov));
    webtoon.set((ov?.readMode ?? g.defaultReadMode) === "webtoon");
    doublePage.set(ov?.doublePage ?? g.defaultDoublePage);
    rtl.set(ov?.direction ? ov.direction === "rtl" : defaultRtl);
    fitMode.set(ov?.fitMode ?? 0);
    splitSpread.set(ov?.splitSpread ?? g.splitSpread ?? false);
    webtoonWidthPct.set(ov?.webtoonWidthPct ?? g.webtoonWidthPct ?? 85);
    nightDim.set(ov?.nightDim ?? g.nightDim ?? 0);
    brightness.set(100 + (ov?.brightness ?? g.brightness));
    contrast.set(ov?.contrast ?? g.contrast);
    warm.set(ov?.warmth ?? g.warmth);
    invert.set(ov?.invert ?? g.invert);
    sharpen.set(ov?.sharpen ?? g.sharpen);
    autoCrop.set(ov?.autoCrop ?? g.autoCrop);
    setTimeout(() => {
      suppressSettingsPersist = false;
    }, 50);
  };

  const hudShown = computed(
    () => hudVisible() || hudLocked() || hudHovered() || jumpOpen() || drawer() !== "none"
  );

  // Idle auto-hide timer for HUD (2.5s of stillness fades controls cleanly)
  let hudIdleTimer: number | undefined;
  const scheduleHudHide = () => {
    clearTimeout(hudIdleTimer);
    if (hudLocked() || hudHovered() || drawer() !== "none" || jumpOpen() || shortcutsOpen() || scrubbing()) {
      return;
    }
    hudIdleTimer = setTimeout(() => {
      if (!hudLocked() && !hudHovered() && drawer() === "none" && !jumpOpen() && !shortcutsOpen() && !scrubbing()) {
        hudVisible.set(false);
      }
    }, HUD_IDLE_MS);
  };
  const wakeHud = () => {
    if (!hudVisible()) hudVisible.set(true);
    scheduleHudHide();
  };
  effect(() => {
    // Re-evaluate idle hide whenever lock/hover/drawer changes
    const busy = hudLocked() || hudHovered() || drawer() !== "none" || jumpOpen() || shortcutsOpen() || scrubbing();
    if (busy) {
      clearTimeout(hudIdleTimer);
    } else if (hudVisible()) {
      scheduleHudHide();
    }
  });
  cleanup(() => clearTimeout(hudIdleTimer));

  // Reset per-book state whenever the active session switches to another chapter
  let lastSessionId = s().bookId;
  effect(() => {
    const sess = s();
    if (sess.bookId !== lastSessionId) {
      lastSessionId = sess.bookId;
      chapterSwitching = false;
      chapterEnteredAt = Date.now();
      lastOverscrollDir = null;
      webtoonRestoredFor = "";
      probedChunks.clear();
      queueMicrotask(() => {
        currentPage.set(sess.initialPage);
        splitSubPage.set(0);
        predecodePage.set(sess.initialPage);
        lastTurnDir.set(1);
        applyEffectiveSettingsFor(sess.bookId, sess.rtl);
        spreadOffset.set(sess.book?.spreadOffset ?? 0);
        autoSpread.set(sess.book?.autoSpread ?? true);
        bookmarks.set(sess.bookmarks);
        loadedRatios.set({});
        probedOrigDims.set({});
        panX.set(0);
        panY.set(0);
        endBannerDismissed.set(false);
        prevPrimaryUrl.set(null);
        prevSecondaryUrl.set(null);
        prevSpreadSizes.set(null);
        activePrimaryLoadedUrl.set("");
        activeSecondaryLoadedUrl.set("");
        activeLoadFailed.set(false);
        hasShownFirstPage.set(false);
        webtoonScrollY.set(sess.initialScrollOffset ?? 0);
        thumbLimit.set(Math.max(60, sess.initialPage + 24));
        webtoonScrollRef?.scrollTo({ y: sess.initialScrollOffset ?? 0, animated: false });
        setTimeout(() => {
          void callNative("release_reader_memory", { keepBookId: sess.bookId }).catch(() => {});
        }, 150);
      });
    }
  });

  // Restore saved Webtoon scrollOffset cleanly on enter
  let restoreScrollTimer: number | undefined;
  effect(() => {
    if (!webtoon()) return;
    const sess = s();
    const targetY = sess.initialScrollOffset ?? 0;
    if (targetY > 10 && webtoonRestoredFor !== sess.bookId) {
      webtoonRestoredFor = sess.bookId;
      clearTimeout(restoreScrollTimer);
      restoreScrollTimer = setTimeout(() => {
        webtoonScrollY.set(targetY);
        webtoonScrollRef?.scrollTo({ y: targetY, animated: false });
      }, 48);
    }
  });
  cleanup(() => clearTimeout(restoreScrollTimer));

  // Ensure thumbnail window covers current page whenever thumbnails drawer opens
  effect(() => {
    if (drawer() === "thumbs") {
      const needed = Math.max(60, currentPage() + 24);
      if (thumbLimit() < needed) thumbLimit.set(needed);
    }
  });

  // Persist reader settings (either scoped to per-book override or global defaults, debounced)
  let settingsTimer: number | undefined;
  let settingsHydrated = false;
  effect(() => {
    const perBook = usePerBookSettings();
    const bookId = s().bookId;
    const hasLocalBook = Boolean(s().book);
    const curOverride = buildCurrentBookOverride();
    const globalAlwaysPatch: Partial<ReaderSettings> = {
      sharpenStrength: sharpenStrength(),
      sharpenRadius: sharpenRadius(),
      sharpenThreshold: sharpenThreshold(),
      loupeZoom: loupeZoom(),
      autoScrollSpeed: autoScrollSpeed(),
      seamlessChapter: seamlessChapter(),
    };
    const fullGlobalPatch: Partial<ReaderSettings> = {
      ...globalAlwaysPatch,
      brightness: curOverride.brightness,
      contrast: curOverride.contrast,
      warmth: curOverride.warmth,
      nightDim: curOverride.nightDim,
      invert: curOverride.invert,
      sharpen: curOverride.sharpen,
      autoCrop: curOverride.autoCrop,
      defaultReadMode: curOverride.readMode,
      defaultDoublePage: curOverride.doublePage,
      splitSpread: curOverride.splitSpread,
      webtoonWidthPct: curOverride.webtoonWidthPct,
    };
    if (!settingsHydrated) {
      settingsHydrated = true;
      return;
    }
    if (suppressSettingsPersist) return;
    clearTimeout(settingsTimer);
    settingsTimer = setTimeout(() => {
      if (perBook && hasLocalBook) {
        props.onSetBookOverride(bookId, curOverride);
        props.onUpdateReaderSettings(globalAlwaysPatch);
      } else {
        props.onUpdateReaderSettings(fullGlobalPatch);
      }
    }, 360);
  });
  cleanup(() => clearTimeout(settingsTimer));

  // Webtoon auto-scroll loop (~60fps)
  let autoScrollInterval: number | undefined;
  effect(() => {
    clearInterval(autoScrollInterval);
    if (!autoScrollOn() || !webtoon()) return;
    autoScrollInterval = setInterval(() => {
      const speed = autoScrollSpeed();
      const maxY = webtoonMaxY();
      const nextY = webtoonScrollY() + 2.6 * speed;
      if (maxY > 40 && nextY >= maxY - 4) {
        const nxt = nextChapter();
        if (nxt && seamlessChapter()) {
          if (!chapterSwitching) {
            chapterSwitching = true;
            props.onToast(tr("reader.switchNext", { title: nxt.title }));
            props.onOpenSibling(nxt, false);
          }
          return;
        }
        autoScrollOn.set(false);
        if (nxt) {
          props.onToast(tr("reader.webtoonBottomHint", { title: nxt.title }));
        }
        return;
      }
      webtoonScrollY.set(nextY);
      webtoonScrollRef?.scrollTo({ y: nextY, animated: false });
    }, 16);
  });
  cleanup(() => clearInterval(autoScrollInterval));

  const totalPages = computed(() => Math.max(1, s().pageCount));

  const siblings = computed(() => s().siblings ?? []);
  const currentSiblingIdx = computed(() => siblings().findIndex((b) => b.id === s().bookId));
  const prevChapter = computed(() => {
    const idx = currentSiblingIdx();
    return idx > 0 ? siblings()[idx - 1]! : null;
  });
  const nextChapter = computed(() => {
    const idx = currentSiblingIdx();
    return idx >= 0 && idx + 1 < siblings().length ? siblings()[idx + 1]! : null;
  });

  // Infer this volume's typical single-page aspect ratio (median of known pages) so unprobed pages never jump from 0.707
  const bookDefaultAspect = computed(() => {
    const samples: number[] = [];
    const pages = s().pages;
    for (let i = 0; i < pages.length && samples.length < 32; i++) {
      const p = pages[i];
      if (p && p.width && p.height && p.height > 0) {
        const r = p.width / p.height;
        if (r >= 0.45 && r <= 1.15) samples.push(r);
      }
    }
    const measured = loadedRatios();
    for (const key in measured) {
      if (samples.length >= 32) break;
      const r = measured[key as unknown as number];
      if (r && r >= 0.45 && r <= 1.15) samples.push(r);
    }
    if (samples.length === 0) return 0.707;
    samples.sort((a, b) => a - b);
    return samples[samples.length >> 1]!;
  });

  const pageAspect = (idx: number): number => {
    const p = s().pages[idx];
    if (p && p.width && p.height && p.height > 0) return p.width / p.height;
    const measured = loadedRatios()[idx];
    if (measured && measured > 0.1) return measured;
    return bookDefaultAspect();
  };

  const recordMeasuredSize = (idx: number, w: number, h: number) => {
    if (w > 10 && h > 10) {
      const r = w / h;
      const prev = loadedRatios()[idx];
      if (!prev || Math.abs(prev - r) > 0.01) {
        loadedRatios.set({ ...loadedRatios(), [idx]: r });
      }
    }
  };

  const isWideSpreadRatio = (idx: number) => pageAspect(idx) > 1.25;

  const isWidePage = (idx: number) => {
    if (!autoSpread()) return false;
    return isWideSpreadRatio(idx);
  };

  const isSplitCandidate = (idx: number) =>
    splitSpread() && !doublePage() && !webtoon() && isWideSpreadRatio(idx);

  const splitHalfFor = (sub: 0 | 1): "left" | "right" =>
    rtl() ? (sub === 0 ? "right" : "left") : sub === 0 ? "left" : "right";

  const spreadSizesFor = (idx: number) => {
    const r1 = pageAspect(idx);
    const r2 = pageAspect(idx + 1);
    const availH = Math.max(200, stageH() - 16);
    const availW = Math.max(200, stageW() - 24);
    const h = Math.min(availH, availW / Math.max(0.2, r1 + r2));
    return {
      w1: Math.max(80, Math.round(h * r1)),
      w2: Math.max(80, Math.round(h * r2)),
      h: Math.max(120, Math.round(h)),
    };
  };

  const activeSpreadSizes = computed(() => spreadSizesFor(currentPage()));

  const showingDouble = computed(() => {
    if (!doublePage() || webtoon()) return false;
    const idx = currentPage();
    if (spreadOffset() === 1 && idx === 0) return false;
    if (idx + 1 >= totalPages()) return false;
    return !isWidePage(idx) && !isWidePage(idx + 1);
  });

  const atLastPage = computed(() => {
    const cur = currentPage();
    if (isSplitCandidate(cur) && splitSubPage() === 0) return false;
    const step = showingDouble() ? 2 : 1;
    return cur + step >= totalPages();
  });

  const isBookmarked = computed(() => bookmarks().some((b) => b.page === currentPage()));

  const getOrigDims = (idx: number): { w: number; h: number } | null => {
    const p = s().pages[idx];
    if (p && p.width && p.height && p.height > 0) return { w: p.width, h: p.height };
    const probed = probedOrigDims()[idx];
    if (probed && probed.w > 0 && probed.h > 0) return probed;
    return null;
  };

  const isHeavyPage = (idx: number): boolean => {
    const d = getOrigDims(idx);
    if (d && d.w * d.h > 6_000_000) return true;
    const p = s().pages[idx];
    if (p && p.size > 4_000_000) return true;
    return false;
  };

  const isHeavyBook = computed(() => {
    if (s().book?.format.toLowerCase() === "pdf") return true;
    const cur = currentPage();
    return isHeavyPage(cur) || isHeavyPage(cur + 1);
  });

  // Use smart viewport-sized JPEG delivery during normal reading (0ms pass-through for normal pages,
  // 10-20x faster & lower RAM for huge 4K-8K PNG/scans); switch to full original when zooming or using Loupe.
  const wantsOriginalRes = computed(() => zoom() > 1.35 || fitMode() === 2 || loupeOn());

  const enhanceOpts = computed<PageEnhancementOpts>(() => {
    const base: PageEnhancementOpts = {
      autoCrop: autoCrop(),
      sharpen: sharpen(),
      sharpenStrength: sharpenStrength(),
      sharpenRadius: sharpenRadius(),
      sharpenThreshold: sharpenThreshold(),
    };
    if (wantsOriginalRes()) return base;
    if (isMobile) {
      if (webtoon()) return { ...base, smart: true, maxWidth: 1080, maxHeight: 6144 };
      if (doublePage()) return { ...base, smart: true, maxWidth: 1100, maxHeight: 1800 };
      return { ...base, smart: true, maxWidth: 1440, maxHeight: 2200 };
    }
    if (webtoon()) return { ...base, smart: true, maxWidth: WEBTOON_SLICE_TARGET_W, maxHeight: 8192 };
    if (doublePage()) return { ...base, smart: true, maxWidth: 1600, maxHeight: 2400 };
    return { ...base, smart: true, maxWidth: 2200, maxHeight: 2800 };
  });

  const pageUrl = (idx: number, sliceIndex?: number, splitHalf?: "left" | "right") => {
    const base = enhanceOpts();
    const opts =
      sliceIndex !== undefined && sliceIndex >= 0
        ? { ...base, smart: true, maxWidth: WEBTOON_SLICE_TARGET_W, slice: sliceIndex, sliceH: WEBTOON_SLICE_H }
        : splitHalf
        ? { ...base, half: splitHalf }
        : base.smart && doublePage() && !webtoon() && isWidePage(idx)
        ? { ...base, maxWidth: 2400, maxHeight: 2400 }
        : base;
    return pageUrlFor(s().baseUrl, s().bookId, idx, s().token, opts, s().remoteSessionId);
  };

  const thumbUrl = (idx: number) =>
    thumbUrlFor(s().baseUrl, s().bookId, idx, s().token, s().remoteSessionId);

  const activeSplitHalf = computed<"left" | "right" | undefined>(() =>
    isSplitCandidate(currentPage()) ? splitHalfFor(splitSubPage()) : undefined
  );
  const primaryUrl = computed(() => pageUrl(currentPage(), undefined, activeSplitHalf()));
  const secondaryUrl = computed(() => (showingDouble() ? pageUrl(currentPage() + 1) : null));
  // Both pages of a spread must finish loading before atomic swap clears the previous spread backdrop
  const activeSpreadReady = computed(() => {
    const pReady = activePrimaryLoadedUrl() === primaryUrl();
    const sec = secondaryUrl();
    if (!sec) return pReady;
    return pReady && activeSecondaryLoadedUrl() === sec;
  });
  const maybeCommitSpread = () => {
    if (activeSpreadReady()) {
      if (!hasShownFirstPage()) hasShownFirstPage.set(true);
      if (prevPrimaryUrl()) {
        prevPrimaryUrl.set(null);
        prevSecondaryUrl.set(null);
        prevSpreadSizes.set(null);
      }
    }
  };
  // Instant 0ms cover preview on page 0 when the shelf cover was auto-generated from page 0
  const instantCoverPlaceholder = computed(() => {
    const sess = s();
    const b = sess.book;
    if (!b || currentPage() !== 0) return undefined;
    if (autoCrop() || sharpen()) return undefined;
    if (!b.coverId || b.coverId.startsWith("auto-")) {
      return coverUrlFor(sess.baseUrl, b);
    }
    return undefined;
  });

  // Hidden pixel pre-decode items: forces NSH WIC decode into L4 cache at exact display size bucket.
  // Normal books pre-decode 2 spreads ahead (4 pages); heavy/huge-scan books throttle to 1 spread (1-2 pages)
  // so huge images never spike RAM or compete with the visible spread.
  const predecodeItems = computed(() => {
    if (webtoon() || !hasShownFirstPage()) return [] as Array<{ index: number; url: string; w: number; h: number; isSplit?: boolean }>;
    const sess = s();
    const total = sess.pageCount;
    const base = predecodePage();
    const cur = currentPage();
    const isDouble = doublePage();
    const heavy = isHeavyBook() || isMobile;
    const dir = lastTurnDir();
    const candidates: number[] = isDouble
      ? heavy
        ? dir === 1
          ? [base + 2, base + 3]
          : [base - 1, base - 2]
        : dir === 1
        ? [base + 2, base + 3, base + 4, base + 5]
        : [base - 1, base - 2, base - 3, base - 4]
      : heavy
      ? dir === 1
        ? [base + 1]
        : [base - 1]
      : dir === 1
      ? [base + 1, base + 2, base + 3, base - 1]
      : [base - 1, base - 2, base - 3, base + 1];

    const seen = new Set<number>([cur]);
    if (showingDouble()) seen.add(cur + 1);
    const out: Array<{ index: number; url: string; w: number; h: number; isSplit?: boolean }> = [];
    const singleW = fitMode() === 1 ? stageW() : stageW() - 16;
    const singleH = fitMode() === 1 ? Math.round(stageW() * 1.42) : stageH() - 16;

    // When viewing the first half of a split landscape spread, pre-decode the second half immediately!
    if (isSplitCandidate(cur) && splitSubPage() === 0) {
      out.push({
        index: cur,
        url: pageUrl(cur, undefined, splitHalfFor(1)),
        w: singleW,
        h: singleH,
        isSplit: true,
      });
    }

    for (const idx of candidates) {
      if (idx < 0 || idx >= total || seen.has(idx)) continue;
      seen.add(idx);
      let w = singleW;
      let h = singleH;
      if (isDouble && !isWidePage(idx)) {
        const pairStart = idx % 2 === cur % 2 ? idx : Math.max(0, idx - 1);
        const sz = spreadSizesFor(pairStart);
        w = idx === pairStart ? sz.w1 : sz.w2;
        h = sz.h;
      }
      const preHalf = isSplitCandidate(idx) ? splitHalfFor(dir === 1 ? 0 : 1) : undefined;
      out.push({
        index: idx,
        url: pageUrl(idx, undefined, preHalf),
        w,
        h,
        isSplit: Boolean(preHalf),
      });
    }
    return out;
  });

  // Windowed Webtoon Layout with automatic vertical slicing for ultra-tall stitched strips (origH > 4096px)
  // AND optional horizontal spread splitting (stacks right-then-left for RTL, left-then-right for LTR).
  interface WebtoonSegment {
    key: string;
    pageIndex: number;
    sliceIndex: number;
    splitHalf?: "left" | "right";
    height: number;
    offset: number;
    marginBottom: number;
  }
  const webtoonTargetW = computed(() => {
    const baseW = Math.max(320, Math.round((stageW() - 32) * (webtoonWidthPct() / 100)));
    return Math.min(stageW() - 16, Math.round(baseW * zoom()));
  });
  const webtoonLayout = computed(() => {
    const total = totalPages();
    const w = webtoonTargetW();
    const pages = s().pages;
    const origMap = probedOrigDims();
    const ratios = loadedRatios();
    const allowSlice = !wantsOriginalRes() && !autoCrop() && !sharpen();
    const doSplit = splitSpread();
    const isRtl = rtl();
    const gap = 4;
    const segments: WebtoonSegment[] = [];
    const pageOffsets: number[] = new Array(total);
    let y = 0;

    for (let i = 0; i < total; i++) {
      pageOffsets[i] = y;
      const m = pages[i];
      const orig =
        m && m.width && m.height && m.height > 0
          ? { w: m.width, h: m.height }
          : origMap[i] ?? null;

      if (allowSlice && orig && orig.h > WEBTOON_SLICE_THRESHOLD && orig.h > orig.w * 2.2) {
        const tileW = Math.min(orig.w, WEBTOON_SLICE_TARGET_W);
        const scaledH = Math.max(1, Math.round(orig.h * (tileW / orig.w)));
        const tileCount = Math.ceil(scaledH / WEBTOON_SLICE_H);
        for (let k = 0; k < tileCount; k++) {
          const tilePxH = Math.min(WEBTOON_SLICE_H, scaledH - k * WEBTOON_SLICE_H);
          const dispH = Math.max(32, Math.round((w * tilePxH) / tileW));
          const isLastTile = k === tileCount - 1;
          const mb = isLastTile ? gap : 0;
          segments.push({
            key: `p${i}-s${k}`,
            pageIndex: i,
            sliceIndex: k,
            height: dispH,
            offset: y,
            marginBottom: mb,
          });
          y += dispH + mb;
        }
      } else {
        const r =
          orig && orig.h > 0
            ? orig.w / orig.h
            : ratios[i] && ratios[i]! > 0.1
            ? ratios[i]!
            : bookDefaultAspect();

        if (doSplit && r > 1.25) {
          const halfRatio = Math.max(0.25, r / 2);
          const halfH = Math.max(120, Math.round(w / halfRatio));
          const order: Array<"left" | "right"> = isRtl ? ["right", "left"] : ["left", "right"];
          for (let k = 0; k < 2; k++) {
            const half = order[k]!;
            segments.push({
              key: `p${i}-h-${half}`,
              pageIndex: i,
              sliceIndex: -1,
              splitHalf: half,
              height: halfH,
              offset: y,
              marginBottom: gap,
            });
            y += halfH + gap;
          }
        } else {
          const h = Math.max(120, Math.round(w / r));
          segments.push({
            key: `p${i}`,
            pageIndex: i,
            sliceIndex: -1,
            height: h,
            offset: y,
            marginBottom: gap,
          });
          y += h + gap;
        }
      }
    }
    return { segments, pageOffsets, totalHeight: Math.max(0, y - gap) };
  });

  const webtoonWindow = computed(() => {
    const { segments, totalHeight } = webtoonLayout();
    const total = segments.length;
    if (total === 0) {
      return { items: [] as WebtoonSegment[], topSpacer: 0, bottomSpacer: 0 };
    }
    const scrollY = Math.max(0, webtoonScrollY() - 64);
    const viewH = Math.max(400, stageH());
    const minY = Math.max(0, scrollY - viewH);
    const maxY = scrollY + viewH * 2;

    // Binary search for first segment whose bottom >= minY
    let lo = 0;
    let hi = total - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const seg = segments[mid]!;
      if (seg.offset + seg.height + seg.marginBottom < minY) lo = mid + 1;
      else hi = mid;
    }
    const start = Math.max(0, lo - WEBTOON_OVERSCAN);
    let end = lo;
    while (end < total - 1 && segments[end]!.offset <= maxY) {
      end++;
    }
    end = Math.min(total - 1, end + WEBTOON_OVERSCAN);

    const items = segments.slice(start, end + 1);
    const topSpacer = start > 0 ? segments[start]!.offset : 0;
    const lastSeg = segments[end]!;
    const endBottom = lastSeg.offset + lastSeg.height + lastSeg.marginBottom;
    const bottomSpacer = Math.max(0, totalHeight - endBottom);
    return { items, topSpacer, bottomSpacer };
  });

  const snapshotBeforeTurn = () => {
    // Only overwrite the previous backdrop if the current spread has finished rendering;
    // during fast wheel bursts this keeps the last loaded spread pinned instead of flashing black!
    if (!activeSpreadReady()) return;
    const cur = primaryUrl();
    if (cur) prevPrimaryUrl.set(cur);
    prevSecondaryUrl.set(secondaryUrl());
    prevSpreadSizes.set(showingDouble() ? activeSpreadSizes() : null);
  };

  // Proactively probe page dimensions in 40-page chunks (header-only, microseconds) so double-page
  // spread widths, heavy-image detection, and tall-webtoon slicing are exact BEFORE scrolling onto them!
  effect(() => {
    const sess = s();
    const page = currentPage();
    if (!sess.book || (!webtoon() && !hasShownFirstPage())) return;
    const chunk = Math.floor(page / 40);
    const targets = [chunk, chunk + 1].filter((c) => c >= 0 && c * 40 < sess.pageCount && !probedChunks.has(c));
    if (targets.length === 0) return;
    const bookId = sess.bookId;
    for (const c of targets) {
      probedChunks.add(c);
      void callNative<Array<{ index: number; width: number; height: number }>>("probe_page_dims", {
        bookId,
        start: c * 40,
        count: 40,
      })
        .then((list) => {
          if (s().bookId !== bookId || !list || list.length === 0) return;
          const nextRatios = { ...loadedRatios() };
          const nextOrig = { ...probedOrigDims() };
          let ratiosChanged = false;
          let origChanged = false;
          for (const item of list) {
            if (item.width > 10 && item.height > 10) {
              const prevOrig = nextOrig[item.index];
              if (!prevOrig || prevOrig.w !== item.width || prevOrig.h !== item.height) {
                nextOrig[item.index] = { w: item.width, h: item.height };
                origChanged = true;
              }
              const r = item.width / item.height;
              if (!nextRatios[item.index] || Math.abs(nextRatios[item.index]! - r) > 0.01) {
                nextRatios[item.index] = r;
                ratiosChanged = true;
              }
            }
          }
          if (origChanged) probedOrigDims.set(nextOrig);
          if (ratiosChanged) loadedRatios.set(nextRatios);
        })
        .catch(() => {});
    }
  });

  // Debounced progress persistence
  let saveTimer: number | undefined;
  effect(() => {
    const page = currentPage();
    const sess = s();
    clearTimeout(saveTimer);
    if (sess.book) {
      saveTimer = setTimeout(() => {
        void callNative("update_progress", {
          bookId: sess.bookId,
          page,
          total: sess.pageCount,
          scrollOffset: webtoon() ? webtoonScrollY() : 0,
        }).catch(() => {});
      }, 260);
    }
  });
  cleanup(() => clearTimeout(saveTimer));

  // Sync pixel pre-decode anchor + Rust L2 raw prewarm (starts immediately after first page renders;
  // stays active during fast scrolling with a tiny 30ms settle so rapid wheel bursts stay ahead of the user!)
  let prefetchTimer: number | undefined;
  effect(() => {
    const page = currentPage();
    const sess = s();
    const opts = enhanceOpts();
    const isWebtoon = webtoon();
    const isDouble = doublePage();
    const dir = lastTurnDir();
    const firstReady = hasShownFirstPage();
    clearTimeout(prefetchTimer);

    if (!isWebtoon && !firstReady) {
      return;
    }

    const step = isDouble && !isWebtoon ? 2 : 1;
    const heavy = isHeavyBook();
    const countAhead = heavy ? (isDouble && !isWebtoon ? 2 : 2) : 6;
    const rawPrewarm: number[] = [];
    for (let k = 0; k < countAhead; k++) {
      const idx = dir === 1 ? page + step + k : page - 1 - k;
      if (idx >= 0 && idx < sess.pageCount) rawPrewarm.push(idx);
    }

    prefetchTimer = setTimeout(() => {
      if (predecodePage() !== page) predecodePage.set(page);
      if (rawPrewarm.length > 0 && (sess.book || sess.remoteSessionId)) {
        void callNative("prewarm_pages", {
          bookId: sess.book ? sess.bookId : "",
          remoteSessionId: sess.remoteSessionId,
          pages: rawPrewarm,
          maxWidth: opts.maxWidth ?? 0,
          maxHeight: opts.maxHeight ?? 0,
          smart: Boolean(opts.smart),
          webtoon: isWebtoon,
          autoCrop: opts.autoCrop,
          sharpen: opts.sharpen,
          sharpenStrength: opts.sharpenStrength,
          sharpenRadius: opts.sharpenRadius,
          sharpenThreshold: opts.sharpenThreshold,
        }).catch(() => {});
      }
    }, 30);
  });
  cleanup(() => clearTimeout(prefetchTimer));

  const persistBookLayout = (patch: {
    readDirection?: string;
    spreadOffset?: number;
    autoSpread?: boolean;
  }) => {
    const sess = s();
    if (!sess.book) return;
    void callNative("update_book_layout", {
      bookId: sess.bookId,
      ...patch,
    }).catch(() => {});
  };

  const triggerBoundaryChapterSwitch = (dir: "next" | "prev") => {
    if (chapterSwitching) return;
    const target = dir === "next" ? nextChapter() : prevChapter();
    if (!target) return;
    const now = Date.now();
    // Brief cooldown right after entering a chapter so wheel momentum never skips 2 chapters at once
    if (now - chapterEnteredAt < 500) return;
    if (seamlessChapter() || (lastOverscrollDir === dir && now - lastOverscrollTs < 1500)) {
      chapterSwitching = true;
      lastOverscrollDir = null;
      props.onToast(
        dir === "next"
          ? tr("reader.switchNext", { title: target.title })
          : tr("reader.switchPrev", { title: target.title })
      );
      props.onOpenSibling(target, dir === "prev");
    } else {
      lastOverscrollDir = dir;
      lastOverscrollTs = now;
      props.onToast(
        dir === "next"
          ? tr("reader.boundaryNext", { title: target.title })
          : tr("reader.boundaryPrev", { title: target.title })
      );
    }
  };

  const goTo = (target: number, targetSub: 0 | 1 = 0) => {
    const clamped = Math.max(0, Math.min(totalPages() - 1, target));
    if (clamped !== currentPage() || targetSub !== splitSubPage()) {
      const dir: 1 | -1 = clamped > currentPage() || (clamped === currentPage() && targetSub > splitSubPage()) ? 1 : -1;
      snapshotBeforeTurn();
      lastTurnDir.set(dir);
      activeLoadFailed.set(false);
      currentPage.set(clamped);
      splitSubPage.set(targetSub);
      panX.set(0);
      panY.set(0);
      lastOverscrollDir = null;
      if (webtoon()) {
        const y = webtoonLayout().pageOffsets[clamped] ?? 0;
        webtoonScrollY.set(y);
        webtoonScrollRef?.scrollTo({ y, animated: false });
      }
    }
  };

  const pageFromScrubX = (localX: number): number => {
    const raw = Math.max(0, Math.min(1, localX / Math.max(scrubTrackW(), 1)));
    const logical = rtl() && !webtoon() ? 1 - raw : raw;
    return Math.max(0, Math.min(totalPages() - 1, Math.round(logical * Math.max(1, totalPages() - 1))));
  };

  const scrubToX = (localX: number) => {
    const target = pageFromScrubX(localX);
    scrubHoverPage.set(target);
    scrubHoverX.set(localX);
    goTo(target);
  };

  // Cursor-centered zoom helper so zooming keeps the inspected detail pinned under the pointer
  const applyZoomAt = (nextZoom: number, pivotX: number, pivotY: number) => {
    const clamped = Math.max(0.4, Math.min(4.0, +nextZoom.toFixed(2)));
    const oldZoom = zoom();
    if (Math.abs(clamped - oldZoom) < 0.005) return;
    if (clamped <= 1.01) {
      zoom.set(clamped);
      panX.set(0);
      panY.set(0);
      return;
    }
    const dx = pivotX - stageW() / 2;
    const dy = pivotY - stageH() / 2;
    const ratio = clamped / Math.max(oldZoom, 0.1);
    zoom.set(clamped);
    panX.set(Math.round(dx - (dx - panX()) * ratio));
    panY.set(Math.round(dy - (dy - panY()) * ratio));
  };

  const nextPage = (allowChapterSwitch = false) => {
    const cur = currentPage();
    if (isSplitCandidate(cur) && splitSubPage() === 0) {
      goTo(cur, 1);
      return;
    }
    if (atLastPage()) {
      if (allowChapterSwitch) triggerBoundaryChapterSwitch("next");
      return;
    }
    const step = showingDouble() ? 2 : 1;
    goTo(cur + step, 0);
  };

  const prevPage = (allowChapterSwitch = false) => {
    const cur = currentPage();
    if (isSplitCandidate(cur) && splitSubPage() === 1) {
      goTo(cur, 0);
      return;
    }
    if (cur <= 0) {
      if (allowChapterSwitch) triggerBoundaryChapterSwitch("prev");
      return;
    }
    if (!doublePage() || webtoon()) {
      const dest = cur - 1;
      goTo(dest, isSplitCandidate(dest) ? 1 : 0);
      return;
    }
    if (spreadOffset() === 1 && cur === 1) {
      goTo(0, 0);
      return;
    }
    if (cur >= 2 && !isWidePage(cur - 1) && !isWidePage(cur - 2)) {
      goTo(cur - 2, 0);
    } else {
      goTo(cur - 1, 0);
    }
  };

  const resetView = () => {
    zoom.set(1.0);
    panX.set(0);
    panY.set(0);
    brightness.set(100);
    contrast.set(100);
    warm.set(0);
    nightDim.set(0);
    invert.set(false);
    sharpen.set(false);
    sharpenStrength.set(1.0);
    sharpenRadius.set(1);
    sharpenThreshold.set(6);
    autoCrop.set(false);
    webtoonWidthPct.set(85);
    rotation.set(0);
    fitMode.set(0);
  };

  const toggleBookmark = async () => {
    const sess = s();
    if (!sess.book) {
      props.onToast(tr("reader.remoteNoBookmark"));
      return;
    }
    const cur = currentPage();
    const hit = bookmarks().find((b) => b.page === cur);
    if (hit) {
      const next = await callNative<BookmarkRecord[]>("delete_bookmark", {
        id: hit.id,
        bookId: sess.bookId,
      });
      bookmarks.set(next);
      props.onToast(tr("reader.bmRemoved", { page: cur + 1 }));
    } else {
      const next = await callNative<BookmarkRecord[]>("put_bookmark", {
        bookId: sess.bookId,
        page: cur,
        label: tr("common.pageNumber", { page: cur + 1 }),
      });
      bookmarks.set(next);
      props.onToast(tr("reader.bmAdded", { page: cur + 1 }));
    }
  };

  const setCurrentAsCover = async () => {
    const sess = s();
    if (!sess.book) {
      props.onToast(tr("reader.remoteNoCover"));
      return;
    }
    try {
      await callNative("set_cover_from_page", {
        bookId: sess.bookId,
        page: currentPage(),
      });
      props.onToast(tr("reader.coverSet", { page: currentPage() + 1 }));
    } catch (err) {
      props.onToast(tr("reader.coverSetFailed", { err: String(err) }));
    }
  };

  const addNoteBookmark = async () => {
    const sess = s();
    if (!sess.book) return;
    const note = bmNote().trim() || tr("common.pageNumber", { page: currentPage() + 1 });
    const next = await callNative<BookmarkRecord[]>("put_bookmark", {
      bookId: sess.bookId,
      page: currentPage(),
      label: note,
    });
    bookmarks.set(next);
    bmNote.set("");
  };

  const cycleAutoScrollSpeed = () => {
    const idx = AUTO_SCROLL_SPEEDS.findIndex((v) => Math.abs(v - autoScrollSpeed()) < 0.05);
    const next = AUTO_SCROLL_SPEEDS[(idx + 1) % AUTO_SCROLL_SPEEDS.length]!;
    autoScrollSpeed.set(next);
    props.onToast(tr("reader.autoScrollSpeed", { speed: next.toFixed(1) }));
  };

  // Capture WindowRef during render (NSH forbids calling currentWindow() inside event handlers)
  const activeWin = hasDesktopApis ? currentWindow() : null;

  // Global keyboard shortcuts (note: F11 is natively reserved by NSH to toggle fullscreen)
  const unbinds = [
    keymap.bind("right", () => (rtl() ? prevPage(true) : nextPage(true)), { when: "notEditing", overFocused: "pointer" }),
    keymap.bind("left", () => (rtl() ? nextPage(true) : prevPage(true)), { when: "notEditing", overFocused: "pointer" }),
    keymap.bind(
      "space",
      () => {
        if (webtoon()) autoScrollOn.set(!autoScrollOn());
        else nextPage(true);
      },
      { when: "notEditing", overFocused: "pointer" }
    ),
    keymap.bind("home", () => goTo(0), { when: "notEditing" }),
    keymap.bind("end", () => goTo(totalPages() - 1), { when: "notEditing" }),
    keymap.bind("escape", () => {
      if (shortcutsOpen()) shortcutsOpen.set(false);
      else if (jumpOpen()) jumpOpen.set(false);
      else if (drawer() !== "none") drawer.set("none");
      else if (loupeOn()) loupeOn.set(false);
      else if (autoScrollOn()) autoScrollOn.set(false);
      else props.onBack();
    }),
    keymap.bind("z", () => loupeOn.set(!loupeOn()), { when: "notEditing" }),
    keymap.bind("d", () => doublePage.set(!doublePage()), { when: "notEditing" }),
    keymap.bind(
      "w",
      () => {
        const next = !webtoon();
        webtoon.set(next);
        if (!next) autoScrollOn.set(false);
      },
      { when: "notEditing" }
    ),
    keymap.bind("r", () => rotation.set((rotation() + 90) % 360), { when: "notEditing" }),
    keymap.bind(
      "i",
      () => {
        const next = !invert();
        invert.set(next);
        props.onToast(next ? tr("reader.invertOn") : tr("reader.invertOff"));
      },
      { when: "notEditing" }
    ),
    keymap.bind("0", () => resetView(), { when: "notEditing" }),
    keymap.bind("=", () => applyZoomAt(zoom() + 0.2, stageW() / 2, stageH() / 2), { when: "notEditing" }),
    keymap.bind("-", () => applyZoomAt(zoom() - 0.2, stageW() / 2, stageH() / 2), { when: "notEditing" }),
    keymap.bind("s", () => drawer.set(drawer() === "settings" ? "none" : "settings"), { when: "notEditing" }),
    keymap.bind("m", () => drawer.set(drawer() === "thumbs" ? "none" : "thumbs"), { when: "notEditing" }),
    keymap.bind("t", () => drawer.set(drawer() === "thumbs" ? "none" : "thumbs"), { when: "notEditing" }),
    keymap.bind("b", () => void toggleBookmark(), { when: "notEditing" }),
    keymap.bind(
      "j",
      () => {
        jumpInput.set(`${currentPage() + 1}`);
        jumpOpen.set(!jumpOpen());
        if (jumpOpen()) wakeHud();
      },
      { when: "notEditing" }
    ),
    keymap.bind("shift+/", () => shortcutsOpen.set(!shortcutsOpen()), { when: "notEditing" }),
    ...(activeWin
      ? [
          keymap.bind(
            "f",
            () => {
              const isFull = activeWin.state()?.mode === "fullScreen";
              activeWin.setMode(isFull ? "normal" : "fullScreen");
            },
            { when: "notEditing" }
          ),
        ]
      : []),
  ];
  cleanup(() => unbinds.forEach((u) => u()));

  // Android system back button inside Reader: dismiss overlays first, then return to library
  const unsubReaderBack = BackHandler.on("press", () => {
    if (shortcutsOpen()) {
      shortcutsOpen.set(false);
      return true;
    }
    if (jumpOpen()) {
      jumpOpen.set(false);
      return true;
    }
    if (drawer() !== "none") {
      drawer.set("none");
      return true;
    }
    if (loupeOn()) {
      loupeOn.set(false);
      return true;
    }
    if (autoScrollOn()) {
      autoScrollOn.set(false);
      return true;
    }
    props.onBack();
    return true;
  });
  cleanup(unsubReaderBack);

  // Touch gesture state (Android / touchscreens: pinch-to-zoom, zoomed pan, horizontal swipe page-turn)
  let touchMode: "none" | "single" | "pinch" = "none";
  let touchStartX = 0;
  let touchStartY = 0;
  let touchLastX = 0;
  let touchLastY = 0;
  let touchStartTs = 0;
  let pinchStartDist = 0;
  let pinchStartZoom = 1;
  let suppressNextPressUntil = 0;

  const onStageTouchStart = (e: GestureResponderEvent) => {
    if (!isMobile || drawer() !== "none" || shortcutsOpen() || jumpOpen()) return;
    const touches = e.touches ?? [];
    if (touches.length >= 2) {
      const a = touches[0]!;
      const b = touches[1]!;
      touchMode = "pinch";
      pinchStartDist = Math.max(12, Math.hypot(b.pageX - a.pageX, b.pageY - a.pageY));
      pinchStartZoom = zoom();
      suppressNextPressUntil = Date.now() + 400;
    } else if (touches.length === 1) {
      const pt = touches[0]!;
      touchMode = "single";
      touchStartX = pt.pageX;
      touchStartY = pt.pageY;
      touchLastX = pt.pageX;
      touchLastY = pt.pageY;
      touchStartTs = Date.now();
    }
  };

  const onStageTouchMove = (e: GestureResponderEvent) => {
    if (!isMobile || drawer() !== "none" || shortcutsOpen() || jumpOpen()) return;
    const touches = e.touches ?? [];
    if (touches.length >= 2) {
      const a = touches[0]!;
      const b = touches[1]!;
      const dist = Math.max(12, Math.hypot(b.pageX - a.pageX, b.pageY - a.pageY));
      const midX = (a.pageX + b.pageX) / 2;
      const midY = (a.pageY + b.pageY) / 2;
      if (touchMode !== "pinch" || pinchStartDist <= 0) {
        touchMode = "pinch";
        pinchStartDist = dist;
        pinchStartZoom = zoom();
      } else {
        const target = Math.max(0.85, Math.min(4.0, pinchStartZoom * (dist / pinchStartDist)));
        applyZoomAt(target, midX, midY);
      }
      suppressNextPressUntil = Date.now() + 400;
      return;
    }
    if (touchMode === "single" && touches.length === 1 && zoom() > 1.02) {
      const pt = touches[0]!;
      const dx = pt.pageX - touchLastX;
      const dy = pt.pageY - touchLastY;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        touchLastX = pt.pageX;
        touchLastY = pt.pageY;
        const maxPanX = Math.max(0, (stageW() * (zoom() - 1)) / 2 + 80);
        const maxPanY = Math.max(0, (stageH() * (zoom() - 1)) / 2 + 80);
        panX.set(Math.max(-maxPanX, Math.min(maxPanX, panX() + dx)));
        panY.set(Math.max(-maxPanY, Math.min(maxPanY, panY() + dy)));
        suppressNextPressUntil = Date.now() + 300;
      }
    }
  };

  const onStageTouchEnd = (e: GestureResponderEvent) => {
    if (!isMobile) return;
    const remaining = e.touches?.length ?? 0;
    if (touchMode === "pinch") {
      if (remaining < 2) {
        touchMode = "none";
        if (zoom() < 1.05) {
          resetView();
        }
        suppressNextPressUntil = Date.now() + 320;
      }
      return;
    }
    if (touchMode === "single" && remaining === 0) {
      touchMode = "none";
      if (!webtoon() && zoom() <= 1.02 && drawer() === "none" && !shortcutsOpen() && !jumpOpen()) {
        const endPt = e.changedTouches?.[0];
        const endX = endPt ? endPt.pageX : e.pageX;
        const endY = endPt ? endPt.pageY : e.pageY;
        const dx = endX - touchStartX;
        const dy = endY - touchStartY;
        const dt = Math.max(16, Date.now() - touchStartTs);
        const vx = Math.abs(dx) / dt;
        const isHorizontalSwipe =
          (Math.abs(dx) > 52 || (Math.abs(dx) > 26 && vx > 0.45)) &&
          Math.abs(dx) > Math.abs(dy) * 1.35;
        if (isHorizontalSwipe) {
          suppressNextPressUntil = Date.now() + 350;
          hapticSelection();
          if (dx > 0) {
            rtl() ? nextPage(true) : prevPage(true);
          } else {
            rtl() ? prevPage(true) : nextPage(true);
          }
        }
      }
    }
  };

  const onStageTouchCancel = () => {
    touchMode = "none";
  };

  const cssFilter = computed(() => {
    const parts: string[] = [];
    if (invert()) parts.push("invert(1)");
    if (brightness() !== 100) parts.push(`brightness(${brightness() / 100})`);
    if (contrast() !== 100) parts.push(`contrast(${contrast() / 100})`);
    if (warm() > 0) parts.push(`sepia(${(warm() / 100) * 0.45})`);
    return parts.length ? parts.join(" ") : undefined;
  });

  const fitLabel = computed(() =>
    fitMode() === 1 ? tr("reader.fit.width") : fitMode() === 2 ? tr("reader.fit.original") : tr("reader.fit.height")
  );

  const scrubPct = computed(() => {
    const tot = totalPages();
    if (tot <= 1) return 100;
    return Math.max(0, Math.min(100, (currentPage() / (tot - 1)) * 100));
  });

  const visibleThumbIndices = computed(() =>
    Array.from({ length: Math.min(totalPages(), thumbLimit()) }, (_, i) => i)
  );

  const formatLabel = computed(() => {
    const base = s().book?.format
      ? s().book!.format.toUpperCase()
      : s().remoteSessionId
      ? tr("reader.format.remote")
      : tr("reader.format.comic");
    const sibs = siblings();
    if (sibs.length > 1 && currentSiblingIdx() >= 0) {
      return tr("reader.format.chapterOf", { base, cur: currentSiblingIdx() + 1, total: sibs.length });
    }
    return base;
  });

  const darkMenuPopupStyle = (): ViewStyle => ({
    borderRadius: 12,
    backgroundColor: t().hudBg,
    backdropFilter: "blur(20px)",
    borderWidth: 1,
    borderColor: t().hudBorder,
    boxShadow: "0 14px 36px rgba(0,0,0,0.48)",
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 6,
    paddingRight: 6,
    minWidth: 224,
    maxHeight: 360,
  });

  const stageCursor = computed(() => {
    if (loupeOn() && !webtoon()) return "zoom-in" as const;
    if (zoom() > 1.01) return dragging() ? ("grabbing" as const) : ("grab" as const);
    return "default" as const;
  });

  // Start initial auto-hide timer on open
  scheduleHudHide();

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: t().stage,
        position: "relative",
        overflow: "hidden",
        cursor: stageCursor(),
      }}
      onLayout={(e) => {
        if (e.bounds.size.width > 100) stageW.set(e.bounds.size.width);
        if (e.bounds.size.height > 100) stageH.set(e.bounds.size.height);
      }}
      onMouseMove={(e) => {
        mouseX.set(e.position.x);
        mouseY.set(e.position.y);
        // Wake HUD cleanly when moving near top/bottom edges or moving while visible
        if (e.position.y < 64 || e.position.y > stageH() - 104) {
          wakeHud();
        } else if (hudVisible()) {
          scheduleHudHide();
        }
        if (dragging() && zoom() > 1.01) {
          const dx = e.position.x - lastDragX();
          const dy = e.position.y - lastDragY();
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
            dragMoved.set(true);
            lastDragX.set(e.position.x);
            lastDragY.set(e.position.y);
            panX.set(panX() + dx);
            panY.set(panY() + dy);
          }
        }
      }}
      onPressDown={(e) => {
        if (zoom() > 1.01) {
          dragging.set(true);
          dragMoved.set(false);
          lastDragX.set(e.position.x);
          lastDragY.set(e.position.y);
        }
      }}
      onPressUp={() => {
        dragging.set(false);
        scrubbing.set(false);
      }}
    >
      {/* Dedicated stage container isolates wheel, trackpad pinch, and touch gestures from drawers */}
      <View
        style={{ flex: 1, position: "relative", overflow: "hidden" }}
        onPinch={(e) => {
          if (drawer() !== "none" || shortcutsOpen() || jumpOpen()) return;
          applyZoomAt(zoom() * (1 + e.delta), e.position.x, e.position.y);
        }}
        onTouchStart={onStageTouchStart}
        onTouchMove={onStageTouchMove}
        onTouchEnd={onStageTouchEnd}
        onTouchCancel={onStageTouchCancel}
        onWheel={(e) => {
          if (drawer() !== "none" || shortcutsOpen() || jumpOpen()) return;
          const dy = e.delta.y;
          if (webtoon()) {
            if (e.modifiers.control) {
              applyZoomAt(zoom() + (dy < 0 ? 0.15 : -0.15), mouseX(), mouseY());
              return;
            }
            if (dy > 0 && webtoonMaxY() > 0 && webtoonScrollY() >= webtoonMaxY() - 28) {
              triggerBoundaryChapterSwitch("next");
            } else if (dy < 0 && webtoonScrollY() <= 14) {
              triggerBoundaryChapterSwitch("prev");
            }
            return;
          }
          if (e.modifiers.control || zoom() > 1.05) {
            const delta = dy < 0 ? 0.15 : -0.15;
            applyZoomAt(zoom() + delta, mouseX(), mouseY());
          } else if (e.deltaMode === "points") {
            // Smooth touchpad scroll: accumulate delta so subtle gestures flip cleanly 1 spread at a time
            const now = Date.now();
            if (now - lastWheelTs > 220) wheelDeltaAccum = 0;
            lastWheelTs = now;
            wheelDeltaAccum += dy;
            if (wheelDeltaAccum >= 36) {
              wheelDeltaAccum = 0;
              nextPage(true);
            } else if (wheelDeltaAccum <= -36) {
              wheelDeltaAccum = 0;
              prevPage(true);
            }
          } else if (dy > 0) {
            nextPage(true);
          } else if (dy < 0) {
            prevPage(true);
          }
        }}
      >
      {/* ==================== WEBTOON MODE (WINDOWED VIRTUALIZATION) ==================== */}
      <If when={webtoon()}>
        <Scroll
          ref={(r) => {
            webtoonScrollRef = r;
          }}
          scrollEventThrottle={40}
          onScroll={(e) => {
            const y = e.offset.y;
            const maxY = Math.max(0, e.contentSize.height - e.size.height);
            webtoonScrollY.set(y);
            webtoonMaxY.set(maxY);
            // Accurate page index lookup against cumulative segment layout offsets
            const { segments } = webtoonLayout();
            if (segments.length > 0) {
              const probeY = Math.max(0, y - 64 + stageH() * 0.35);
              let lo = 0;
              let hi = segments.length - 1;
              while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (segments[mid]!.offset <= probeY) lo = mid;
                else hi = mid - 1;
              }
              const hitPage = segments[lo]!.pageIndex;
              if (hitPage !== currentPage()) currentPage.set(hitPage);
            }
          }}
          style={{ flex: 1 }}
        >
          <View
            style={{
              alignItems: "center",
              paddingTop: 64,
              paddingBottom: 120,
              filter: cssFilter(),
            }}
            onPress={() => {
              if (!hudLocked()) {
                const next = !hudVisible();
                hudVisible.set(next);
                if (next) scheduleHudHide();
              }
            }}
          >
            {/* Top Virtual Spacer */}
            <If when={webtoonWindow().topSpacer > 0}>
              <View style={{ width: webtoonTargetW(), height: webtoonWindow().topSpacer }} />
            </If>

            {/* Visible Window Pages & Ultra-Tall Vertical Slices Only */}
            <Each of={webtoonWindow().items} key={(seg) => seg.key}>
              {(seg) => (
                <Image
                  src={pageUrl(
                    seg().pageIndex,
                    seg().sliceIndex >= 0 ? seg().sliceIndex : undefined,
                    seg().splitHalf
                  )}
                  fadeDuration={0}
                  onLoad={(e) => {
                    if (seg().sliceIndex < 0 && !seg().splitHalf) {
                      recordMeasuredSize(seg().pageIndex, e.size.width, e.size.height);
                    }
                  }}
                  style={{
                    width: webtoonTargetW(),
                    height: seg().height,
                    marginBottom: seg().marginBottom,
                    objectFit: "contain",
                  }}
                />
              )}
            </Each>

            {/* Bottom Virtual Spacer */}
            <If when={webtoonWindow().bottomSpacer > 0}>
              <View style={{ width: webtoonTargetW(), height: webtoonWindow().bottomSpacer }} />
            </If>

            {/* End-of-chapter inline button in webtoon mode */}
            <If when={nextChapter()}>
              {(nxt) => (
                <View
                  focusable
                  focusVisibleStyle={focusRingStyle(t(), true)}
                  onPress={() => props.onOpenSibling(nxt(), false)}
                  style={{
                    ...MOTION_INTERACTIVE,
                    marginTop: 28,
                    paddingLeft: 20,
                    paddingRight: 16,
                    height: 44,
                    borderRadius: 10,
                    backgroundColor: t().accent,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    boxShadow: "0 8px 24px rgba(0,0,0,0.36)",
                  }}
                >
                  <Text style={{ fontSize: 14, fontWeight: "500", color: t().accentInk, fontFamily: FONT_SANS }}>
                    {tr("reader.nextChapterBtn", { title: nxt().title })}
                  </Text>
                  <MaaiIcon name="chevron-right" size={16} color={t().accentInk} />
                </View>
              )}
            </If>
          </View>
        </Scroll>
      </If>

      {/* ==================== PAGED MODE (ZERO-FLICKER DOUBLE BUFFERED) ==================== */}
      <If when={!webtoon()}>
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
            position: "relative",
          }}
          onPress={(e) => {
            if (dragMoved() || Date.now() < suppressNextPressUntil) {
              dragMoved.set(false);
              return;
            }
            const x = e.position.x;
            const y = e.position.y;
            const w = Math.max(stageW(), 1);
            const now = Date.now();
            const isDoubleClick =
              now - lastClickTs < 280 &&
              Math.abs(x - lastClickX) < (isMobile ? 28 : 16) &&
              Math.abs(y - lastClickY) < (isMobile ? 28 : 16);
            lastClickTs = now;
            lastClickX = x;
            lastClickY = y;

            if (isDoubleClick) {
              lastClickTs = 0;
              hapticSelection();
              if (zoom() > 1.15) applyZoomAt(1.0, x, y);
              else applyZoomAt(2.0, x, y);
              return;
            }

            const edgeRatio = isMobile ? 0.26 : 0.22;
            if (x < w * edgeRatio) {
              hapticSelection();
              rtl() ? nextPage(true) : prevPage(true);
            } else if (x > w * (1 - edgeRatio)) {
              hapticSelection();
              rtl() ? prevPage(true) : nextPage(true);
            } else if (!hudLocked()) {
              const next = !hudVisible();
              hudVisible.set(next);
              if (next) scheduleHudHide();
            }
          }}
        >
          {/* Hidden pixel pre-decode layer (WIC-decodes next 2 spreads into L4 cache at exact display size) */}
          <If when={predecodeItems().length > 0}>
            <View
              style={{
                pointerEvents: "none",
                position: "absolute",
                top: 0,
                left: 0,
                opacity: 0,
                overflow: "hidden",
              }}
            >
              <Each of={predecodeItems()} key={(item) => item.url}>
                {(item) => (
                  <Image
                    src={item().url}
                    fadeDuration={0}
                    onLoad={(e) => {
                      if (!item().isSplit) {
                        recordMeasuredSize(item().index, e.size.width, e.size.height);
                      }
                    }}
                    style={{
                      width: item().w,
                      height: item().h,
                      objectFit: fitMode() === 2 ? "none" : "contain",
                    }}
                  />
                )}
              </Each>
            </View>
          </If>

          {/* Previous frame backdrop stays visible until BOTH pages of the new spread are ready (atomic swap!) */}
          <If when={prevPrimaryUrl() && !activeSpreadReady() && !activeLoadFailed()}>
            <View
              style={{
                pointerEvents: "none",
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                flexDirection: rtl() ? "row-reverse" : "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 0,
                filter: cssFilter(),
                transform: `translate(${panX()}px, ${panY()}px) scale(${zoom()}) rotate(${rotation()}deg)`,
              }}
            >
              <Image
                src={prevPrimaryUrl()!}
                fadeDuration={0}
                style={{
                  width: prevSpreadSizes()
                    ? prevSpreadSizes()!.w1
                    : fitMode() === 1
                    ? stageW()
                    : stageW() - 16,
                  height: prevSpreadSizes()
                    ? prevSpreadSizes()!.h
                    : fitMode() === 1
                    ? Math.round(stageW() * 1.42)
                    : stageH() - 16,
                  objectFit: fitMode() === 2 ? "none" : "contain",
                  objectPosition: prevSpreadSizes()
                    ? rtl()
                      ? "left center"
                      : "right center"
                    : "center",
                }}
              />
              <If when={prevSpreadSizes() && prevSecondaryUrl()}>
                {(sec) => (
                  <Image
                    src={sec()}
                    fadeDuration={0}
                    style={{
                      width: prevSpreadSizes()!.w2,
                      height: prevSpreadSizes()!.h,
                      objectFit: "contain",
                      objectPosition: rtl() ? "right center" : "left center",
                    }}
                  />
                )}
              </If>
            </View>
          </If>

          {/* Active current page(s) — inner edges pinned flush to center spine via objectPosition, atomic reveal */}
          <View
            style={{
              opacity: prevPrimaryUrl() && !activeSpreadReady() && !activeLoadFailed() ? 0 : 1,
              flexDirection: rtl() ? "row-reverse" : "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 0,
              filter: cssFilter(),
              transform: `translate(${panX()}px, ${panY()}px) scale(${zoom()}) rotate(${rotation()}deg)`,
            }}
          >
            <Image
              src={primaryUrl()}
              placeholder={activeSplitHalf() ? undefined : instantCoverPlaceholder()}
              fadeDuration={0}
              onLoad={(e) => {
                if (!activeSplitHalf()) {
                  recordMeasuredSize(currentPage(), e.size.width, e.size.height);
                }
                activePrimaryLoadedUrl.set(primaryUrl());
                activeLoadFailed.set(false);
                maybeCommitSpread();
              }}
              onError={() => {
                activeLoadFailed.set(true);
                hasShownFirstPage.set(true);
              }}
              style={{
                width: showingDouble()
                  ? activeSpreadSizes().w1
                  : fitMode() === 1
                  ? stageW()
                  : stageW() - 16,
                height: showingDouble()
                  ? activeSpreadSizes().h
                  : fitMode() === 1
                  ? Math.round(stageW() * 1.42)
                  : stageH() - 16,
                objectFit: fitMode() === 2 ? "none" : "contain",
                objectPosition: showingDouble()
                  ? rtl()
                    ? "left center"
                    : "right center"
                  : "center",
              }}
            />
            <If when={secondaryUrl()}>
              {(sec) => (
                <Image
                  src={sec()}
                  fadeDuration={0}
                  onLoad={(e) => {
                    recordMeasuredSize(currentPage() + 1, e.size.width, e.size.height);
                    activeSecondaryLoadedUrl.set(sec());
                    maybeCommitSpread();
                  }}
                  onError={() => {
                    activeSecondaryLoadedUrl.set(sec());
                    maybeCommitSpread();
                  }}
                  style={{
                    width: activeSpreadSizes().w2,
                    height: activeSpreadSizes().h,
                    objectFit: "contain",
                    objectPosition: rtl() ? "right center" : "left center",
                  }}
                />
              )}
            </If>
          </View>

          {/* Subtle darkroom loading / error feedback so opening a large volume never looks like a dead black screen */}
          <If when={!activeSpreadReady() && !prevPrimaryUrl() && !instantCoverPlaceholder()}>
            <View
              style={{
                pointerEvents: "none",
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <View
                style={{
                  paddingLeft: 16,
                  paddingRight: 16,
                  paddingTop: 10,
                  paddingBottom: 10,
                  borderRadius: 10,
                  backgroundColor: t().hudBg,
                  borderWidth: 1,
                  borderColor: t().hudBorder,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <MaaiIcon
                  name={activeLoadFailed() ? "x" : "image"}
                  size={15}
                  color={activeLoadFailed() ? t().danger : t().hudSecondary}
                />
                <Text
                  style={{
                    fontSize: 13,
                    color: activeLoadFailed() ? t().hudText : t().hudSecondary,
                    fontFamily: FONT_SANS,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {activeLoadFailed()
                    ? tr("reader.pageLoadFailed", { page: currentPage() + 1 })
                    : tr("reader.pageLoading", { page: currentPage() + 1 })}
                </Text>
              </View>
            </View>
          </If>
        </View>
      </If>

      {/* Soft Night Dimming Overlay (25%–100% brightness without distorting full-color pages or HUD) */}
      <If when={nightDim() > 0}>
        <View
          style={{
            pointerEvents: "none",
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: `rgba(0,0,0,${(nightDim() / 100).toFixed(2)})`,
          }}
        />
      </If>
      </View>

      {/* ==================== CHAPTER-END FLOATING NEXT CHAPTER BANNER ==================== */}
      <If when={!webtoon() && atLastPage() && nextChapter() && !endBannerDismissed()}>
        <View
          style={{
            pointerEvents: "box-none",
            position: "absolute",
            bottom: hudShown() ? 108 : 28,
            left: 24,
            right: 24,
            alignItems: "center",
          }}
        >
          <View
            style={{
              borderRadius: 12,
              backgroundColor: t().hudBg,
              backdropFilter: "blur(20px)",
              borderWidth: 1,
              borderColor: t().hudBorder,
              boxShadow: "0 12px 32px rgba(0,0,0,0.44)",
              paddingLeft: 16,
              paddingRight: 8,
              paddingTop: 8,
              paddingBottom: 8,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
            }}
          >
            <Text style={{ fontSize: 13, color: t().hudSecondary, fontFamily: FONT_SANS }}>
              {tr("reader.chapterEnd")}
            </Text>
            <View
              focusable
              focusVisibleStyle={focusRingStyle(t(), true)}
              onPress={() => {
                const nxt = nextChapter();
                if (nxt) props.onOpenSibling(nxt, false);
              }}
              style={{
                ...MOTION_INTERACTIVE,
                height: 32,
                paddingLeft: 12,
                paddingRight: 10,
                borderRadius: 8,
                backgroundColor: t().accent,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "500", color: t().accentInk, fontFamily: FONT_SANS }}>
                {tr("reader.nextChapterBtn", { title: nextChapter()?.title ?? "" })}
              </Text>
              <MaaiIcon name="chevron-right" size={14} color={t().accentInk} />
            </View>
            <HudIconBtn theme={t} icon="x" tooltip={tr("reader.hideHint")} onPress={() => endBannerDismissed.set(true)} />
          </View>
        </View>
      </If>

      {/* ==================== PRECISION LOUPE MAGNIFIER (EXACT DOUBLE-PAGE / ROTATION / PAN-ZOOM MIRROR) ==================== */}
      <If when={loupeOn() && !webtoon()}>
        <View
          style={{
            pointerEvents: "none",
            position: "absolute",
            left: Math.max(12, Math.min(stageW() - 232, mouseX() - 110)),
            top: Math.max(12, Math.min(stageH() - 232, mouseY() - 110)),
            width: 220,
            height: 220,
            borderRadius: 110,
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.28)",
            backgroundColor: t().stage,
            overflow: "hidden",
            boxShadow: "0 16px 40px rgba(0,0,0,0.56)",
          }}
        >
          {/* Exact 1:1 mirror of the stage's rendered coordinate space scaled around (mouseX, mouseY) */}
          <View
            style={{
              position: "absolute",
              left: Math.round(110 - stageW() / 2 - (mouseX() - stageW() / 2) * loupeZoom()),
              top: Math.round(110 - stageH() / 2 - (mouseY() - stageH() / 2) * loupeZoom()),
              width: stageW(),
              height: stageH(),
              alignItems: "center",
              justifyContent: "center",
              transform: `scale(${loupeZoom()})`,
            }}
          >
            <View
              style={{
                flexDirection: rtl() ? "row-reverse" : "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 0,
                filter: cssFilter(),
                transform: `translate(${panX()}px, ${panY()}px) scale(${zoom()}) rotate(${rotation()}deg)`,
              }}
            >
              <Image
                src={primaryUrl()}
                fadeDuration={0}
                style={{
                  width: showingDouble()
                    ? activeSpreadSizes().w1
                    : fitMode() === 1
                    ? stageW()
                    : stageW() - 16,
                  height: showingDouble()
                    ? activeSpreadSizes().h
                    : fitMode() === 1
                    ? Math.round(stageW() * 1.42)
                    : stageH() - 16,
                  objectFit: fitMode() === 2 ? "none" : "contain",
                  objectPosition: showingDouble()
                    ? rtl()
                      ? "left center"
                      : "right center"
                    : "center",
                }}
              />
              <If when={secondaryUrl()}>
                {(sec) => (
                  <Image
                    src={sec()}
                    fadeDuration={0}
                    style={{
                      width: activeSpreadSizes().w2,
                      height: activeSpreadSizes().h,
                      objectFit: "contain",
                      objectPosition: rtl() ? "right center" : "left center",
                    }}
                  />
                )}
              </If>
            </View>
          </View>
          {/* Quiet optical zoom readout */}
          <View
            style={{
              position: "absolute",
              bottom: 10,
              left: 0,
              right: 0,
              alignItems: "center",
            }}
          >
            <View
              style={{
                paddingLeft: 8,
                paddingRight: 8,
                paddingTop: 2,
                paddingBottom: 2,
                borderRadius: 4,
                backgroundColor: "rgba(17,18,20,0.82)",
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.12)",
              }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "500",
                  color: "#f3f4f6",
                  fontFamily: FONT_SANS,
                  fontVariant: TABULAR_NUMS,
                }}
              >
                {`${loupeZoom().toFixed(1)}x`}
              </Text>
            </View>
          </View>
        </View>
      </If>

      {/* Invisible drag strip at top edge when HUD is hidden (desktop only); wakes HUD cleanly on hover */}
      <If when={!isMobile && !hudShown()}>
        <TitleBar
          onMouseEnter={wakeHud}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: 32,
          }}
        />
      </If>

      {/* ==================== INTEGRATED DARKROOM TOP TITLEBAR (SMOOTH FADE/SLIDE) ==================== */}
      <View
        onMouseEnter={() => hudHovered.set(true)}
        onMouseLeave={() => hudHovered.set(false)}
        style={{
          ...MOTION_HUD,
          pointerEvents: hudShown() ? "auto" : "none",
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          opacity: hudShown() ? 1 : 0,
          transform: hudShown() ? "translateY(0px)" : "translateY(-10px)",
          alignItems: "center",
        }}
      >
        <TitleBar
          style={{
            width: "100%",
            height: isMobile ? 52 + safeArea().top : 48,
            paddingTop: isMobile ? safeArea().top : 0,
            backgroundColor: t().hudBg,
            backdropFilter: "blur(20px)",
            borderBottomWidth: 1,
            borderColor: t().hudBorder,
            alignItems: "center",
          }}
        >
          <View
            style={{
              flex: 1,
              height: "100%",
              flexDirection: "row",
              alignItems: "center",
              paddingLeft: isMac ? Math.max(12, titleBar().left + 8) : 12,
              paddingRight: isMobile ? 10 : 0,
              gap: 4,
              overflow: "hidden",
            }}
          >
            <View style={{ flexShrink: 0 }}>
              <HudIconBtn theme={t} icon="arrow-left" tooltip={tr("reader.backTooltip")} onPress={props.onBack} />
            </View>

            {/* Chapter switcher when part of a multi-volume series (shrinkable!) */}
            <If when={siblings().length > 1}>
              <View style={{ flex: 1, minWidth: 0, flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 4, overflow: "hidden" }}>
                <HudIconBtn
                  theme={t}
                  icon="chevron-left"
                  tooltip={tr("reader.prevChapterTooltip")}
                  onPress={() => {
                    const prev = prevChapter();
                    if (prev) props.onOpenSibling(prev, false);
                    else props.onToast(tr("reader.alreadyFirstChapter"));
                  }}
                />
                <View style={{ flex: 1, minWidth: 0, flexShrink: 1, overflow: "hidden" }}>
                  <Menu
                    placement="bottom"
                    align="start"
                    offset={8}
                    popupStyle={darkMenuPopupStyle()}
                    trigger={
                      <View
                        focusable
                        focusVisibleStyle={focusRingStyle(t(), true)}
                        onMouseEnter={() => chapterTriggerHovered.set(true)}
                        onMouseLeave={() => chapterTriggerHovered.set(false)}
                        style={{
                          ...MOTION_INTERACTIVE,
                          flex: 1,
                          minWidth: 0,
                          flexShrink: 1,
                          maxWidth: 460,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                          paddingLeft: 8,
                          paddingRight: 8,
                          paddingTop: 4,
                          paddingBottom: 4,
                          borderRadius: 8,
                          backgroundColor: chapterTriggerHovered() ? t().hudSurface : "transparent",
                          overflow: "hidden",
                        }}
                      >
                        <View style={{ flex: 1, minWidth: 0, flexShrink: 1, gap: 1, overflow: "hidden" }}>
                          <Text
                            style={{
                              fontSize: 13,
                              fontWeight: "500",
                              color: t().hudText,
                              fontFamily: FONT_SANS,
                              numberOfLines: 1,
                              textOverflow: "ellipsis",
                            }}
                          >
                            {s().title}
                          </Text>
                          <Text
                            style={{
                              fontSize: 11,
                              color: t().hudMuted,
                              fontFamily: FONT_SANS,
                              fontVariant: TABULAR_NUMS,
                              numberOfLines: 1,
                            }}
                          >
                            {formatLabel()}
                          </Text>
                        </View>
                        <MaaiIcon name="chevron-down" size={14} color={t().hudMuted} />
                      </View>
                    }
                  >
                  <Each of={siblings()} key={(b) => b.id}>
                    {(chap) => (
                      <MenuItem
                        onSelect={() => {
                          if (chap().id !== s().bookId) props.onOpenSibling(chap(), false);
                        }}
                        style={{
                          height: 32,
                          paddingLeft: 10,
                          paddingRight: 10,
                          borderRadius: 6,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          backgroundColor: chap().id === s().bookId ? t().hudActiveBg : "transparent",
                        }}
                      >
                        <Text
                          style={{
                            flex: 1,
                            fontSize: 13,
                            fontWeight: chap().id === s().bookId ? "500" : "400",
                            color: chap().id === s().bookId ? t().hudActiveText : t().hudText,
                            fontFamily: FONT_SANS,
                            numberOfLines: 1,
                            textOverflow: "ellipsis",
                          }}
                        >
                          {chap().title}
                        </Text>
                        <If when={chap().id === s().bookId}>
                          <MaaiIcon name="check" size={14} color={t().hudActiveText} />
                        </If>
                      </MenuItem>
                    )}
                  </Each>
                </Menu>
                </View>
                <HudIconBtn
                  theme={t}
                  icon="chevron-right"
                  tooltip={tr("reader.nextChapterTooltip")}
                  onPress={() => {
                    const nxt = nextChapter();
                    if (nxt) props.onOpenSibling(nxt, false);
                    else props.onToast(tr("reader.alreadyLastChapter"));
                  }}
                />
              </View>
            </If>

            <If when={siblings().length <= 1}>
              <View style={{ flex: 1, minWidth: 0, flexShrink: 1, paddingLeft: 8, paddingRight: 8, gap: 1, overflow: "hidden" }}>
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: "500",
                    color: t().hudText,
                    fontFamily: FONT_SANS,
                    numberOfLines: 1,
                    textOverflow: "ellipsis",
                  }}
                >
                  {s().title}
                </Text>
                <Text
                  style={{
                    fontSize: 11,
                    color: t().hudMuted,
                    fontFamily: FONT_SANS,
                    fontVariant: TABULAR_NUMS,
                    numberOfLines: 1,
                  }}
                >
                  {formatLabel()}
                </Text>
              </View>
            </If>

            {/* Right HUD Actions + In-Flow Darkroom Window Controls (never shrink or collide) */}
            <View style={{ flexDirection: "row", alignItems: "center", height: "100%", gap: 4, flexShrink: 0 }}>
            {/* Clickable tabular page counter */}
            <View
              focusable
              focusVisibleStyle={focusRingStyle(t(), true)}
              onMouseEnter={() => pagePillHovered.set(true)}
              onMouseLeave={() => pagePillHovered.set(false)}
              onPress={() => {
                jumpInput.set(`${currentPage() + 1}`);
                jumpOpen.set(!jumpOpen());
              }}
              tooltip={
                <Tooltip placement="bottom" delay={260} style={tooltipStyle(t(), true)}>
                  <Text style={{ fontSize: 12, color: "#f3f4f6", fontFamily: FONT_SANS }}>{tr("reader.jumpTooltip")}</Text>
                </Tooltip>
              }
              style={{
                ...MOTION_INTERACTIVE,
                height: 32,
                paddingLeft: 10,
                paddingRight: 10,
                borderRadius: 8,
                backgroundColor: pagePillHovered() ? t().hudSurfaceHover : t().hudSurface,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "500",
                  color: t().hudText,
                  fontFamily: FONT_SANS,
                  fontVariant: TABULAR_NUMS,
                }}
              >
                {activeSplitHalf()
                  ? `${currentPage() + 1}${activeSplitHalf() === "right" ? "R" : "L"} / ${totalPages()}`
                  : `${currentPage() + 1} / ${totalPages()}`}
              </Text>
            </View>

            <View style={{ width: 1, height: 16, backgroundColor: t().hudBorder, marginLeft: 4, marginRight: 4 }} />

            <HudIconBtn
              theme={t}
              icon="bookmark"
              tooltip={isBookmarked() ? tr("reader.bmToggleRemove") : tr("reader.bmToggleAdd")}
              active={isBookmarked()}
              filled={isBookmarked()}
              onPress={() => void toggleBookmark()}
            />
            <HudIconBtn
              theme={t}
              icon="book-marked"
              tooltip={tr("reader.bmListTooltip")}
              active={drawer() === "bookmarks"}
              onPress={() => drawer.set(drawer() === "bookmarks" ? "none" : "bookmarks")}
            />
            <HudIconBtn
              theme={t}
              icon="grid"
              tooltip={tr("reader.thumbsTooltip")}
              active={drawer() === "thumbs"}
              onPress={() => drawer.set(drawer() === "thumbs" ? "none" : "thumbs")}
            />

            {/* Low-frequency & destructive-adjacent actions safely in Overflow Menu */}
            <Menu
              placement="bottom"
              align="end"
              offset={8}
              popupStyle={darkMenuPopupStyle()}
              trigger={
                <View
                  focusable
                  focusVisibleStyle={focusRingStyle(t(), true)}
                  tooltip={
                    <Tooltip placement="bottom" delay={260} style={tooltipStyle(t(), true)}>
                      <Text style={{ fontSize: 12, color: "#f3f4f6", fontFamily: FONT_SANS }}>{tr("reader.moreTooltip")}</Text>
                    </Tooltip>
                  }
                  style={{
                    ...MOTION_INTERACTIVE,
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    backgroundColor: hudLocked() || invert() ? t().hudActiveBg : "transparent",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <MaaiIcon
                    name="more-horizontal"
                    size={16}
                    color={hudLocked() || invert() ? t().hudActiveText : t().hudSecondary}
                  />
                </View>
              }
            >
              <HudMenuEntry
                theme={t}
                icon="lock"
                label={hudLocked() ? tr("reader.hudUnlock") : tr("reader.hudLock")}
                active={hudLocked()}
                onSelect={() => hudLocked.set(!hudLocked())}
              />
              <HudMenuEntry
                theme={t}
                icon="contrast"
                label={invert() ? tr("reader.invertOffMenu") : tr("reader.invertOnMenu")}
                active={invert()}
                onSelect={() => invert.set(!invert())}
              />
              <If when={!isMobile}>
                <HudMenuEntry
                  theme={t}
                  icon="command"
                  label={tr("reader.shortcutsMenu")}
                  onSelect={() => shortcutsOpen.set(true)}
                />
              </If>
              <MenuSeparator style={{ height: 1, backgroundColor: t().hudBorder, marginTop: 4, marginBottom: 4 }} />
              <HudMenuEntry
                theme={t}
                icon="image"
                label={tr("reader.setAsCoverMenu")}
                onSelect={() => void setCurrentAsCover()}
              />
            </Menu>

            <HudIconBtn
              theme={t}
              icon="sliders"
              tooltip={tr("reader.settingsTooltip")}
              active={drawer() === "settings"}
              onPress={() => drawer.set(drawer() === "settings" ? "none" : "settings")}
            />

            <WindowControls theme={t} darkroom />
            </View>
          </View>
        </TitleBar>

        {/* Inline quick page jump popover under top bar */}
        <If when={jumpOpen()}>
          <View
            style={{
              marginTop: 8,
              padding: 12,
              borderRadius: 12,
              backgroundColor: t().hudBg,
              backdropFilter: "blur(20px)",
              borderWidth: 1,
              borderColor: t().hudBorder,
              boxShadow: "0 12px 32px rgba(0,0,0,0.44)",
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text style={{ fontSize: 13, color: t().hudSecondary, fontFamily: FONT_SANS }}>
              {tr("reader.jump.prefix")}
            </Text>
            <Input
              autoFocus
              value={jumpInput()}
              onChange={(e) => jumpInput.set(e.value)}
              onSubmit={() => {
                const n = parseInt(jumpInput(), 10);
                if (!isNaN(n)) goTo(n - 1);
                jumpOpen.set(false);
              }}
              style={{
                width: 72,
                height: 32,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: t().hudBorder,
                backgroundColor: t().hudSurface,
                color: t().hudText,
                textAlign: "center",
                fontSize: 13,
                fontFamily: FONT_SANS,
              }}
            />
            <Text
              style={{
                fontSize: 13,
                color: t().hudSecondary,
                fontFamily: FONT_SANS,
                fontVariant: TABULAR_NUMS,
              }}
            >
              {tr("reader.jump.suffix", { total: totalPages() })}
            </Text>
            <View
              focusable
              focusVisibleStyle={focusRingStyle(t(), true)}
              onPress={() => {
                const n = parseInt(jumpInput(), 10);
                if (!isNaN(n)) goTo(n - 1);
                jumpOpen.set(false);
              }}
              style={{
                ...MOTION_INTERACTIVE,
                height: 32,
                paddingLeft: 12,
                paddingRight: 12,
                borderRadius: 8,
                backgroundColor: t().accent,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "500", color: t().accentInk, fontFamily: FONT_SANS }}>
                {tr("reader.jump.go")}
              </Text>
            </View>
          </View>
        </If>
      </View>

      {/* ==================== UNIFIED DARKROOM BOTTOM DOCK (SMOOTH FADE + THUMBNAIL PREVIEW) ==================== */}
      <View
        onMouseEnter={() => hudHovered.set(true)}
        onMouseLeave={() => {
          hudHovered.set(false);
          scrubHoverPage.set(null);
        }}
        style={{
          ...MOTION_HUD,
          pointerEvents: hudShown() ? "box-none" : "none",
          position: "absolute",
          bottom: (isMobile ? 12 : 20) + safeArea().bottom,
          left: isMobile ? 10 : 20,
          right: isMobile ? 10 : 20,
          opacity: hudShown() ? 1 : 0,
          transform: hudShown() ? "translateY(0px)" : "translateY(10px)",
          alignItems: "center",
        }}
      >
        <View
          style={{
            borderRadius: 16,
            backgroundColor: t().hudBg,
            backdropFilter: "blur(20px)",
            borderWidth: 1,
            borderColor: t().hudBorder,
            boxShadow: "0 14px 36px rgba(0,0,0,0.44)",
            padding: 8,
            gap: 4,
            width: stageW() < 580 ? "100%" : undefined,
            minWidth: stageW() < 580 ? undefined : 520,
            maxWidth: "100%",
            position: "relative",
          }}
        >
          {/* Floating Thumbnail Preview Card above Scrubber */}
          <If when={scrubHoverPage() !== null && totalPages() > 1}>
            <View
              style={{
                pointerEvents: "none",
                position: "absolute",
                bottom: 84,
                left: Math.max(8, Math.min(scrubTrackW() - 56, scrubHoverX() - 24)),
                width: 96,
                borderRadius: 8,
                backgroundColor: t().hudBg,
                borderWidth: 1,
                borderColor: t().hudBorder,
                boxShadow: "0 12px 32px rgba(0,0,0,0.52)",
                overflow: "hidden",
              }}
            >
              <Image
                src={thumbUrl(scrubHoverPage()!)}
                fadeDuration={0}
                style={{ width: 96, height: 128, objectFit: "cover", backgroundColor: t().stage }}
              />
              <View style={{ paddingTop: 4, paddingBottom: 4, alignItems: "center" }}>
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: "500",
                    color: t().hudText,
                    fontFamily: FONT_SANS,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {tr("common.pageNumber", { page: (scrubHoverPage() ?? 0) + 1 })}
                </Text>
              </View>
            </View>
          </If>

          {/* Interactive 28px-tall Scrubber Bar */}
          <If when={totalPages() > 1}>
            <View
              style={{
                height: 28,
                paddingLeft: 8,
                paddingRight: 8,
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
              }}
            >
              <Text
                style={{
                  minWidth: 24,
                  textAlign: "right",
                  fontSize: 11,
                  fontWeight: "500",
                  color: t().hudMuted,
                  fontFamily: FONT_SANS,
                  fontVariant: TABULAR_NUMS,
                }}
              >
                {`${rtl() && !webtoon() ? totalPages() : 1}`}
              </Text>

              <View
                onLayout={(e) => {
                  if (e.bounds.size.width > 40) scrubTrackW.set(e.bounds.size.width);
                }}
                onPressDown={(e) => {
                  scrubbing.set(true);
                  scrubToX(e.position.x);
                }}
                onMouseMove={(e) => {
                  scrubHoverX.set(e.position.x);
                  scrubHoverPage.set(pageFromScrubX(e.position.x));
                  if (scrubbing()) scrubToX(e.position.x);
                }}
                onPressUp={() => scrubbing.set(false)}
                onMouseLeave={() => {
                  scrubbing.set(false);
                  scrubHoverPage.set(null);
                }}
                style={{
                  flex: 1,
                  height: 28,
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <View
                  style={{
                    width: "100%",
                    height: 4,
                    borderRadius: 2,
                    backgroundColor: "rgba(255,255,255,0.14)",
                    flexDirection: rtl() && !webtoon() ? "row-reverse" : "row",
                    alignItems: "center",
                  }}
                >
                  <View
                    style={{
                      width: `${scrubPct()}%`,
                      height: "100%",
                      borderRadius: 2,
                      backgroundColor: t().accent,
                    }}
                  />
                  <View
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 5,
                      backgroundColor: t().hudText,
                      borderWidth: 2,
                      borderColor: t().accent,
                      marginLeft: rtl() && !webtoon() ? 0 : -5,
                      marginRight: rtl() && !webtoon() ? -5 : 0,
                    }}
                  />
                </View>
              </View>

              <Text
                style={{
                  minWidth: 24,
                  fontSize: 11,
                  fontWeight: "500",
                  color: t().hudMuted,
                  fontFamily: FONT_SANS,
                  fontVariant: TABULAR_NUMS,
                }}
              >
                {`${rtl() && !webtoon() ? 1 : totalPages()}`}
              </Text>
            </View>

            <View style={{ height: 1, backgroundColor: t().hudBorder, marginLeft: 4, marginRight: 4 }} />
          </If>

          {/* Unified Nested-Radius Control Row (outer 16 - pad 8 = inner 8) */}
          <View
            style={{
              minHeight: isMobile ? 42 : 36,
              flexDirection: "row",
              flexWrap: stageW() < 580 ? "wrap" : "nowrap",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
            }}
          >
            {/* Zoom + Loupe group (hide zoom buttons on narrow touchscreens since pinch/double-tap is native) */}
            <If when={!isMobile}>
              <HudIconBtn
                theme={t}
                icon="minus"
                tooltip={tr("reader.zoomOutTooltip")}
                onPress={() => applyZoomAt(zoom() - 0.2, stageW() / 2, stageH() / 2)}
              />
              <View
                focusable
                focusVisibleStyle={focusRingStyle(t(), true)}
                onMouseEnter={() => zoomPillHovered.set(true)}
                onMouseLeave={() => zoomPillHovered.set(false)}
                onPress={resetView}
                tooltip={
                  <Tooltip placement="top" delay={260} style={tooltipStyle(t(), true)}>
                    <Text style={{ fontSize: 12, color: "#f3f4f6", fontFamily: FONT_SANS }}>
                      {tr("reader.zoomResetTooltip")}
                    </Text>
                  </Tooltip>
                }
                style={{
                  ...MOTION_INTERACTIVE,
                  minWidth: 48,
                  height: 32,
                  paddingLeft: 8,
                  paddingRight: 8,
                  borderRadius: 8,
                  backgroundColor: zoomPillHovered() ? t().hudSurface : "transparent",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "500",
                    color: t().hudText,
                    fontFamily: FONT_SANS,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {`${Math.round(zoom() * 100)}%`}
                </Text>
              </View>
              <HudIconBtn
                theme={t}
                icon="plus"
                tooltip={tr("reader.zoomInTooltip")}
                onPress={() => applyZoomAt(zoom() + 0.2, stageW() / 2, stageH() / 2)}
              />
              <HudIconBtn
                theme={t}
                icon="zoom-in"
                tooltip={tr("reader.loupeTooltip")}
                active={loupeOn()}
                onPress={() => loupeOn.set(!loupeOn())}
              />

              <View style={{ width: 1, height: 16, backgroundColor: t().hudBorder, marginLeft: 4, marginRight: 4 }} />
            </If>

            {/* Paged vs Webtoon toggle */}
            <HudDockBtn
              theme={t}
              icon="layers"
              label={webtoon() ? tr("reader.mode.webtoon") : tr("reader.mode.paged")}
              tooltip={tr("reader.mode.tooltip")}
              active={webtoon()}
              onPress={() => {
                const next = !webtoon();
                webtoon.set(next);
                if (!next) autoScrollOn.set(false);
              }}
            />

            {/* Webtoon Auto-Scroll Controls */}
            <If when={webtoon()}>
              <View style={{ width: 1, height: 16, backgroundColor: t().hudBorder, marginLeft: 4, marginRight: 4 }} />
              <HudDockBtn
                theme={t}
                icon={autoScrollOn() ? "pause" : "play"}
                label={autoScrollOn() ? tr("reader.autoScroll.pause") : tr("reader.autoScroll.start")}
                tooltip={tr("reader.autoScroll.tooltip")}
                active={autoScrollOn()}
                onPress={() => autoScrollOn.set(!autoScrollOn())}
              />
              <HudDockBtn
                theme={t}
                icon="clock"
                label={`${autoScrollSpeed().toFixed(1)}x`}
                tooltip={tr("reader.autoScroll.speedTooltip")}
                onPress={cycleAutoScrollSpeed}
              />
            </If>

            <If when={!webtoon()}>
              <View style={{ width: 1, height: 16, backgroundColor: t().hudBorder, marginLeft: 4, marginRight: 4 }} />

              <HudDockBtn
                theme={t}
                icon={doublePage() ? "columns-2" : "book-open"}
                label={doublePage() ? tr("reader.spread.double") : tr("reader.spread.single")}
                tooltip={tr("reader.spread.tooltip")}
                active={doublePage()}
                onPress={() => doublePage.set(!doublePage())}
              />

              <HudDockBtn
                theme={t}
                icon="arrow-left-right"
                label={rtl() ? tr("reader.dir.rtl") : tr("reader.dir.ltr")}
                tooltip={rtl() ? tr("reader.dir.rtlTooltip") : tr("reader.dir.ltrTooltip")}
                onPress={() => {
                  const next = !rtl();
                  rtl.set(next);
                  persistBookLayout({ readDirection: next ? "rtl" : "ltr" });
                }}
              />

              <HudDockBtn
                theme={t}
                icon="maximize"
                label={fitLabel()}
                tooltip={tr("reader.fit.tooltip")}
                onPress={() => fitMode.set(((fitMode() + 1) % 3) as 0 | 1 | 2)}
              />

              <HudIconBtn
                theme={t}
                icon="rotate-cw"
                tooltip={tr("reader.rotate.tooltip", { deg: rotation() })}
                active={rotation() !== 0}
                onPress={() => rotation.set((rotation() + 90) % 360)}
              />
            </If>
          </View>
        </View>
      </View>

      {/* ==================== KEYBOARD SHORTCUTS CHEAT SHEET (?) ==================== */}
      <If when={shortcutsOpen()}>
        <View
          onPress={() => shortcutsOpen.set(false)}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0,0,0,0.56)",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
          }}
        >
          <View
            onPress={() => {}}
            style={{
              width: "100%",
              maxWidth: 640,
              borderRadius: 16,
              backgroundColor: t().surface1,
              borderWidth: 1,
              borderColor: t().borderStrong,
              boxShadow: t().shadowOverlay,
              padding: 20,
              gap: 16,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                {tr("reader.shortcuts.title")}
              </Text>
              <DrawerCloseBtn theme={t} onPress={() => shortcutsOpen.set(false)} />
            </View>

            <View style={{ gap: 16 }}>
              <Each of={getShortcutGroups()} key={(g) => g.title}>
                {(grp) => (
                  <View style={{ gap: 8 }}>
                    <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                      {grp().title}
                    </Text>
                    <View
                      style={{
                        borderRadius: 12,
                        backgroundColor: t().surface2,
                        borderWidth: 1,
                        borderColor: t().borderHairline,
                        padding: 12,
                        gap: 8,
                      }}
                    >
                      <Each of={grp().items} key={(it) => it.keys}>
                        {(item) => (
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 12,
                            }}
                          >
                            <Text style={{ fontSize: 13, color: t().textPrimary, fontFamily: FONT_SANS }}>
                              {item().desc}
                            </Text>
                            <View
                              style={{
                                height: 24,
                                paddingLeft: 8,
                                paddingRight: 8,
                                borderRadius: 4,
                                backgroundColor: t().surface1,
                                borderWidth: 1,
                                borderColor: t().border,
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 11,
                                  fontWeight: "500",
                                  color: t().textSecondary,
                                  fontFamily: FONT_SANS,
                                }}
                              >
                                {item().keys}
                              </Text>
                            </View>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </View>
        </View>
      </If>

      {/* ==================== RIGHT SLIDE-OVER SETTINGS DRAWER (BELOW TOP BAR) ==================== */}
      <If when={drawer() === "settings"}>
        <View
          onPress={() => drawer.set("none")}
          style={{
            position: "absolute",
            top: isMobile ? 52 + safeArea().top : 48,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0,0,0,0.34)",
            flexDirection: "row",
            justifyContent: "flex-end",
          }}
        >
          <View
            onPress={() => {}}
            style={{
              width: "100%",
              maxWidth: 368,
              height: "100%",
              paddingBottom: isMobile ? safeArea().bottom : 0,
              backgroundColor: t().surface1,
              borderLeftWidth: 1,
              borderColor: t().borderStrong,
              boxShadow: "-12px 0 36px rgba(0,0,0,0.40)",
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingLeft: 20,
                paddingRight: 16,
                paddingTop: 16,
                paddingBottom: 16,
                borderBottomWidth: 1,
                borderColor: t().borderHairline,
              }}
            >
              <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                {tr("reader.drawer.settings")}
              </Text>
              <DrawerCloseBtn theme={t} onPress={() => drawer.set("none")} />
            </View>

            <Scroll style={{ flex: 1 }}>
              <View style={{ padding: 20, gap: 16 }}>
                {/* Per-Book Independent Settings Scope */}
                <If when={Boolean(s().book)}>
                  <View
                    style={{
                      backgroundColor: usePerBookSettings() ? t().chipActiveBg : t().surface2,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: usePerBookSettings() ? t().accent : t().borderHairline,
                      padding: 16,
                      gap: 12,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                      <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                        {tr("reader.drawer.perBookSection")}
                      </Text>
                      <If when={usePerBookSettings()}>
                        <Text style={{ fontSize: 11, fontWeight: "500", color: t().accentText, fontFamily: FONT_SANS }}>
                          {tr("reader.drawer.perBookActiveBadge")}
                        </Text>
                      </If>
                    </View>
                    <SwitchRow
                      theme={t}
                      label={tr("reader.drawer.perBookToggle")}
                      desc={tr("reader.drawer.perBookToggleDesc")}
                      checked={usePerBookSettings()}
                      onChange={(enabled) => {
                        const bookId = s().bookId;
                        usePerBookSettings.set(enabled);
                        if (enabled) {
                          props.onSetBookOverride(bookId, buildCurrentBookOverride());
                          props.onToast(tr("reader.drawer.perBookEnabledToast"));
                        } else {
                          props.onSetBookOverride(bookId, null);
                          applyEffectiveSettingsFor(bookId, s().rtl);
                          props.onToast(tr("reader.drawer.perBookDisabledToast"));
                        }
                      }}
                    />
                  </View>
                </If>

                {/* Visual & Night Comfort */}
                <View
                  style={{
                    backgroundColor: t().surface2,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: t().borderHairline,
                    padding: 16,
                    gap: 16,
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                    {tr("reader.drawer.visualSection")}
                  </Text>

                  <SettingSlider
                    theme={t}
                    label={tr("reader.drawer.nightDim")}
                    value={nightDim}
                    min={0}
                    max={75}
                    suffix="%"
                    format={(v) => (v <= 0 ? tr("reader.drawer.nightDimOff") : `-${v}%`)}
                    onChange={(v) => nightDim.set(Math.round(v))}
                  />
                  <SettingSlider
                    theme={t}
                    label={tr("reader.drawer.brightness")}
                    value={brightness}
                    min={50}
                    max={150}
                    suffix="%"
                    onChange={(v) => brightness.set(Math.round(v))}
                  />
                  <SettingSlider
                    theme={t}
                    label={tr("reader.drawer.contrast")}
                    value={contrast}
                    min={60}
                    max={150}
                    suffix="%"
                    onChange={(v) => contrast.set(Math.round(v))}
                  />
                  <SettingSlider
                    theme={t}
                    label={tr("reader.drawer.warmth")}
                    value={warm}
                    min={0}
                    max={100}
                    suffix="%"
                    onChange={(v) => warm.set(Math.round(v))}
                  />
                  <SettingSlider
                    theme={t}
                    label={tr("reader.drawer.loupeZoom")}
                    value={() => Math.round(loupeZoom() * 10)}
                    min={15}
                    max={40}
                    suffix=""
                    format={(v) => `${(v / 10).toFixed(1)}x`}
                    onChange={(v) => loupeZoom.set(+(v / 10).toFixed(1))}
                  />

                  <View style={{ height: 1, backgroundColor: t().borderHairline }} />

                  <SwitchRow
                    theme={t}
                    label={tr("reader.drawer.invert")}
                    desc={tr("reader.drawer.invertDesc")}
                    checked={invert()}
                    onChange={(v) => invert.set(v)}
                  />
                </View>

                {/* Reading & Layout Experience */}
                <View
                  style={{
                    backgroundColor: t().surface2,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: t().borderHairline,
                    padding: 16,
                    gap: 16,
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                    {tr("reader.drawer.readingSection")}
                  </Text>

                  <SwitchRow
                    theme={t}
                    label={tr("reader.drawer.splitSpread")}
                    desc={tr("reader.drawer.splitSpreadDesc")}
                    checked={splitSpread()}
                    onChange={(v) => {
                      splitSpread.set(v);
                      splitSubPage.set(0);
                    }}
                  />
                  <SwitchRow
                    theme={t}
                    label={tr("reader.drawer.seamlessChapter")}
                    desc={tr("reader.drawer.seamlessChapterDesc")}
                    checked={seamlessChapter()}
                    onChange={(v) => seamlessChapter.set(v)}
                  />
                  <SettingSlider
                    theme={t}
                    label={tr("reader.drawer.webtoonWidth")}
                    value={webtoonWidthPct}
                    min={40}
                    max={100}
                    suffix="%"
                    onChange={(v) => webtoonWidthPct.set(Math.round(v / 5) * 5)}
                  />
                </View>

                {/* Image Enhancement */}
                <View
                  style={{
                    backgroundColor: t().surface2,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: t().borderHairline,
                    padding: 16,
                    gap: 16,
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                    {tr("reader.drawer.enhanceSection")}
                  </Text>

                  <SwitchRow
                    theme={t}
                    label={tr("reader.drawer.sharpen")}
                    desc={tr("reader.drawer.sharpenDesc")}
                    checked={sharpen()}
                    onChange={(v) => sharpen.set(v)}
                  />

                  <If when={sharpen()}>
                    <View
                      style={{
                        gap: 12,
                        paddingTop: 12,
                        borderTopWidth: 1,
                        borderColor: t().borderHairline,
                      }}
                    >
                      <SettingSlider
                        theme={t}
                        label={tr("reader.drawer.sharpenStrength")}
                        value={() => Math.round(sharpenStrength() * 10)}
                        min={3}
                        max={30}
                        suffix=""
                        format={(v) => (v / 10).toFixed(1)}
                        onChange={(v) => sharpenStrength.set(+(v / 10).toFixed(1))}
                      />
                      <SettingSlider
                        theme={t}
                        label={tr("reader.drawer.sharpenRadius")}
                        value={sharpenRadius}
                        min={1}
                        max={3}
                        suffix=" px"
                        onChange={(v) => sharpenRadius.set(Math.round(v))}
                      />
                      <SettingSlider
                        theme={t}
                        label={tr("reader.drawer.sharpenThreshold")}
                        value={sharpenThreshold}
                        min={0}
                        max={40}
                        suffix=""
                        onChange={(v) => sharpenThreshold.set(Math.round(v))}
                      />
                    </View>
                  </If>

                  <SwitchRow
                    theme={t}
                    label={tr("reader.drawer.autoCrop")}
                    desc={tr("reader.drawer.autoCropDesc")}
                    checked={autoCrop()}
                    onChange={(v) => autoCrop.set(v)}
                  />
                </View>

                {/* Per-Book Spread & Layout Persistence */}
                <View
                  style={{
                    backgroundColor: t().surface2,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: t().borderHairline,
                    padding: 16,
                    gap: 16,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                      {tr("reader.drawer.spreadSection")}
                    </Text>
                    <Text style={{ fontSize: 11, color: t().textMuted, fontFamily: FONT_SANS }}>
                      {tr("reader.drawer.perBookNote")}
                    </Text>
                  </View>
                  <SwitchRow
                    theme={t}
                    label={tr("reader.drawer.spreadOffset")}
                    desc={tr("reader.drawer.spreadOffsetDesc")}
                    checked={spreadOffset() === 1}
                    onChange={(v) => {
                      const next = v ? 1 : 0;
                      spreadOffset.set(next);
                      persistBookLayout({ spreadOffset: next });
                    }}
                  />
                  <SwitchRow
                    theme={t}
                    label={tr("reader.drawer.autoSpread")}
                    desc={tr("reader.drawer.autoSpreadDesc")}
                    checked={autoSpread()}
                    onChange={(v) => {
                      autoSpread.set(v);
                      persistBookLayout({ autoSpread: v });
                    }}
                  />
                </View>

                <View
                  focusable
                  focusVisibleStyle={focusRingStyle(t())}
                  onMouseEnter={() => resetBtnHovered.set(true)}
                  onMouseLeave={() => resetBtnHovered.set(false)}
                  onPress={resetView}
                  style={{
                    ...MOTION_INTERACTIVE,
                    height: 36,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: resetBtnHovered() ? t().borderStrong : t().border,
                    backgroundColor: resetBtnHovered() ? t().surface2 : t().surface1,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
                    {tr("reader.drawer.resetAll")}
                  </Text>
                </View>
              </View>
            </Scroll>
          </View>
        </View>
      </If>

      {/* ==================== RIGHT THUMBNAILS DRAWER (BELOW TOP BAR) ==================== */}
      <If when={drawer() === "thumbs"}>
        <View
          onPress={() => drawer.set("none")}
          style={{
            position: "absolute",
            top: isMobile ? 52 + safeArea().top : 48,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0,0,0,0.34)",
            flexDirection: "row",
            justifyContent: "flex-end",
          }}
        >
          <View
            onPress={() => {}}
            style={{
              width: "100%",
              maxWidth: 348,
              height: "100%",
              paddingBottom: isMobile ? safeArea().bottom : 0,
              backgroundColor: t().surface1,
              borderLeftWidth: 1,
              borderColor: t().borderStrong,
              boxShadow: "-12px 0 36px rgba(0,0,0,0.40)",
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingLeft: 20,
                paddingRight: 16,
                paddingTop: 16,
                paddingBottom: 16,
                borderBottomWidth: 1,
                borderColor: t().borderHairline,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                  {tr("reader.drawer.thumbs")}
                </Text>
                <Text
                  style={{
                    fontSize: 12,
                    color: t().textMuted,
                    fontFamily: FONT_SANS,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {tr("common.pagesCount", { count: totalPages() })}
                </Text>
              </View>
              <DrawerCloseBtn theme={t} onPress={() => drawer.set("none")} />
            </View>

            <Scroll
              scrollEventThrottle={80}
              onScroll={(e) => {
                const distFromBottom = e.contentSize.height - (e.offset.y + e.size.height);
                if (distFromBottom < 300 && thumbLimit() < totalPages()) {
                  thumbLimit.set(Math.min(totalPages(), thumbLimit() + 60));
                }
              }}
              style={{ flex: 1 }}
            >
              <View style={{ padding: 16, gap: 16 }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
                  <Each of={visibleThumbIndices()} key={(i) => i}>
                    {(idx) => (
                      <ThumbTile
                        theme={t}
                        src={thumbUrl(idx())}
                        pageNumber={idx() + 1}
                        active={idx() === currentPage()}
                        onPress={() => {
                          goTo(idx());
                          drawer.set("none");
                        }}
                      />
                    )}
                  </Each>
                </View>

                <If when={thumbLimit() < totalPages()}>
                  <View
                    focusable
                    focusVisibleStyle={focusRingStyle(t())}
                    onPress={() => thumbLimit.set(Math.min(totalPages(), thumbLimit() + 80))}
                    style={{
                      ...MOTION_INTERACTIVE,
                      height: 36,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: t().border,
                      backgroundColor: t().surface2,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "500",
                        color: t().textSecondary,
                        fontFamily: FONT_SANS,
                        fontVariant: TABULAR_NUMS,
                      }}
                    >
                      {tr("reader.drawer.loadMoreThumbs", { shown: thumbLimit(), total: totalPages() })}
                    </Text>
                  </View>
                </If>
              </View>
            </Scroll>
          </View>
        </View>
      </If>

      {/* ==================== RIGHT BOOKMARKS DRAWER (BELOW TOP BAR) ==================== */}
      <If when={drawer() === "bookmarks"}>
        <View
          onPress={() => drawer.set("none")}
          style={{
            position: "absolute",
            top: isMobile ? 52 + safeArea().top : 48,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0,0,0,0.34)",
            flexDirection: "row",
            justifyContent: "flex-end",
          }}
        >
          <View
            onPress={() => {}}
            style={{
              width: "100%",
              maxWidth: 348,
              height: "100%",
              paddingBottom: isMobile ? safeArea().bottom : 0,
              backgroundColor: t().surface1,
              borderLeftWidth: 1,
              borderColor: t().borderStrong,
              boxShadow: "-12px 0 36px rgba(0,0,0,0.40)",
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingLeft: 20,
                paddingRight: 16,
                paddingTop: 16,
                paddingBottom: 16,
                borderBottomWidth: 1,
                borderColor: t().borderHairline,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                  {tr("reader.drawer.bookmarks")}
                </Text>
                <Text
                  style={{
                    fontSize: 12,
                    color: t().textMuted,
                    fontFamily: FONT_SANS,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {tr("reader.drawer.bmCount", { count: bookmarks().length })}
                </Text>
              </View>
              <DrawerCloseBtn theme={t} onPress={() => drawer.set("none")} />
            </View>

            <View
              style={{
                padding: 16,
                flexDirection: "row",
                gap: 8,
                borderBottomWidth: 1,
                borderColor: t().borderHairline,
              }}
            >
              <Input
                value={bmNote()}
                onChange={(e) => bmNote.set(e.value)}
                onSubmit={() => void addNoteBookmark()}
                placeholder={tr("reader.drawer.bmNotePlaceholder", { page: currentPage() + 1 })}
                style={{
                  flex: 1,
                  height: 36,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: t().border,
                  backgroundColor: t().surface2,
                  color: t().textPrimary,
                  paddingLeft: 12,
                  paddingRight: 12,
                  fontSize: 13,
                  fontFamily: FONT_SANS,
                }}
              />
              <View
                focusable
                focusVisibleStyle={focusRingStyle(t())}
                onPress={() => void addNoteBookmark()}
                style={{
                  ...MOTION_INTERACTIVE,
                  height: 36,
                  paddingLeft: 16,
                  paddingRight: 16,
                  borderRadius: 8,
                  backgroundColor: t().accent,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text style={{ fontSize: 13, fontWeight: "500", color: t().accentInk, fontFamily: FONT_SANS }}>
                  {tr("common.add")}
                </Text>
              </View>
            </View>

            <Scroll style={{ flex: 1 }}>
              <View style={{ padding: 16, gap: 8 }}>
                <If when={bookmarks().length === 0}>
                  <View style={{ paddingTop: 32, paddingBottom: 32, alignItems: "center", gap: 8 }}>
                    <MaaiIcon name="bookmark" size={24} color={t().textMuted} />
                    <Text style={{ fontSize: 13, lineHeight: 20, color: t().textSecondary, fontFamily: FONT_SANS }}>
                      {tr("reader.drawer.bmEmpty")}
                    </Text>
                  </View>
                </If>
                <Each of={bookmarks()} key={(b) => b.id}>
                  {(bm) => (
                    <DrawerBookmarkRow
                      theme={t}
                      bookmark={bm}
                      totalPages={totalPages()}
                      onJump={() => {
                        goTo(bm().page);
                        drawer.set("none");
                      }}
                      onDelete={() => {
                        void callNative<BookmarkRecord[]>("delete_bookmark", {
                          id: bm().id,
                          bookId: s().bookId,
                        }).then((next) => bookmarks.set(next));
                      }}
                    />
                  )}
                </Each>
              </View>
            </Scroll>
          </View>
        </View>
      </If>
    </View>
  );
}

function HudIconBtn(props: {
  theme: () => ThemeTokens;
  icon: IconName;
  tooltip: string;
  active?: boolean;
  filled?: boolean;
  onPress: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  const pressed = signal(false);
  return (
    <View
      focusable
      focusVisibleStyle={focusRingStyle(t(), true)}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => {
        hovered.set(false);
        pressed.set(false);
      }}
      onPressDown={() => pressed.set(true)}
      onPressUp={() => pressed.set(false)}
      onPress={props.onPress}
      tooltip={
        isMobile ? undefined : (
          <Tooltip placement="bottom" delay={260} style={tooltipStyle(t(), true)}>
            <Text style={{ fontSize: 12, color: "#f3f4f6", fontFamily: FONT_SANS }}>{props.tooltip}</Text>
          </Tooltip>
        )
      }
      style={{
        ...MOTION_INTERACTIVE,
        width: isMobile ? 42 : 32,
        height: isMobile ? 42 : 32,
        borderRadius: 8,
        backgroundColor: props.active
          ? t().hudActiveBg
          : hovered()
          ? t().hudSurface
          : "transparent",
        transform: pressed() ? "scale(0.96)" : "scale(1)",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <MaaiIcon
        name={props.icon}
        size={16}
        filled={props.filled}
        hover={hovered()}
        color={props.active ? t().hudActiveText : hovered() ? t().hudText : t().hudSecondary}
      />
    </View>
  );
}

function HudDockBtn(props: {
  theme: () => ThemeTokens;
  icon: IconName;
  label: string;
  tooltip?: string;
  active?: boolean;
  onPress: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  const pressed = signal(false);
  return (
    <View
      focusable
      focusVisibleStyle={focusRingStyle(t(), true)}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => {
        hovered.set(false);
        pressed.set(false);
      }}
      onPressDown={() => pressed.set(true)}
      onPressUp={() => pressed.set(false)}
      onPress={props.onPress}
      tooltip={
        props.tooltip ? (
          <Tooltip placement="top" delay={260} style={tooltipStyle(t(), true)}>
            <Text style={{ fontSize: 12, color: "#f3f4f6", fontFamily: FONT_SANS }}>{props.tooltip}</Text>
          </Tooltip>
        ) : undefined
      }
      style={{
        ...MOTION_INTERACTIVE,
        height: 32,
        paddingLeft: 10,
        paddingRight: 10,
        borderRadius: 8,
        backgroundColor: props.active
          ? t().hudActiveBg
          : hovered()
          ? t().hudSurface
          : "transparent",
        transform: pressed() ? "scale(0.97)" : "scale(1)",
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
      }}
    >
      <MaaiIcon
        name={props.icon}
        size={16}
        hover={hovered()}
        color={props.active ? t().hudActiveText : hovered() ? t().hudText : t().hudSecondary}
      />
      <Text
        style={{
          fontSize: 12,
          fontWeight: "500",
          color: props.active ? t().hudActiveText : hovered() ? t().hudText : t().hudSecondary,
          fontFamily: FONT_SANS,
          fontVariant: TABULAR_NUMS,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function HudMenuEntry(props: {
  theme: () => ThemeTokens;
  icon: IconName;
  label: string;
  active?: boolean;
  onSelect: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  return (
    <MenuItem
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onSelect={props.onSelect}
      style={{
        height: 32,
        paddingLeft: 10,
        paddingRight: 12,
        borderRadius: 6,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        backgroundColor: props.active ? t().hudActiveBg : "transparent",
      }}
    >
      <MaaiIcon
        name={props.icon}
        size={16}
        hover={hovered()}
        color={props.active ? t().hudActiveText : t().hudSecondary}
      />
      <Text
        style={{
          fontSize: 13,
          fontWeight: "400",
          color: props.active ? t().hudActiveText : t().hudText,
          fontFamily: FONT_SANS,
        }}
      >
        {props.label}
      </Text>
    </MenuItem>
  );
}

function DrawerCloseBtn(props: { theme: () => ThemeTokens; onPress: () => void }) {
  const t = () => props.theme();
  const hovered = signal(false);
  const pressed = signal(false);
  return (
    <View
      focusable
      focusVisibleStyle={focusRingStyle(t())}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => {
        hovered.set(false);
        pressed.set(false);
      }}
      onPressDown={() => pressed.set(true)}
      onPressUp={() => pressed.set(false)}
      onPress={props.onPress}
      style={{
        ...MOTION_INTERACTIVE,
        height: 28,
        paddingLeft: 10,
        paddingRight: 10,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: hovered() ? t().borderStrong : t().border,
        backgroundColor: hovered() ? t().surface3 : t().surface2,
        transform: pressed() ? "scale(0.97)" : "scale(1)",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
      }}
    >
      <Text style={{ fontSize: 12, fontWeight: "500", color: hovered() ? t().textPrimary : t().textSecondary, fontFamily: FONT_SANS }}>
        {tr("common.hide")}
      </Text>
    </View>
  );
}

function ThumbTile(props: {
  theme: () => ThemeTokens;
  src: string;
  pageNumber: number;
  active: boolean;
  onPress: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  return (
    <View
      focusable
      focusVisibleStyle={focusRingStyle(t())}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={props.onPress}
      style={{
        ...MOTION_INTERACTIVE,
        width: 96,
        borderRadius: 8,
        overflow: "hidden",
        backgroundColor: t().surface2,
        borderWidth: props.active ? 2 : 1,
        borderColor: props.active ? t().accent : hovered() ? t().borderStrong : t().borderHairline,
      }}
    >
      <Image src={props.src} fadeDuration={0} style={{ width: 96, height: 128, objectFit: "cover" }} />
      <View style={{ paddingTop: 4, paddingBottom: 4, alignItems: "center" }}>
        <Text
          style={{
            fontSize: 11,
            fontWeight: props.active ? "600" : "400",
            color: props.active ? t().accentText : t().textMuted,
            fontFamily: FONT_SANS,
            fontVariant: TABULAR_NUMS,
          }}
        >
          {`${props.pageNumber}`}
        </Text>
      </View>
    </View>
  );
}

function DrawerBookmarkRow(props: {
  theme: () => ThemeTokens;
  bookmark: () => BookmarkRecord;
  totalPages: number;
  onJump: () => void;
  onDelete: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  const delHovered = signal(false);
  const pageTitle = () => tr("common.pageNumber", { page: props.bookmark().page + 1 });
  const hasCustomLabel = () => {
    const raw = (props.bookmark().label || "").trim();
    return Boolean(raw && raw !== pageTitle());
  };
  return (
    <View
      focusable
      focusVisibleStyle={focusRingStyle(t())}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={props.onJump}
      style={{
        ...MOTION_INTERACTIVE,
        padding: 12,
        borderRadius: 10,
        backgroundColor: hovered() ? t().surface3 : t().surface2,
        borderWidth: 1,
        borderColor: hovered() ? t().borderStrong : t().borderHairline,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 14, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
          {hasCustomLabel() ? props.bookmark().label! : pageTitle()}
        </Text>
        <Text
          style={{
            fontSize: 12,
            color: t().textMuted,
            fontFamily: FONT_SANS,
            fontVariant: TABULAR_NUMS,
          }}
        >
          {tr("common.pageOfTotal", { page: props.bookmark().page + 1, total: props.totalPages })}
        </Text>
      </View>
      <View
        focusable
        focusVisibleStyle={focusRingStyle(t())}
        onMouseEnter={() => delHovered.set(true)}
        onMouseLeave={() => delHovered.set(false)}
        onPress={props.onDelete}
        style={{
          ...MOTION_INTERACTIVE,
          width: 32,
          height: 32,
          borderRadius: 8,
          backgroundColor: delHovered() ? t().dangerSoft : "transparent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <MaaiIcon name="trash" size={16} hover={delHovered()} color={delHovered() ? t().danger : t().textMuted} />
      </View>
    </View>
  );
}

function SwitchRow(props: {
  theme: () => ThemeTokens;
  label: string;
  desc?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 14, fontWeight: "500", color: props.theme().textPrimary, fontFamily: FONT_SANS }}>
          {props.label}
        </Text>
        <If when={props.desc}>
          <Text
            style={{
              fontSize: 12,
              lineHeight: 18,
              color: props.theme().textSecondary,
              fontFamily: FONT_SANS,
            }}
          >
            {props.desc}
          </Text>
        </If>
      </View>
      <Switch
        checked={props.checked}
        onChange={({ checked }) => props.onChange(checked)}
        trackStyle={{
          width: 44,
          height: 24,
          borderRadius: 12,
          padding: 2,
          backgroundColor: props.checked ? props.theme().accent : props.theme().surface3,
        }}
        thumbStyle={{
          width: 20,
          height: 20,
          borderRadius: 10,
          backgroundColor: "#ffffff",
          transform: props.checked ? "translateX(20px)" : "translateX(0px)",
        }}
      />
    </View>
  );
}

function SettingSlider(props: {
  theme: () => ThemeTokens;
  label: string;
  value: () => number;
  min: number;
  max: number;
  suffix: string;
  format?: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text style={{ fontSize: 13, color: props.theme().textPrimary, fontFamily: FONT_SANS }}>
          {props.label}
        </Text>
        <Text
          style={{
            fontSize: 13,
            fontWeight: "500",
            color: props.theme().textSecondary,
            fontFamily: FONT_SANS,
            fontVariant: TABULAR_NUMS,
          }}
        >
          {props.format ? props.format(props.value()) : `${props.value()}${props.suffix}`}
        </Text>
      </View>
      <Slider
        value={props.value()}
        min={props.min}
        max={props.max}
        onChange={({ value }) => props.onChange(Array.isArray(value) ? value[0] : value)}
        trackStyle={{ height: 24, justifyContent: "center" }}
        indicatorStyle={{ height: 4, borderRadius: 2, backgroundColor: props.theme().surface3 }}
        rangeStyle={{ height: 4, borderRadius: 2, backgroundColor: props.theme().accent }}
        thumbStyle={{ width: 16, height: 16, borderRadius: 8, backgroundColor: props.theme().accent }}
      />
    </View>
  );
}
