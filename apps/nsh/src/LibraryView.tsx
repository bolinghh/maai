import { cleanup, Clipboard, computed, effect, Image, keymap, safeArea, Scroll, signal, Text, View } from "nsh";
import type { ScrollRef, ViewStyle } from "nsh";
import { ContextMenu, Input, Menu, MenuItem, MenuSeparator, Switch, TitleBar, Tooltip } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { BackHandler } from "nsh/mobile";
import logoImg from "../assets/logo.png";
import type {
  BookRecord,
  BookmarkRecord,
  DiscoveredLanServer,
  GridDensity,
  LanStatus,
  LibraryPrefs,
  MetadataCandidate,
  PaletteId,
  RemoteEntry,
  RemoteSourceConfig,
  SeriesGroup,
  ShelfId,
  SortBy,
  ThemeMode,
  WebDavSyncConfig,
} from "./types";
import { callNative, coverUrlFor } from "./types";
import {
  focusRingStyle,
  FONT_SANS,
  MOTION_INTERACTIVE,
  PALETTES,
  TABULAR_NUMS,
  tooltipStyle,
  type ThemeTokens,
} from "./theme";
import { groupIntoSeries } from "./series";
import { MaaiIcon, type IconName } from "./Icons";
import { BatchEditModal, OrganizeLibraryModal } from "./LibraryModals";
import { WindowControls } from "./WindowControls";
import { appLocale, applyAppLocale, LOCALE_OPTIONS, tr } from "./i18n";
import {
  exportLibraryBackup,
  hapticSelection,
  hasDesktopApis,
  importLibraryBackup,
  isMac,
  isMobile,
  modKeyLabel,
  parseMaaiConnectUrl,
  pickWatchedFolder,
} from "./platform";

export interface LibraryViewProps {
  theme: () => ThemeTokens;
  themeMode: () => ThemeMode;
  isCompact: () => boolean;
  openSettingsTrigger?: () => number;
  localBaseUrl: () => string;
  books: () => BookRecord[];
  bookmarks: () => BookmarkRecord[];
  remoteSources: () => RemoteSourceConfig[];
  watchedFolders: () => string[];
  libraryPrefs: () => LibraryPrefs;
  webdavSync: () => WebDavSyncConfig;
  lan: () => LanStatus;
  importing: () => boolean;
  onSetTheme: (mode: ThemeMode, palette: PaletteId) => void;
  onUpdateLibraryPrefs: (patch: Partial<LibraryPrefs>) => void;
  onWebDavSyncChanged: (cfg: WebDavSyncConfig) => void;
  onWatchedFoldersChanged: (list: string[]) => void;
  onRefresh: () => Promise<void>;
  onReloadAll: () => Promise<void>;
  onOpenBook: (book: BookRecord, initialPage?: number) => void;
  onOpenRemoteBook: (sourceId: string, path: string) => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
  onImportPaths: (paths: string[]) => void;
  onToggleLan: (enable: boolean) => void;
  onRemoteSourcesChanged: (list: RemoteSourceConfig[]) => void;
  onOpenCommandPalette: () => void;
  onToast: (msg: string) => void;
}

const DENSITY_CARD_WIDTH: Record<GridDensity, number> = {
  compact: 152,
  comfortable: 184,
  spacious: 220,
};

function parentRemotePath(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleaned || cleaned === "/") return "";
  const idx = cleaned.lastIndexOf("/");
  if (idx <= 0) return "";
  return cleaned.slice(0, idx);
}

export function LibraryView(props: LibraryViewProps) {
  const t = () => props.theme();
  const prefs = () => props.libraryPrefs();

  const shelf = signal<ShelfId>("all");
  const activeTag = signal("");
  const sortBy = signal<SortBy>("recent");
  const search = signal("");
  const debouncedSearch = signal("");

  // 120ms debounced search for snappy typing across 1,000+ books
  let searchDebounceTimer: number | undefined;
  effect(() => {
    const raw = search();
    clearTimeout(searchDebounceTimer);
    if (!raw.trim()) {
      debouncedSearch.set("");
      return;
    }
    searchDebounceTimer = setTimeout(() => debouncedSearch.set(raw), 120);
  });
  cleanup(() => clearTimeout(searchDebounceTimer));

  // Measured main shelf width (for toolbar responsive breakpoints & mobile grid columns)
  const shelfContainerW = signal(isMobile ? 390 : 1060);
  const mobileFilterOpen = signal(false);
  const scanningLan = signal(false);
  const discoveredServers = signal<DiscoveredLanServer[]>([]);

  // Horizontal wheel-scroll support for "继续阅读" strip on compact windows
  let recentScrollRef: ScrollRef | undefined;
  const recentScrollX = signal(0);
  const recentScrollMaxX = signal(0);
  const recentViewportW = signal(960);
  const recentHovered = signal(false);

  // Progressive pagination for large libraries
  const visibleLimit = signal(72);

  // Drag & Drop overlay state
  const fileDragOver = signal(false);

  // Batch Multi-Select mode
  const selectMode = signal(false);
  const selectedIds = signal<string[]>([]);
  const batchEditOpen = signal(false);
  const organizeOpen = signal(false);
  const scrapingCovers = signal(false);

  // Modals
  const openSeries = signal<SeriesGroup | null>(null);
  const settingsOpen = signal(false);
  const statsOpen = signal(false);
  const clearConfirmOpen = signal(false);

  // WebDAV lightweight data sync form state
  const syncUrl = signal(props.webdavSync().url || "");
  const syncUser = signal(props.webdavSync().username || "");
  const syncPass = signal(props.webdavSync().password || "");
  const syncPath = signal(props.webdavSync().remotePath || "maai-sync.json");
  const syncAuto = signal(Boolean(props.webdavSync().autoSync));
  const syncTesting = signal(false);
  const syncBusy = signal(false);

  effect(() => {
    if (settingsOpen()) {
      const cfg = props.webdavSync();
      syncUrl.set(cfg.url || "");
      syncUser.set(cfg.username || "");
      syncPass.set(cfg.password || "");
      syncPath.set(cfg.remotePath || "maai-sync.json");
      syncAuto.set(Boolean(cfg.autoSync));
    }
  });

  const buildSyncConfig = (): WebDavSyncConfig => ({
    enabled: Boolean(syncUrl().trim()),
    url: syncUrl().trim(),
    username: syncUser().trim(),
    password: syncPass(),
    remotePath: syncPath().trim() || "maai-sync.json",
    autoSync: syncAuto(),
    lastSyncAt: props.webdavSync().lastSyncAt ?? 0,
  });

  const existingWebDavSource = computed(() =>
    props.remoteSources().find((r): r is Extract<RemoteSourceConfig, { kind: "webDav" }> => r.kind === "webDav")
  );

  const doSaveWebDavSync = async (silent = false) => {
    const cfg = buildSyncConfig();
    await callNative("save_webdav_sync", cfg as unknown as Record<string, unknown>);
    props.onWebDavSyncChanged(cfg);
    if (!silent) props.onToast(tr("settings.sync.saved"));
    return cfg;
  };

  const doTestWebDavSync = async () => {
    if (syncTesting()) return;
    syncTesting.set(true);
    try {
      const cfg = buildSyncConfig();
      await callNative("test_webdav_sync", cfg as unknown as Record<string, unknown>);
      props.onToast(tr("settings.sync.testOk"));
    } catch (err) {
      props.onToast(tr("settings.sync.testFailed", { err: String(err) }));
    } finally {
      syncTesting.set(false);
    }
  };

  const doRunWebDavSync = async (mode: "sync" | "push" | "pull") => {
    if (syncBusy()) return;
    syncBusy.set(true);
    try {
      const cfg = await doSaveWebDavSync(true);
      const res = await callNative<{
        updatedBooks: number;
        mergedBookmarks: number;
        syncedAt: number;
        config?: Partial<WebDavSyncConfig>;
      }>("run_webdav_sync", {
        ...(cfg as unknown as Record<string, unknown>),
        mode,
      });
      props.onWebDavSyncChanged({
        ...cfg,
        ...(res.config ?? {}),
        lastSyncAt: res.syncedAt,
      });
      if (mode !== "push") {
        await props.onReloadAll();
      }
      if (res.updatedBooks > 0 || res.mergedBookmarks > 0) {
        props.onToast(
          tr("settings.sync.done", {
            books: res.updatedBooks,
            bookmarks: res.mergedBookmarks,
          })
        );
      } else {
        props.onToast(tr("settings.sync.doneNoChanges"));
      }
    } catch (err) {
      props.onToast(tr("settings.sync.failed", { err: String(err) }));
    } finally {
      syncBusy.set(false);
    }
  };

  const formatLastSync = (ts?: number) => {
    if (!ts || ts <= 0) return tr("settings.sync.neverSynced");
    try {
      return tr("settings.sync.lastSynced", {
        time: new Date(ts).toLocaleString(appLocale(), {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }),
      });
    } catch {
      return tr("settings.sync.lastSynced", { time: new Date(ts).toISOString().slice(0, 16) });
    }
  };

  // Book Edit + Online Metadata Scrape modal
  const editBook = signal<BookRecord | null>(null);
  const editTitle = signal("");
  const editSeries = signal("");
  const editAuthor = signal("");
  const editTags = signal("");
  const editSummary = signal("");
  const scrapeQuery = signal("");
  const scrapeStatus = signal("");
  const scrapeResults = signal<MetadataCandidate[]>([]);

  // Remote NAS browser state
  const activeRemoteId = signal("");
  const remotePath = signal("");
  const remoteFiles = signal<RemoteEntry[]>([]);
  const newRemoteKind = signal<"webDav" | "smb" | "maaiServer">("webDav");
  const newRemoteName = signal("");
  const newRemoteUrl = signal("");
  const newRemoteShare = signal("manga");
  const newRemoteUser = signal("");
  const newRemotePass = signal("");

  // Hover states for header buttons
  const importHovered = signal(false);
  const moreHovered = signal(false);
  const kbdHovered = signal(false);
  const sortHovered = signal(false);
  const densityHovered = signal(false);
  const gridViewHovered = signal(false);
  const listViewHovered = signal(false);

  // Dynamic Escape handler for ALL modals + multi-select mode
  const hasAnyModalOpen = computed(
    () =>
      clearConfirmOpen() ||
      batchEditOpen() ||
      organizeOpen() ||
      editBook() !== null ||
      openSeries() !== null ||
      statsOpen() ||
      settingsOpen() ||
      selectMode()
  );

  let unbindModalEsc: (() => void) | undefined;
  effect(() => {
    unbindModalEsc?.();
    unbindModalEsc = undefined;
    if (!hasAnyModalOpen()) return;
    unbindModalEsc = keymap.bind(
      "escape",
      () => {
        if (clearConfirmOpen()) clearConfirmOpen.set(false);
        else if (batchEditOpen()) batchEditOpen.set(false);
        else if (organizeOpen()) organizeOpen.set(false);
        else if (editBook()) editBook.set(null);
        else if (openSeries()) openSeries.set(null);
        else if (statsOpen()) statsOpen.set(false);
        else if (settingsOpen()) settingsOpen.set(false);
        else if (selectMode()) {
          selectMode.set(false);
          selectedIds.set([]);
        }
      },
      { overFocused: true }
    );
  });
  cleanup(() => unbindModalEsc?.());

  const bookMap = computed(() => {
    const m = new Map<string, BookRecord>();
    for (const b of props.books()) m.set(b.id, b);
    return m;
  });

  const counts = computed(() => {
    let unread = 0,
      reading = 0,
      completed = 0,
      favorite = 0;
    let totalPages = 0,
      readPages = 0;
    const tags = new Map<string, number>();
    const formats = new Map<string, number>();
    for (const b of props.books()) {
      const done = b.pageCount > 0 && b.currentPage + 1 >= b.pageCount;
      if (done) completed++;
      else if (b.lastReadAt <= 0) unread++;
      else reading++;
      if (b.favorite) favorite++;
      totalPages += b.pageCount || 0;
      if (b.lastReadAt > 0 && b.pageCount > 0) {
        readPages += Math.min(b.pageCount, b.currentPage + 1);
      }
      const fmt = b.format.toUpperCase();
      formats.set(fmt, (formats.get(fmt) || 0) + 1);
      for (const tag of b.tags) tags.set(tag, (tags.get(tag) || 0) + 1);
    }
    const tagList = Array.from(tags.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const formatList = Array.from(formats.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);
    return {
      all: props.books().length,
      unread,
      reading,
      completed,
      favorite,
      bookmarks: props.bookmarks().length,
      totalPages,
      readPages,
      tagList,
      formatList,
    };
  });

  const recentBooks = computed(() =>
    props
      .books()
      .filter((b) => b.lastReadAt > 0)
      .sort((a, b) => b.lastReadAt - a.lastReadAt)
      .slice(0, 8)
  );
  const recentEffectiveMaxX = computed(() =>
    Math.max(
      recentScrollMaxX(),
      Math.max(0, recentBooks().length * 172 - 16 - recentViewportW())
    )
  );
  const recentHasOverflow = computed(() => recentEffectiveMaxX() > 2);

  const filteredBooks = computed(() => {
    const sh = shelf();
    const tg = activeTag();
    const q = debouncedSearch().trim().toLowerCase();
    return props.books().filter((b) => {
      const done = b.pageCount > 0 && b.currentPage + 1 >= b.pageCount;
      if (sh === "unread" && (done || b.lastReadAt > 0)) return false;
      if (sh === "reading" && (done || b.lastReadAt <= 0)) return false;
      if (sh === "completed" && !done) return false;
      if (sh === "favorite" && !b.favorite) return false;
      if (tg && !b.tags.includes(tg)) return false;
      if (q) {
        const hit =
          b.title.toLowerCase().includes(q) ||
          (b.series?.toLowerCase().includes(q) ?? false) ||
          (b.author?.toLowerCase().includes(q) ?? false) ||
          b.tags.some((x) => x.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
  });

  const seriesGroups = computed(() => groupIntoSeries(filteredBooks(), sortBy()));
  const visibleGroups = computed(() => seriesGroups().slice(0, visibleLimit()));
  const allSeriesCount = computed(() => groupIntoSeries(props.books(), "recent").length);

  // Stable fixed card width on desktop; proportional 2–3 column cards on compact/mobile viewports
  const gridGap = computed(() => (props.isCompact() ? 12 : prefs().gridDensity === "compact" ? 16 : 20));
  const activeCardWidth = computed(() => {
    if (props.isCompact()) {
      const avail = Math.max(280, shelfContainerW() - 32);
      const cols = avail < 460 ? 2 : avail < 680 ? 3 : 4;
      const gap = gridGap();
      return Math.max(120, Math.floor((avail - gap * (cols - 1)) / cols));
    }
    return DENSITY_CARD_WIDTH[prefs().gridDensity] ?? 184;
  });

  const organizeTargetBooks = computed(() => {
    const sel = selectedIds();
    if (sel.length > 0) {
      const set = new Set(sel);
      return props.books().filter((b) => set.has(b.id));
    }
    return filteredBooks();
  });

  const isGroupSelected = (g: SeriesGroup) => {
    const sel = new Set(selectedIds());
    return g.books.every((b) => sel.has(b.id));
  };

  const toggleGroupSelection = (g: SeriesGroup) => {
    const set = new Set(selectedIds());
    const allIn = g.books.every((b) => set.has(b.id));
    for (const b of g.books) {
      if (allIn) set.delete(b.id);
      else set.add(b.id);
    }
    selectedIds.set(Array.from(set));
  };

  const selectAllFiltered = () => {
    selectedIds.set(filteredBooks().map((b) => b.id));
  };

  const beginEdit = (book: BookRecord) => {
    editBook.set(book);
    editTitle.set(book.title);
    editSeries.set(book.series || "");
    editAuthor.set(book.author || "");
    editTags.set(book.tags.join(", "));
    editSummary.set(book.summary || "");
    scrapeQuery.set(book.series || book.title);
    scrapeResults.set([]);
    scrapeStatus.set("");
  };

  const saveEdit = async () => {
    const b = editBook();
    if (!b) return;
    const tags = editTags()
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    await callNative("update_book_meta", {
      bookId: b.id,
      title: editTitle().trim() || b.title,
      series: editSeries().trim(),
      author: editAuthor().trim(),
      summary: editSummary().trim(),
      tags,
    });
    editBook.set(null);
    await props.onRefresh();
    props.onToast(tr("toast.metaSaved"));
  };

  const writeComicInfo = async () => {
    const b = editBook();
    if (!b) return;
    const tags = editTags()
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await callNative("update_book_meta", {
        bookId: b.id,
        title: editTitle().trim() || b.title,
        series: editSeries().trim(),
        author: editAuthor().trim(),
        summary: editSummary().trim(),
        tags,
      });
      const res = await callNative<{ path: string }>("write_comic_info", { bookId: b.id });
      await props.onRefresh();
      props.onToast(tr("toast.comicInfoWritten", { path: res.path }));
    } catch (err) {
      props.onToast(tr("toast.comicInfoFailed", { err: String(err) }));
    }
  };

  const doScrape = async (source: "bangumi" | "anilist") => {
    const q = scrapeQuery().trim();
    if (!q) return;
    scrapeStatus.set(tr("toast.scrapingSource", { source: source === "bangumi" ? "Bangumi" : "AniList" }));
    try {
      const res = await callNative<MetadataCandidate[]>("scrape_metadata", { query: q, source });
      scrapeResults.set(res.slice(0, 6));
      scrapeStatus.set(tr("toast.scrapeFound", { count: res.length }));
    } catch (err) {
      scrapeStatus.set(tr("toast.scrapeFailed", { err: String(err) }));
    }
  };

  const applyCandidate = async (c: MetadataCandidate) => {
    editTitle.set(c.title);
    if (c.series) editSeries.set(c.series);
    if (c.author) editAuthor.set(c.author);
    if (c.summary) editSummary.set(c.summary);
    if (c.tags.length) editTags.set(c.tags.join(", "));
    scrapeStatus.set(tr("toast.metaFilled"));
    const b = editBook();
    if (b && c.coverUrl) {
      void callNative("save_metadata_cover", { url: c.coverUrl, bookId: b.id })
        .then(() => props.onRefresh())
        .catch(() => {});
    }
  };

  const doAutoScrapeCovers = async () => {
    if (scrapingCovers()) return;
    const allGroups = groupIntoSeries(props.books(), "title");
    const missing = allGroups
      .filter((g) => !g.rep.coverId)
      .map((g) => ({ name: g.name, bookIds: g.books.map((b) => b.id) }));
    if (missing.length === 0) {
      props.onToast(tr("toast.allCoversExist"));
      return;
    }
    scrapingCovers.set(true);
    props.onToast(tr("toast.scrapingCoversBg", { count: missing.length }));
    try {
      const res = await callNative<{ matched: number; total: number }>("scrape_missing_covers", {
        groups: missing,
      });
      await props.onRefresh();
      props.onToast(tr("toast.coversDone", { matched: res.matched, total: res.total }));
    } catch (err) {
      props.onToast(tr("toast.coversFailed", { err: String(err) }));
    } finally {
      scrapingCovers.set(false);
    }
  };

  const browseRemote = async (sourceId: string, path: string) => {
    try {
      const list = await callNative<RemoteEntry[]>("browse_remote", { sourceId, path });
      activeRemoteId.set(sourceId);
      remotePath.set(path || "/");
      remoteFiles.set(list);
    } catch (err) {
      props.onToast(tr("toast.remoteConnectFailed", { err: String(err) }));
    }
  };

  const addRemote = async () => {
    const name = newRemoteName().trim();
    const url = newRemoteUrl().trim();
    if (!name || !url) {
      props.onToast(tr("toast.remoteNeedFields"));
      return;
    }
    const id = `rm-${Date.now().toString(36)}`;
    const kind = newRemoteKind();
    const cfg: RemoteSourceConfig =
      kind === "smb"
        ? {
            kind: "smb",
            id,
            name,
            host: url,
            share: newRemoteShare().trim() || "manga",
            username: newRemoteUser().trim() || undefined,
            password: newRemotePass() || undefined,
            basePath: "",
          }
        : kind === "maaiServer"
        ? { kind: "maaiServer", id, name, baseUrl: url, token: newRemotePass() }
        : {
            kind: "webDav",
            id,
            name,
            baseUrl: url,
            username: newRemoteUser().trim() || undefined,
            password: newRemotePass() || undefined,
          };
    try {
      const all = await callNative<RemoteSourceConfig[]>(
        "save_remote_source",
        cfg as unknown as Record<string, unknown>
      );
      props.onRemoteSourcesChanged(all);
      newRemoteName.set("");
      newRemoteUrl.set("");
      newRemotePass.set("");
      props.onToast(tr("toast.remoteAdded", { name }));
    } catch (err) {
      props.onToast(tr("toast.saveFailed", { err: String(err) }));
    }
  };

  // Allow macOS App Menu "Preferences… (⌘,)" to open settings modal
  let lastSettingsTrigger = props.openSettingsTrigger ? props.openSettingsTrigger() : 0;
  effect(() => {
    const next = props.openSettingsTrigger ? props.openSettingsTrigger() : 0;
    if (next !== lastSettingsTrigger) {
      lastSettingsTrigger = next;
      settingsOpen.set(true);
    }
  });

  // Android system back button: dismiss modals, drawers, selection mode, or sub-views cleanly
  const unsubLibBack = BackHandler.on("press", () => {
    if (mobileFilterOpen()) {
      mobileFilterOpen.set(false);
      return true;
    }
    if (clearConfirmOpen()) {
      clearConfirmOpen.set(false);
      return true;
    }
    if (editBook()) {
      editBook.set(null);
      return true;
    }
    if (batchEditOpen()) {
      batchEditOpen.set(false);
      return true;
    }
    if (organizeOpen()) {
      organizeOpen.set(false);
      return true;
    }
    if (statsOpen()) {
      statsOpen.set(false);
      return true;
    }
    if (settingsOpen()) {
      settingsOpen.set(false);
      return true;
    }
    if (openSeries()) {
      openSeries.set(null);
      return true;
    }
    if (selectMode()) {
      selectMode.set(false);
      selectedIds.set([]);
      return true;
    }
    if (shelf() === "remote" && activeRemoteId() && canGoUpRemote()) {
      void browseRemote(activeRemoteId(), parentRemotePath(remotePath()));
      return true;
    }
    if (shelf() !== "all" || activeTag()) {
      shelf.set("all");
      activeTag.set("");
      return true;
    }
    return false;
  });
  cleanup(unsubLibBack);

  const scanLanServers = async () => {
    if (scanningLan()) return;
    scanningLan.set(true);
    props.onToast(tr("platform.lan.scanning"));
    try {
      const res = await callNative<{ servers: DiscoveredLanServer[] }>("discover_lan_servers", {
        timeoutMs: 2200,
      });
      const list = res.servers ?? [];
      discoveredServers.set(list);
      if (list.length === 0) {
        props.onToast(tr("platform.lan.scanNone"));
      } else {
        props.onToast(tr("platform.lan.scanFound", { count: list.length }));
      }
    } catch (err) {
      props.onToast(String(err));
    } finally {
      scanningLan.set(false);
    }
  };

  const connectDiscoveredServer = async (srv: DiscoveredLanServer) => {
    const cfg: RemoteSourceConfig = {
      kind: "maaiServer",
      id: `lan-${Date.now().toString(36)}`,
      name: srv.name,
      baseUrl: srv.baseUrl,
      token: newRemotePass().trim(),
    };
    try {
      const all = await callNative<RemoteSourceConfig[]>("save_remote_source", cfg as unknown as Record<string, unknown>);
      props.onRemoteSourcesChanged(all);
      props.onToast(tr("platform.lan.pairingAdded", { name: srv.name }));
      void browseRemote(cfg.id, "");
    } catch (err) {
      props.onToast(tr("toast.saveFailed", { err: String(err) }));
    }
  };

  const copyLanPairingUri = async () => {
    const uri = props.lan().pairingUri;
    if (!uri) return;
    try {
      await Clipboard.writeText(uri);
      props.onToast(tr("platform.lan.pairingCopied"));
    } catch (err) {
      props.onToast(String(err));
    }
  };

  const pastePairingFromClipboard = async () => {
    try {
      const clip = await Clipboard.readText();
      const parsed = parseMaaiConnectUrl(clip);
      if (!parsed) {
        props.onToast(tr("platform.lan.pairingInvalid"));
        return;
      }
      const all = await callNative<RemoteSourceConfig[]>("save_remote_source", parsed as unknown as Record<string, unknown>);
      props.onRemoteSourcesChanged(all);
      props.onToast(tr("platform.lan.pairingAdded", { name: parsed.name }));
      void browseRemote(parsed.id, "");
    } catch (err) {
      props.onToast(String(err));
    }
  };

  const doBackup = async () => {
    try {
      const r = await exportLibraryBackup();
      if (!r.cancelled) {
        props.onToast(
          r.copiedToClipboard
            ? tr("platform.backup.savedMobile")
            : tr("toast.backupExported", { path: r.path ?? "" })
        );
      }
    } catch (err) {
      props.onToast(tr("toast.backupFailed", { err: String(err) }));
    }
  };

  const doRestoreBackup = async () => {
    try {
      const r = await importLibraryBackup();
      if (!r.cancelled) {
        await props.onReloadAll();
        props.onToast(tr("toast.backupRestored", { books: r.books ?? 0, bookmarks: r.bookmarks ?? 0 }));
      }
    } catch (err) {
      props.onToast(tr("toast.restoreFailed", { err: String(err) }));
    }
  };

  const doClearCache = async () => {
    await callNative("clear_cache");
    props.onToast(tr("toast.cacheCleared"));
  };

  const doClearShelf = async () => {
    clearConfirmOpen.set(false);
    await callNative("clear_all_books");
    await props.onRefresh();
    props.onToast(tr("toast.shelfCleared"));
  };

  const doReveal = async (path: string) => {
    if (!hasDesktopApis) return;
    try {
      await callNative("reveal_in_explorer", { path });
    } catch (err) {
      props.onToast(tr("toast.revealFailed", { err: String(err) }));
    }
  };

  const doAddWatchedFolder = async () => {
    if (!hasDesktopApis) return;
    try {
      const res = await pickWatchedFolder();
      if (!res.cancelled) {
        if (res.folders) props.onWatchedFoldersChanged(res.folders);
        await props.onRefresh();
        props.onToast(tr("toast.watchAdded", { count: res.importedCount ?? 0 }));
      }
    } catch (err) {
      props.onToast(tr("toast.watchAddFailed", { err: String(err) }));
    }
  };

  const doRemoveWatchedFolder = async (path: string) => {
    try {
      const res = await callNative<{ folders: string[] }>("remove_watched_folder", { path });
      props.onWatchedFoldersChanged(res.folders);
      props.onToast(tr("toast.watchRemoved"));
    } catch (err) {
      props.onToast(tr("toast.removeFailed", { err: String(err) }));
    }
  };

  const doRescanWatched = async () => {
    props.onToast(tr("toast.watchScanning"));
    try {
      const res = await callNative<{ importedCount: number }>("rescan_watched_folders");
      await props.onRefresh();
      props.onToast(tr("toast.watchScanDone", { count: res.importedCount }));
    } catch (err) {
      props.onToast(tr("toast.scanFailed", { err: String(err) }));
    }
  };

  const toggleFavForBooks = async (list: BookRecord[]) => {
    for (const b of list) {
      await callNative("toggle_favorite", { bookId: b.id });
    }
    await props.onRefresh();
  };

  const resetProgressForBooks = async (list: BookRecord[]) => {
    for (const b of list) {
      await callNative("reset_progress", { bookId: b.id });
    }
    await props.onRefresh();
    props.onToast(tr("toast.progressReset"));
  };

  const deleteBooksFromShelf = async (list: BookRecord[]) => {
    await callNative("batch_delete_books", { ids: list.map((b) => b.id) });
    await props.onRefresh();
    props.onToast(list.length > 1 ? tr("toast.removedSeries", { count: list.length }) : tr("toast.removedBook"));
  };

  const batchRemoveSelected = async () => {
    const ids = selectedIds();
    if (!ids.length) return;
    await callNative("batch_delete_books", { ids });
    selectedIds.set([]);
    selectMode.set(false);
    await props.onRefresh();
    props.onToast(tr("toast.batchRemoved", { count: ids.length }));
  };

  const cycleDensity = () => {
    const order: GridDensity[] = ["compact", "comfortable", "spacious"];
    const idx = order.indexOf(prefs().gridDensity);
    const next = order[(idx + 1) % order.length]!;
    props.onUpdateLibraryPrefs({ gridDensity: next });
  };

  const densityLabel = computed(() =>
    prefs().gridDensity === "compact"
      ? tr("lib.density.compact")
      : prefs().gridDensity === "spacious"
      ? tr("lib.density.spacious")
      : tr("lib.density.comfortable")
  );

  const isBookshelfView = computed(() => shelf() !== "remote" && shelf() !== "bookmarks");

  const menuPopupStyle = (): ViewStyle => ({
    borderRadius: 12,
    backgroundColor: t().surface1,
    borderWidth: 1,
    borderColor: t().borderStrong,
    boxShadow: t().shadowOverlay,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 6,
    paddingRight: 6,
    minWidth: 208,
  });

  const canGoUpRemote = computed(() => {
    const cur = remotePath().replace(/\\/g, "/").replace(/\/+$/, "");
    return Boolean(activeRemoteId() && cur && cur !== "/");
  });

  const readPct = computed(() =>
    counts().totalPages > 0 ? Math.min(100, Math.round((counts().readPages / counts().totalPages) * 100)) : 0
  );

  return (
    <View
      onFileDragEnter={() => fileDragOver.set(true)}
      onFileDragLeave={() => fileDragOver.set(false)}
      onFileDrop={(e) => {
        fileDragOver.set(false);
        if (e.uris && e.uris.length > 0) {
          props.onImportPaths(e.uris);
        }
      }}
      style={{ flex: 1, flexDirection: "row", backgroundColor: t().canvas, position: "relative" }}
    >
      {/* ==================== LEFT SIDEBAR (DESKTOP ONLY, 248px, macOS traffic-light safe) ==================== */}
      <If when={!props.isCompact()}>
        <View
          style={{
            width: 248,
            flexShrink: 0,
            backgroundColor: t().surface1,
            borderRightWidth: 1,
            borderColor: t().borderHairline,
          }}
        >
          {/* Integrated Brand TitleBar (draggable window region; respects macOS traffic lights) */}
          <TitleBar
            style={{
              height: 56,
              borderBottomWidth: 1,
              borderColor: t().borderHairline,
              alignItems: "center",
            }}
          >
            <View
              style={{
                flex: 1,
                paddingLeft: isMac ? Math.max(16, titleBar().left + 10) : 16,
                paddingRight: 16,
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
              }}
            >
              <Image src={logoImg} style={{ width: 26, height: 26, borderRadius: 7, objectFit: "cover" }} />
              <View style={{ gap: 0, minWidth: 0, flexShrink: 1 }}>
                <Text
                  style={{
                    fontSize: 15,
                    fontWeight: "600",
                    color: t().textPrimary,
                    fontFamily: FONT_SANS,
                    numberOfLines: 1,
                  }}
                >
                  Maai
                </Text>
                <Text
                  style={{
                    fontSize: 11,
                    color: t().textMuted,
                    fontFamily: FONT_SANS,
                    numberOfLines: 1,
                  }}
                >
                  {tr("brand.subtitle")}
                </Text>
              </View>
            </View>
          </TitleBar>

        <View style={{ flex: 1, paddingLeft: 16, paddingRight: 16, paddingBottom: 16, paddingTop: 16 }}>
          {/* Smart Shelves */}
          <View style={{ gap: 2 }}>
            <Text
              style={{
                fontSize: 12,
                fontWeight: "500",
                color: t().textMuted,
                fontFamily: FONT_SANS,
                paddingLeft: 10,
                paddingBottom: 8,
              }}
            >
              {tr("lib.section.shelf")}
            </Text>
          <SidebarRow
            theme={t}
            icon="grid"
            label={tr("lib.shelf.all")}
            count={counts().all}
            active={shelf() === "all" && !activeTag()}
            onPress={() => {
              shelf.set("all");
              activeTag.set("");
              visibleLimit.set(72);
            }}
          />
          <SidebarRow
            theme={t}
            icon="clock"
            label={tr("lib.shelf.reading")}
            count={counts().reading}
            active={shelf() === "reading"}
            onPress={() => {
              shelf.set("reading");
              activeTag.set("");
              visibleLimit.set(72);
            }}
          />
          <SidebarRow
            theme={t}
            icon="book-open"
            label={tr("lib.shelf.unread")}
            count={counts().unread}
            active={shelf() === "unread"}
            onPress={() => {
              shelf.set("unread");
              activeTag.set("");
              visibleLimit.set(72);
            }}
          />
          <SidebarRow
            theme={t}
            icon="check"
            label={tr("lib.shelf.completed")}
            count={counts().completed}
            active={shelf() === "completed"}
            onPress={() => {
              shelf.set("completed");
              activeTag.set("");
              visibleLimit.set(72);
            }}
          />
          <SidebarRow
            theme={t}
            icon="star"
            label={tr("lib.shelf.favorite")}
            count={counts().favorite}
            active={shelf() === "favorite"}
            onPress={() => {
              shelf.set("favorite");
              activeTag.set("");
              visibleLimit.set(72);
            }}
          />
          <SidebarRow
            theme={t}
            icon="bookmark"
            label={tr("lib.shelf.bookmarks")}
            count={counts().bookmarks}
            active={shelf() === "bookmarks"}
            onPress={() => {
              shelf.set("bookmarks");
              activeTag.set("");
            }}
          />
          <SidebarRow
            theme={t}
            icon="server"
            label={tr("lib.shelf.remote")}
            count={props.remoteSources().length}
            active={shelf() === "remote"}
            onPress={() => {
              shelf.set("remote");
              activeTag.set("");
            }}
          />
        </View>

        {/* Tags */}
        <View style={{ flex: 1, paddingTop: 24 }}>
          <If when={counts().tagList.length > 0}>
            <Text
              style={{
                fontSize: 12,
                fontWeight: "500",
                color: t().textMuted,
                fontFamily: FONT_SANS,
                paddingLeft: 10,
                paddingBottom: 8,
              }}
            >
              {tr("lib.section.tags")}
            </Text>
            <Scroll style={{ flex: 1 }}>
              <View style={{ gap: 2 }}>
                <Each of={counts().tagList} key={(x) => x.name}>
                  {(tag) => (
                    <SidebarRow
                      theme={t}
                      icon="tag"
                      label={tag().name}
                      count={tag().count}
                      active={activeTag() === tag().name}
                      onPress={() => {
                        shelf.set("all");
                        activeTag.set(activeTag() === tag().name ? "" : tag().name);
                        visibleLimit.set(72);
                      }}
                    />
                  )}
                </Each>
              </View>
            </Scroll>
          </If>
        </View>

        {/* Bottom Footer: Settings */}
        <View style={{ borderTopWidth: 1, borderColor: t().borderHairline, paddingTop: 12 }}>
          <SidebarRow
            theme={t}
            icon="settings"
            label={tr("lib.settings")}
            count={0}
            active={settingsOpen()}
            dot={props.lan().running || props.watchedFolders().length > 0 ? t().success : undefined}
            onPress={() => settingsOpen.set(true)}
          />
        </View>
        </View>
      </View>
      </If>

      {/* ==================== RIGHT MAIN AREA ==================== */}
      <View
        style={{ flex: 1, minWidth: 0, flexShrink: 1, flexDirection: "column", overflow: "hidden" }}
        onLayout={(e) => {
          if (e.bounds.size.width > 200) shelfContainerW.set(e.bounds.size.width);
        }}
      >
        {/* Mobile Compact Header (safeArea top + filter button + search + direct import) */}
        <If when={props.isCompact()}>
          <View
            style={{
              paddingTop: safeArea().top + 8,
              paddingBottom: 10,
              paddingLeft: 14,
              paddingRight: 14,
              backgroundColor: t().canvas,
              borderBottomWidth: 1,
              borderColor: t().borderHairline,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            <If when={isBookshelfView()}>
              <View
                focusable
                focusVisibleStyle={focusRingStyle(t())}
                onPress={() => {
                  hapticSelection();
                  mobileFilterOpen.set(true);
                }}
                style={{
                  ...MOTION_INTERACTIVE,
                  width: 44,
                  height: 44,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: shelf() !== "all" || activeTag() ? t().accent : t().border,
                  backgroundColor: shelf() !== "all" || activeTag() ? t().chipActiveBg : t().surface1,
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <MaaiIcon
                  name="sliders"
                  size={18}
                  color={shelf() !== "all" || activeTag() ? t().chipActiveText : t().textPrimary}
                />
              </View>
            </If>

            <View
              style={{
                flex: 1,
                minWidth: 0,
                height: 44,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: t().border,
                backgroundColor: t().surface1,
                paddingLeft: 12,
                paddingRight: 8,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
              }}
            >
              <MaaiIcon name="search" size={16} color={t().textMuted} />
              <Input
                value={search()}
                onChange={(e) => {
                  search.set(e.value);
                  visibleLimit.set(72);
                }}
                placeholder={tr("lib.search.short")}
                style={{
                  flex: 1,
                  minWidth: 40,
                  height: 36,
                  borderWidth: 0,
                  backgroundColor: "transparent",
                  color: t().textPrimary,
                  fontSize: 14,
                  fontFamily: FONT_SANS,
                }}
              />
              <If when={search().length > 0}>
                <View
                  onPress={() => {
                    search.set("");
                    debouncedSearch.set("");
                    visibleLimit.set(72);
                  }}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 6,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <MaaiIcon name="x" size={14} color={t().textMuted} />
                </View>
              </If>
            </View>

            <View
              focusable
              focusVisibleStyle={focusRingStyle(t())}
              onPress={() => {
                hapticSelection();
                props.onImportFiles();
              }}
              style={{
                ...MOTION_INTERACTIVE,
                width: 44,
                height: 44,
                borderRadius: 10,
                backgroundColor: t().accent,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <MaaiIcon name="plus" size={20} color={t().accentInk} />
            </View>
          </View>
        </If>

        {/* Integrated Desktop Custom TitleBar Toolbar (56px, in-flow WindowControls never overlap!) */}
        <If when={!props.isCompact()}>
        <TitleBar
          style={{
            height: 56,
            backgroundColor: t().canvas,
            borderBottomWidth: 1,
            borderColor: t().borderHairline,
            alignItems: "center",
          }}
        >
          <View
            style={{
              flex: 1,
              minWidth: 0,
              flexShrink: 1,
              height: "100%",
              paddingLeft: shelfContainerW() < 740 ? 12 : 20,
              paddingRight: 0,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: shelfContainerW() < 740 ? 8 : 12,
              overflow: "hidden",
            }}
          >
          {/* Flexible Search Box (shrinks gracefully on narrow windows so controls never collide) */}
          <View
            style={{
              flex: 1,
              minWidth: 88,
              maxWidth: 320,
              flexShrink: 1,
              height: 36,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: t().border,
              backgroundColor: t().surface1,
              paddingLeft: 10,
              paddingRight: 6,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              overflow: "hidden",
            }}
          >
            <MaaiIcon name="search" size={16} color={t().textMuted} />
            <Input
              value={search()}
              onChange={(e) => {
                search.set(e.value);
                visibleLimit.set(72);
              }}
              placeholder={
                shelfContainerW() < 700
                  ? tr("lib.search.short")
                  : shelfContainerW() < 800
                  ? tr("lib.search.medium")
                  : tr("lib.search.full")
              }
              style={{
                flex: 1,
                minWidth: 40,
                flexShrink: 1,
                height: 32,
                borderWidth: 0,
                backgroundColor: "transparent",
                color: t().textPrimary,
                fontSize: 13,
                fontFamily: FONT_SANS,
              }}
            />
            <If when={search().length > 0}>
              <View
                focusable
                focusVisibleStyle={focusRingStyle(t())}
                onPress={() => {
                  search.set("");
                  debouncedSearch.set("");
                  visibleLimit.set(72);
                }}
                style={{
                  ...MOTION_INTERACTIVE,
                  width: 22,
                  height: 22,
                  borderRadius: 4,
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <MaaiIcon name="x" size={14} color={t().textMuted} />
              </View>
            </If>
            <If when={!isMobile && shelfContainerW() >= 900}>
              <View
                focusable
                focusVisibleStyle={focusRingStyle(t())}
                onMouseEnter={() => kbdHovered.set(true)}
                onMouseLeave={() => kbdHovered.set(false)}
                onPress={props.onOpenCommandPalette}
                tooltip={
                  <Tooltip placement="bottom" delay={260} style={tooltipStyle(t())}>
                    <Text style={{ fontSize: 12, color: "#f4f4f5", fontFamily: FONT_SANS }}>
                      {tr("lib.cmdTooltip")}
                    </Text>
                  </Tooltip>
                }
                style={{
                  ...MOTION_INTERACTIVE,
                  height: 22,
                  paddingLeft: 6,
                  paddingRight: 6,
                  borderRadius: 4,
                  backgroundColor: kbdHovered() ? t().surface3 : t().surface2,
                  borderWidth: 1,
                  borderColor: t().borderHairline,
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <Text style={{ fontSize: 11, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                  {modKeyLabel("k")}
                </Text>
              </View>
            </If>
          </View>

          {/* Right Action Cluster + In-Flow Native Window Controls */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              height: "100%",
              gap: shelfContainerW() < 740 ? 6 : 8,
              flexShrink: 0,
            }}
          >
            <If when={isBookshelfView()}>
              <Menu
                placement="bottom"
                align="end"
                offset={6}
                popupStyle={menuPopupStyle()}
                trigger={
                  <View
                    onMouseEnter={() => sortHovered.set(true)}
                    onMouseLeave={() => sortHovered.set(false)}
                    style={{
                      ...MOTION_INTERACTIVE,
                      height: 36,
                      paddingLeft: 12,
                      paddingRight: 10,
                      borderRadius: 8,
                      backgroundColor: sortHovered() ? t().surface2 : t().surface1,
                      borderWidth: 1,
                      borderColor: sortHovered() ? t().borderStrong : t().border,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
                      {sortBy() === "title" ? tr("lib.sort.title") : sortBy() === "added" ? tr("lib.sort.added") : tr("lib.sort.recent")}
                    </Text>
                    <MaaiIcon name="chevron-down" size={14} hover={sortHovered()} color={t().textMuted} />
                  </View>
                }
              >
                <MenuEntry theme={t} icon={sortBy() === "recent" ? "check" : "clock"} label={tr("lib.sort.recent")} onSelect={() => sortBy.set("recent")} />
                <MenuEntry theme={t} icon={sortBy() === "title" ? "check" : "book-open"} label={tr("lib.sort.titleFull")} onSelect={() => sortBy.set("title")} />
                <MenuEntry theme={t} icon={sortBy() === "added" ? "check" : "plus"} label={tr("lib.sort.addedFull")} onSelect={() => sortBy.set("added")} />
              </Menu>

              <If when={prefs().viewMode === "grid" && shelfContainerW() >= 820}>
                <View
                  onMouseEnter={() => densityHovered.set(true)}
                  onMouseLeave={() => densityHovered.set(false)}
                  onPress={cycleDensity}
                  tooltip={
                    <Tooltip placement="bottom" delay={260} style={tooltipStyle(t())}>
                      <Text style={{ fontSize: 12, color: "#f4f4f5", fontFamily: FONT_SANS }}>
                        {tr("lib.density.tooltip")}
                      </Text>
                    </Tooltip>
                  }
                  style={{
                    ...MOTION_INTERACTIVE,
                    height: 36,
                    paddingLeft: 12,
                    paddingRight: 12,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: densityHovered() ? t().borderStrong : t().border,
                    backgroundColor: densityHovered() ? t().surface2 : t().surface1,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: "500", color: t().textSecondary, fontFamily: FONT_SANS }}>
                    {densityLabel()}
                  </Text>
                </View>
              </If>

              {/* Grid / List toggle (moves into overflow menu on narrow windows < 700px) */}
              <If when={shelfContainerW() >= 700}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    height: 36,
                    padding: 4,
                    borderRadius: 8,
                    backgroundColor: t().surface2,
                    borderWidth: 1,
                    borderColor: t().borderHairline,
                    gap: 2,
                  }}
                >
                  <View
                    focusable
                    focusVisibleStyle={focusRingStyle(t())}
                    onMouseEnter={() => gridViewHovered.set(true)}
                    onMouseLeave={() => gridViewHovered.set(false)}
                    onPress={() => props.onUpdateLibraryPrefs({ viewMode: "grid" })}
                    tooltip={
                      <Tooltip placement="bottom" delay={260} style={tooltipStyle(t())}>
                        <Text style={{ fontSize: 12, color: "#f4f4f5", fontFamily: FONT_SANS }}>{tr("lib.view.grid")}</Text>
                      </Tooltip>
                    }
                    style={{
                      ...MOTION_INTERACTIVE,
                      width: 28,
                      height: 28,
                      borderRadius: 6,
                      backgroundColor: prefs().viewMode === "grid" ? t().surface1 : "transparent",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <MaaiIcon
                      name="grid"
                      size={16}
                      hover={gridViewHovered()}
                      color={prefs().viewMode === "grid" ? t().textPrimary : t().textMuted}
                    />
                  </View>
                  <View
                    focusable
                    focusVisibleStyle={focusRingStyle(t())}
                    onMouseEnter={() => listViewHovered.set(true)}
                    onMouseLeave={() => listViewHovered.set(false)}
                    onPress={() => props.onUpdateLibraryPrefs({ viewMode: "list" })}
                    tooltip={
                      <Tooltip placement="bottom" delay={260} style={tooltipStyle(t())}>
                        <Text style={{ fontSize: 12, color: "#f4f4f5", fontFamily: FONT_SANS }}>{tr("lib.view.list")}</Text>
                      </Tooltip>
                    }
                    style={{
                      ...MOTION_INTERACTIVE,
                      width: 28,
                      height: 28,
                      borderRadius: 6,
                      backgroundColor: prefs().viewMode === "list" ? t().surface1 : "transparent",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <MaaiIcon
                      name="list"
                      size={16}
                      hover={listViewHovered()}
                      color={prefs().viewMode === "list" ? t().textPrimary : t().textMuted}
                    />
                  </View>
                </View>

                <View
                  style={{
                    width: 1,
                    height: 20,
                    backgroundColor: t().borderHairline,
                    marginLeft: 2,
                    marginRight: 2,
                  }}
                />
              </If>
            </If>

            {/* Primary Import Menu */}
            <Menu
              placement="bottom"
              align="end"
              offset={6}
              popupStyle={menuPopupStyle()}
              trigger={
                <View
                  focusable
                  focusVisibleStyle={focusRingStyle(t())}
                  onMouseEnter={() => importHovered.set(true)}
                  onMouseLeave={() => importHovered.set(false)}
                  style={{
                    ...MOTION_INTERACTIVE,
                    height: 36,
                    paddingLeft: shelfContainerW() < 740 ? 10 : 12,
                    paddingRight: shelfContainerW() < 740 ? 10 : 12,
                    borderRadius: 8,
                    backgroundColor: t().accent,
                    opacity: importHovered() ? 0.92 : 1,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <MaaiIcon name="plus" size={16} hover={importHovered()} color={t().accentInk} />
                  <Text style={{ fontSize: 13, fontWeight: "500", color: t().accentInk, fontFamily: FONT_SANS }}>
                    {props.importing()
                      ? tr("lib.import.busy")
                      : shelfContainerW() < 740
                      ? tr("lib.import.short")
                      : tr("lib.import.full")}
                  </Text>
                  <MaaiIcon name="chevron-down" size={14} hover={importHovered()} color={t().accentInk} />
                </View>
              }
            >
              <MenuEntry theme={t} icon="book-open" label={tr("lib.import.files")} onSelect={props.onImportFiles} />
              <MenuEntry theme={t} icon="folder-plus" label={tr("lib.import.folder")} onSelect={props.onImportFolder} />
              <MenuSeparator style={{ height: 1, backgroundColor: t().borderHairline, marginTop: 4, marginBottom: 4 }} />
              <MenuEntry theme={t} icon="folder" label={tr("lib.import.manageWatch")} onSelect={() => settingsOpen.set(true)} />
            </Menu>

            {/* Overflow Menu */}
            <Menu
              placement="bottom"
              align="end"
              offset={6}
              popupStyle={menuPopupStyle()}
              trigger={
                <View
                  onMouseEnter={() => moreHovered.set(true)}
                  onMouseLeave={() => moreHovered.set(false)}
                  tooltip={
                    <Tooltip placement="bottom" delay={260} style={tooltipStyle(t())}>
                      <Text style={{ fontSize: 12, color: "#f4f4f5", fontFamily: FONT_SANS }}>
                        {tr("lib.more.tooltip")}
                      </Text>
                    </Tooltip>
                  }
                  style={{
                    ...MOTION_INTERACTIVE,
                    width: 36,
                    height: 36,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: moreHovered() ? t().borderStrong : t().border,
                    backgroundColor: moreHovered() ? t().surface2 : t().surface1,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <MaaiIcon name="more-horizontal" size={16} hover={moreHovered()} color={t().textPrimary} />
                </View>
              }
            >
              <If when={isBookshelfView() && shelfContainerW() < 700}>
                <MenuEntry
                  theme={t}
                  icon={prefs().viewMode === "grid" ? "list" : "grid"}
                  label={prefs().viewMode === "grid" ? tr("lib.view.switchToList") : tr("lib.view.switchToGrid")}
                  onSelect={() =>
                    props.onUpdateLibraryPrefs({ viewMode: prefs().viewMode === "grid" ? "list" : "grid" })
                  }
                />
              </If>
              <MenuEntry theme={t} icon="bar-chart" label={tr("lib.more.stats")} onSelect={() => statsOpen.set(true)} />
              <MenuEntry
                theme={t}
                icon="list-checks"
                label={selectMode() ? tr("lib.more.selectOff") : tr("lib.more.selectOn")}
                onSelect={() => {
                  const next = !selectMode();
                  selectMode.set(next);
                  if (!next) selectedIds.set([]);
                }}
              />
              <MenuEntry
                theme={t}
                icon="folder-open"
                label={tr("lib.more.organize")}
                onSelect={() => organizeOpen.set(true)}
              />
              <MenuEntry
                theme={t}
                icon="image"
                label={scrapingCovers() ? tr("lib.more.scrapingCovers") : tr("lib.more.scrapeCovers")}
                onSelect={() => void doAutoScrapeCovers()}
              />
              <MenuSeparator style={{ height: 1, backgroundColor: t().borderHairline, marginTop: 4, marginBottom: 4 }} />
              <MenuEntry theme={t} icon="download" label={tr("lib.more.backup")} onSelect={() => void doBackup()} />
              <MenuEntry theme={t} icon="upload" label={tr("lib.more.restore")} onSelect={() => void doRestoreBackup()} />
              <MenuEntry theme={t} icon="hard-drive" label={tr("lib.more.clearCache")} onSelect={() => void doClearCache()} />
              <MenuSeparator style={{ height: 1, backgroundColor: t().borderHairline, marginTop: 4, marginBottom: 4 }} />
              <MenuEntry
                theme={t}
                icon="trash"
                label={tr("lib.more.clearShelf")}
                danger
                onSelect={() => {
                  if (props.books().length > 0) clearConfirmOpen.set(true);
                  else props.onToast(tr("clear.alreadyEmpty"));
                }}
              />
            </Menu>

            <WindowControls theme={t} />
          </View>
          </View>
        </TitleBar>
        </If>

        {/* ==================== BATCH MULTI-SELECT TOOLBAR ==================== */}
        <If when={selectMode()}>
          <View
            style={{
              paddingLeft: 24,
              paddingRight: 24,
              paddingTop: 12,
              paddingBottom: 12,
              backgroundColor: t().surface1,
              borderBottomWidth: 1,
              borderColor: t().borderHairline,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: "600",
                  color: t().accentText,
                  fontFamily: FONT_SANS,
                  fontVariant: TABULAR_NUMS,
                }}
              >
                {tr("lib.batch.selected", { count: selectedIds().length })}
              </Text>
              <ActionBtn theme={t} icon="check" label={tr("lib.batch.selectAll")} onPress={selectAllFiltered} />
              <ActionBtn theme={t} icon="square" label={tr("lib.batch.clearSelection")} onPress={() => selectedIds.set([])} />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <ActionBtn
                theme={t}
                icon="tag"
                label={tr("lib.batch.editMeta")}
                onPress={() => {
                  if (selectedIds().length === 0) props.onToast(tr("lib.batch.selectFirst"));
                  else batchEditOpen.set(true);
                }}
              />
              <ActionBtn theme={t} icon="folder-open" label={tr("lib.batch.organize")} onPress={() => organizeOpen.set(true)} />
              <ActionBtn theme={t} icon="trash" label={tr("lib.batch.remove")} danger onPress={() => void batchRemoveSelected()} />
              <ActionBtn
                theme={t}
                accent
                label={tr("common.done")}
                onPress={() => {
                  selectMode.set(false);
                  selectedIds.set([]);
                }}
              />
            </View>
          </View>
        </If>

        {/* ==================== GLOBAL BOOKMARKS PANEL ==================== */}
        <If when={shelf() === "bookmarks"}>
          <Scroll style={{ flex: 1 }}>
            <View style={{ padding: 24, gap: 16 }}>
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
                <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                  {tr("lib.shelf.bookmarksTitle")}
                </Text>
                <Text
                  style={{
                    fontSize: 12,
                    color: t().textMuted,
                    fontFamily: FONT_SANS,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {tr("lib.bm.countHint", { count: props.bookmarks().length })}
                </Text>
              </View>

              <If when={props.bookmarks().length === 0}>
                <View style={{ paddingTop: 64, paddingBottom: 64, alignItems: "center", gap: 12 }}>
                  <MaaiIcon name="bookmark" size={24} color={t().textMuted} />
                  <Text style={{ fontSize: 15, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
                    {tr("lib.bm.emptyTitle")}
                  </Text>
                  <Text style={{ fontSize: 13, lineHeight: 20, color: t().textSecondary, fontFamily: FONT_SANS }}>
                    {tr("lib.bm.emptyDesc")}
                  </Text>
                </View>
              </If>

              <View style={{ gap: 8 }}>
                <Each of={props.bookmarks()} key={(bm) => bm.id}>
                  {(bm) => {
                    const b = () => bookMap().get(bm().bookId);
                    const pageLabel = () => tr("common.pageNumber", { page: bm().page + 1 });
                    const noteText = () => {
                      const raw = (bm().label || "").trim();
                      return raw && raw !== pageLabel() ? `${raw} · ${pageLabel()}` : pageLabel();
                    };
                    return (
                      <BookmarkRowCard
                        theme={t}
                        baseUrl={props.localBaseUrl}
                        book={b}
                        subtitle={noteText}
                        onOpen={() => {
                          const target = b();
                          if (target) props.onOpenBook(target, bm().page);
                          else props.onToast(tr("lib.bm.missingBook"));
                        }}
                        onDelete={() => {
                          void callNative("delete_bookmark", { id: bm().id, bookId: bm().bookId })
                            .then(() => props.onRefresh())
                            .then(() => props.onToast(tr("lib.bm.deleted")));
                        }}
                      />
                    );
                  }}
                </Each>
              </View>
            </View>
          </Scroll>
        </If>

        {/* ==================== REMOTE LAN / NAS PANEL ==================== */}
        <If when={shelf() === "remote"}>
          <Scroll style={{ flex: 1 }}>
            <View style={{ padding: 24, gap: 20 }}>
              {/* Built-in LAN Share */}
              <View
                style={{
                  borderRadius: 12,
                  backgroundColor: t().surface1,
                  borderWidth: 1,
                  borderColor: t().borderHairline,
                  padding: 16,
                  gap: 12,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 16,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1 }}>
                    <MaaiIcon
                      name="wifi"
                      size={18}
                      color={props.lan().running ? t().success : t().textMuted}
                    />
                    <View style={{ gap: 4, flex: 1 }}>
                      <Text style={{ fontSize: 14, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                        {tr("lib.remote.lanTitle")}
                      </Text>
                      <Text
                        style={{
                          fontSize: 13,
                          lineHeight: 20,
                          color: props.lan().running ? t().success : t().textSecondary,
                          fontFamily: FONT_SANS,
                          fontVariant: TABULAR_NUMS,
                        }}
                      >
                        {props.lan().running
                          ? tr("lib.remote.lanRunning", {
                              port: props.lan().port ?? 17890,
                              token: props.lan().token ?? "",
                            })
                          : tr("lib.remote.lanIdle")}
                      </Text>
                    </View>
                  </View>
                  <Switch
                    checked={props.lan().running}
                    onChange={({ checked }) => props.onToggleLan(checked)}
                    trackStyle={{
                      width: 44,
                      height: 24,
                      borderRadius: 12,
                      padding: 2,
                      backgroundColor: props.lan().running ? t().accent : t().surface3,
                    }}
                    thumbStyle={{
                      width: 20,
                      height: 20,
                      borderRadius: 10,
                      backgroundColor: "#ffffff",
                      transform: props.lan().running ? "translateX(20px)" : "translateX(0px)",
                    }}
                  />
                </View>

                <If when={props.lan().running && Boolean(props.lan().pairingUri)}>
                  <View
                    style={{
                      paddingTop: 10,
                      borderTopWidth: 1,
                      borderColor: t().borderHairline,
                      flexDirection: props.isCompact() ? "column" : "row",
                      alignItems: props.isCompact() ? "stretch" : "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 12,
                        color: t().textMuted,
                        fontFamily: FONT_SANS,
                        numberOfLines: 1,
                        textOverflow: "ellipsis",
                      }}
                    >
                      {props.lan().pairingUri ?? ""}
                    </Text>
                    <ActionBtn
                      theme={t}
                      compact
                      icon="external-link"
                      label={tr("platform.lan.copyPairing")}
                      onPress={() => void copyLanPairingUri()}
                    />
                  </View>
                </If>
              </View>

              {/* LAN Auto-Discovery (mDNS _maai._tcp) & Quick Pairing */}
              <View
                style={{
                  borderRadius: 12,
                  backgroundColor: t().surface1,
                  borderWidth: 1,
                  borderColor: t().borderHairline,
                  padding: 16,
                  gap: 12,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <Text style={{ fontSize: 14, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                    {tr("lib.remote.kindMaai")}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    <ActionBtn
                      theme={t}
                      compact
                      icon="wifi"
                      label={scanningLan() ? tr("platform.lan.scanning") : tr("platform.lan.scanBtn")}
                      onPress={() => void scanLanServers()}
                    />
                    <ActionBtn
                      theme={t}
                      compact
                      icon="plus"
                      label={tr("platform.lan.pastePairing")}
                      onPress={() => void pastePairingFromClipboard()}
                    />
                  </View>
                </View>

                <If when={discoveredServers().length > 0}>
                  <View style={{ gap: 8 }}>
                    <Each of={discoveredServers()} key={(srv) => srv.baseUrl}>
                      {(srv) => (
                        <View
                          style={{
                            padding: 12,
                            borderRadius: 10,
                            backgroundColor: t().surface2,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                          }}
                        >
                          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text
                              style={{
                                fontSize: 13,
                                fontWeight: "600",
                                color: t().textPrimary,
                                fontFamily: FONT_SANS,
                                numberOfLines: 1,
                              }}
                            >
                              {srv().name}
                            </Text>
                            <Text
                              style={{
                                fontSize: 12,
                                color: t().textMuted,
                                fontFamily: FONT_SANS,
                                fontVariant: TABULAR_NUMS,
                                numberOfLines: 1,
                              }}
                            >
                              {srv().baseUrl}
                            </Text>
                          </View>
                          <ActionBtn
                            theme={t}
                            compact
                            accent
                            icon="plus"
                            label={tr("platform.lan.connect")}
                            onPress={() => void connectDiscoveredServer(srv())}
                          />
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>

              {/* Add Remote NAS Source Card */}
              <View
                style={{
                  borderRadius: 12,
                  backgroundColor: t().surface1,
                  borderWidth: 1,
                  borderColor: t().borderHairline,
                  padding: 16,
                  gap: 12,
                }}
              >
                <Text style={{ fontSize: 14, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                  {tr("lib.remote.addTitle")}
                </Text>
                {/* Framed Segmented Protocol Selector */}
                <View style={{ flexDirection: "row" }}>
                  <View
                    style={{
                      flexDirection: "row",
                      padding: 4,
                      borderRadius: 8,
                      backgroundColor: t().surface2,
                      borderWidth: 1,
                      borderColor: t().borderHairline,
                      gap: 2,
                    }}
                  >
                    <SegBtn theme={t} label="WebDAV" active={newRemoteKind() === "webDav"} onPress={() => newRemoteKind.set("webDav")} />
                    <SegBtn theme={t} label={tr("lib.remote.kindSmb")} active={newRemoteKind() === "smb"} onPress={() => newRemoteKind.set("smb")} />
                    <SegBtn theme={t} label={tr("lib.remote.kindMaai")} active={newRemoteKind() === "maaiServer"} onPress={() => newRemoteKind.set("maaiServer")} />
                  </View>
                </View>

                <View style={{ flexDirection: props.isCompact() ? "column" : "row", gap: 12 }}>
                  <Input
                    value={newRemoteName()}
                    onChange={(e) => newRemoteName.set(e.value)}
                    placeholder={tr("lib.remote.namePlaceholder")}
                    style={inputStyle(t(), props.isCompact() ? undefined : 1)}
                  />
                  <Input
                    value={newRemoteUrl()}
                    onChange={(e) => newRemoteUrl.set(e.value)}
                    placeholder={
                      newRemoteKind() === "smb"
                        ? tr("lib.remote.hostPlaceholder")
                        : newRemoteKind() === "maaiServer"
                        ? "http://192.168.1.10:18920"
                        : "https://nas.local:5006/manga"
                    }
                    style={inputStyle(t(), props.isCompact() ? undefined : 2)}
                  />
                </View>
                <View style={{ flexDirection: props.isCompact() ? "column" : "row", gap: 12 }}>
                  <If when={newRemoteKind() === "smb"}>
                    <Input
                      value={newRemoteShare()}
                      onChange={(e) => newRemoteShare.set(e.value)}
                      placeholder={tr("lib.remote.sharePlaceholder")}
                      style={inputStyle(t(), props.isCompact() ? undefined : 1)}
                    />
                  </If>
                  <If when={newRemoteKind() !== "maaiServer"}>
                    <Input
                      value={newRemoteUser()}
                      onChange={(e) => newRemoteUser.set(e.value)}
                      placeholder={tr("lib.remote.userPlaceholder")}
                      style={inputStyle(t(), props.isCompact() ? undefined : 1)}
                    />
                  </If>
                  <Input
                    masked
                    value={newRemotePass()}
                    onChange={(e) => newRemotePass.set(e.value)}
                    placeholder={
                      newRemoteKind() === "maaiServer"
                        ? tr("lib.remote.tokenPlaceholder")
                        : tr("lib.remote.passPlaceholder")
                    }
                    style={inputStyle(t(), props.isCompact() ? undefined : 1)}
                  />
                  <ActionBtn theme={t} accent icon="plus" label={tr("lib.remote.addBtn")} onPress={() => void addRemote()} />
                </View>
              </View>

              {/* Saved Remote Sources */}
              <If when={props.remoteSources().length > 0}>
                <View style={{ gap: 8 }}>
                  <Each of={props.remoteSources()} key={(r) => r.id}>
                    {(r) => (
                      <View
                        style={{
                          borderRadius: 12,
                          backgroundColor: t().surface1,
                          borderWidth: 1,
                          borderColor: activeRemoteId() === r().id ? t().accent : t().borderHairline,
                          padding: 16,
                          flexDirection: props.isCompact() ? "column" : "row",
                          alignItems: props.isCompact() ? "stretch" : "center",
                          justifyContent: "space-between",
                          gap: 12,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: props.isCompact() ? undefined : 1, minWidth: 0 }}>
                          <MaaiIcon
                            name="globe"
                            size={16}
                            color={activeRemoteId() === r().id ? t().accentText : t().textMuted}
                          />
                          <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
                            <Text style={{ fontSize: 14, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
                              {r().name}
                            </Text>
                            <Text
                              style={{
                                fontSize: 12,
                                color: t().textMuted,
                                fontFamily: FONT_SANS,
                                numberOfLines: 1,
                                textOverflow: "ellipsis",
                              }}
                            >
                              {(() => {
                                const src = r();
                                return src.kind === "smb"
                                  ? `SMB · \\\\${src.host}\\${src.share}`
                                  : `${src.kind} · ${src.baseUrl}`;
                              })()}
                            </Text>
                          </View>
                        </View>
                        <View style={{ flexDirection: "row", justifyContent: props.isCompact() ? "flex-end" : "flex-start", gap: 8 }}>
                          <ActionBtn theme={t} icon="folder-open" label={tr("lib.remote.browse")} onPress={() => void browseRemote(r().id, "")} />
                          <ActionBtn
                            theme={t}
                            icon="trash"
                            label={tr("common.remove")}
                            danger
                            onPress={() => {
                              void callNative<RemoteSourceConfig[]>("delete_remote_source", { id: r().id }).then((all) =>
                                props.onRemoteSourcesChanged(all)
                              );
                            }}
                          />
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </If>

              {/* Remote Directory Listing with Parent Directory Navigation */}
              <If when={activeRemoteId()}>
                <View
                  style={{
                    borderRadius: 12,
                    backgroundColor: t().surface1,
                    borderWidth: 1,
                    borderColor: t().borderHairline,
                    padding: 16,
                    gap: 12,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                      <If when={canGoUpRemote()}>
                        <ActionBtn
                          theme={t}
                          compact
                          icon="folder-up"
                          label={tr("lib.remote.upDir")}
                          onPress={() => void browseRemote(activeRemoteId(), parentRemotePath(remotePath()))}
                        />
                      </If>
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 13,
                          fontWeight: "500",
                          color: t().textSecondary,
                          fontFamily: FONT_SANS,
                          numberOfLines: 1,
                          textOverflow: "ellipsis",
                        }}
                      >
                        {tr("lib.remote.currentDir", { path: remotePath() })}
                      </Text>
                    </View>
                    <Text
                      style={{
                        fontSize: 12,
                        color: t().textMuted,
                        fontFamily: FONT_SANS,
                        fontVariant: TABULAR_NUMS,
                      }}
                    >
                      {tr("common.itemsCount", { count: remoteFiles().length })}
                    </Text>
                  </View>

                  <If when={remoteFiles().length === 0}>
                    <Text style={{ fontSize: 13, color: t().textMuted, fontFamily: FONT_SANS, padding: 12 }}>
                      {tr("lib.remote.emptyDir")}
                    </Text>
                  </If>

                  <View style={{ gap: 4 }}>
                    <Each of={remoteFiles()} key={(f) => f.path}>
                      {(f) => (
                        <RemoteFileRow
                          theme={t}
                          entry={f}
                          onPress={() => {
                            if (f().isDir) void browseRemote(activeRemoteId(), f().path);
                            else props.onOpenRemoteBook(activeRemoteId(), f().path);
                          }}
                        />
                      )}
                    </Each>
                  </View>
                </View>
              </If>
            </View>
          </Scroll>
        </If>

        {/* ==================== MAIN BOOKSHELF ==================== */}
        <If when={isBookshelfView()}>
          <Scroll
            scrollable={!(recentHovered() && recentHasOverflow())}
            scrollEventThrottle={80}
            onScroll={(e) => {
              const distFromBottom = e.contentSize.height - (e.offset.y + e.size.height);
              if (distFromBottom < 360 && visibleLimit() < seriesGroups().length) {
                visibleLimit.set(Math.min(seriesGroups().length, visibleLimit() + 60));
              }
            }}
            style={{ flex: 1 }}
          >
            <View style={{ padding: 24, gap: 32 }}>
              {/* Continue Reading Strip */}
              <If when={!selectMode() && shelf() === "all" && !activeTag() && !search().trim() && recentBooks().length > 0}>
                <View style={{ gap: 16 }}>
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
                    <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                      {tr("lib.continue.title")}
                    </Text>
                    <Text
                      style={{
                        fontSize: 12,
                        color: t().textMuted,
                        fontFamily: FONT_SANS,
                        fontVariant: TABULAR_NUMS,
                      }}
                    >
                      {tr("lib.continue.recentCount", { count: recentBooks().length })}
                    </Text>
                  </View>
                  <View
                    onMouseEnter={() => recentHovered.set(true)}
                    onMouseLeave={() => recentHovered.set(false)}
                    onLayout={(e) => {
                      if (e.bounds.size.width > 100) recentViewportW.set(e.bounds.size.width);
                    }}
                    onWheel={(e) => {
                      const maxX = recentEffectiveMaxX();
                      if (maxX <= 2) return;
                      const primaryDelta =
                        Math.abs(e.delta.y) >= Math.abs(e.delta.x) ? e.delta.y : e.delta.x;
                      if (Math.abs(primaryDelta) < 0.001) return;
                      const px = e.deltaMode === "lines" ? primaryDelta * 56 : primaryDelta;
                      const nextX = Math.max(0, Math.min(maxX, recentScrollX() + px));
                      recentScrollX.set(nextX);
                      recentScrollRef?.scrollTo({ x: nextX, animated: false });
                    }}
                  >
                  <Scroll
                    ref={(r) => {
                      recentScrollRef = r;
                    }}
                    horizontal
                    fadingEdgeLength={{ start: 20, end: 20 }}
                    scrollEventThrottle={32}
                    onScroll={(e) => {
                      recentScrollX.set(e.offset.x);
                      recentScrollMaxX.set(Math.max(0, e.contentSize.width - e.size.width));
                    }}
                    style={{ height: 280 }}
                  >
                    <View style={{ flexDirection: "row", gap: 16, paddingBottom: 8 }}>
                      <Each of={recentBooks()} key={(b) => `recent-${b.id}`}>
                        {(b) => (
                          <PosterCardWithMenu
                            theme={t}
                            menuPopupStyle={menuPopupStyle}
                            baseUrl={props.localBaseUrl}
                            cardWidth={156}
                            title={b().title}
                            subtitle={b().series || b().author || b().format.toUpperCase()}
                            format={b().format.toUpperCase()}
                            coverBook={b()}
                            favorite={b().favorite}
                            progressPct={b().pageCount > 0 ? (b().currentPage + 1) / b().pageCount : 0}
                            progressText={b().pageCount > 0 ? `${b().currentPage + 1}/${b().pageCount}` : tr("lib.shelf.reading")}
                            isUnread={false}
                            onOpen={() => props.onOpenBook(b())}
                            onReveal={() => void doReveal(b().sourcePath)}
                            onToggleFav={() => void toggleFavForBooks([b()])}
                            onEdit={() => beginEdit(b())}
                            onResetProgress={() => void resetProgressForBooks([b()])}
                            onDelete={() => void deleteBooksFromShelf([b()])}
                          />
                        )}
                      </Each>
                    </View>
                  </Scroll>
                  </View>
                </View>
              </If>

              {/* Main Series / Comic Grid or List */}
              <View style={{ gap: 16 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
                    <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                      {activeTag() ? tr("lib.tagHeader", { tag: activeTag() }) : shelfLabel(shelf())}
                    </Text>
                    <Text
                      style={{
                        fontSize: 12,
                        color: t().textMuted,
                        fontFamily: FONT_SANS,
                        fontVariant: TABULAR_NUMS,
                      }}
                    >
                      {tr("lib.seriesSummary", { series: seriesGroups().length, books: filteredBooks().length })}
                    </Text>
                  </View>

                  <If when={Boolean(search().trim() || activeTag())}>
                    <ActionBtn
                      theme={t}
                      compact
                      icon="x"
                      label={tr("lib.clearFilter")}
                      onPress={() => {
                        search.set("");
                        debouncedSearch.set("");
                        activeTag.set("");
                        visibleLimit.set(72);
                      }}
                    />
                  </If>
                </View>

                {/* Empty state */}
                <If when={seriesGroups().length === 0}>
                  <View
                    style={{
                      paddingTop: 64,
                      paddingBottom: 64,
                      paddingLeft: 24,
                      paddingRight: 24,
                      borderRadius: 12,
                      backgroundColor: t().surface1,
                      borderWidth: 1,
                      borderColor: t().borderHairline,
                      alignItems: "center",
                      gap: 12,
                    }}
                  >
                    <MaaiIcon name="books" size={24} color={t().textMuted} />
                    <Text style={{ fontSize: 16, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                      {search().trim() ? tr("lib.empty.searchTitle") : tr("lib.empty.shelfTitle")}
                    </Text>
                    <Text style={{ fontSize: 13, lineHeight: 20, color: t().textSecondary, fontFamily: FONT_SANS }}>
                      {search().trim()
                        ? tr("lib.empty.searchDesc", { query: search().trim() })
                        : tr("lib.empty.shelfDesc")}
                    </Text>
                    <If when={!search().trim()}>
                      <View style={{ flexDirection: "row", gap: 12, paddingTop: 8 }}>
                        <ActionBtn theme={t} accent icon="plus" label={tr("lib.empty.pickFiles")} onPress={props.onImportFiles} />
                        <ActionBtn theme={t} icon="folder-plus" label={tr("lib.empty.pickFolder")} onPress={props.onImportFolder} />
                      </View>
                    </If>
                  </View>
                </If>

                {/* RESPONSIVE GRID VIEW */}
                <If when={prefs().viewMode === "grid" && seriesGroups().length > 0}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: gridGap() }}>
                    <Each of={visibleGroups()} key={(g) => g.key}>
                      {(g) => {
                        const isUnread = () => g().books.length === 1 && g().rep.lastReadAt <= 0;
                        return (
                          <PosterCardWithMenu
                            theme={t}
                            menuPopupStyle={menuPopupStyle}
                            baseUrl={props.localBaseUrl}
                            cardWidth={activeCardWidth()}
                            selectMode={selectMode()}
                            selected={isGroupSelected(g())}
                            title={g().name}
                            subtitle={
                              g().books.length > 1
                                ? tr("lib.card.seriesSubtitle", { count: g().books.length, done: g().completedCount })
                                : g().rep.author || g().rep.format.toUpperCase()
                            }
                            format={
                              g().books.length > 1
                                ? tr("common.volumesCount", { count: g().books.length })
                                : g().rep.format.toUpperCase()
                            }
                            isSeries={g().books.length > 1}
                            seriesCount={g().books.length}
                            coverBook={g().rep}
                            favorite={g().favorite}
                            progressPct={
                              g().books.length > 1
                                ? g().completedCount / g().books.length
                                : g().rep.pageCount > 0 && g().rep.lastReadAt > 0
                                ? (g().rep.currentPage + 1) / g().rep.pageCount
                                : 0
                            }
                            progressText={
                              g().books.length > 1
                                ? tr("lib.card.progressVolumes", { done: g().completedCount, total: g().books.length })
                                : g().rep.pageCount > 0 && g().rep.lastReadAt > 0
                                ? `${g().rep.currentPage + 1}/${g().rep.pageCount}`
                                : tr("lib.card.unread")
                            }
                            isUnread={isUnread()}
                            onOpen={() => {
                              if (selectMode()) {
                                toggleGroupSelection(g());
                                return;
                              }
                              if (g().books.length > 1) openSeries.set(g());
                              else props.onOpenBook(g().rep);
                            }}
                            onQuickRead={() => props.onOpenBook(g().rep)}
                            onOpenSeriesModal={g().books.length > 1 ? () => openSeries.set(g()) : undefined}
                            onReveal={() => void doReveal(g().rep.sourcePath)}
                            onToggleFav={() => void toggleFavForBooks([g().rep])}
                            onEdit={() => beginEdit(g().rep)}
                            onResetProgress={() => void resetProgressForBooks(g().books)}
                            onDelete={() => void deleteBooksFromShelf(g().books)}
                          />
                        );
                      }}
                    </Each>
                  </View>
                </If>

                {/* LIST VIEW */}
                <If when={prefs().viewMode === "list" && seriesGroups().length > 0}>
                  <View style={{ gap: 8 }}>
                    <Each of={visibleGroups()} key={(g) => `list-${g.key}`}>
                      {(g) => (
                        <ListRowWithMenu
                          theme={t}
                          menuPopupStyle={menuPopupStyle}
                          baseUrl={props.localBaseUrl}
                          group={g()}
                          selectMode={selectMode()}
                          selected={isGroupSelected(g())}
                          onOpen={() => {
                            if (selectMode()) {
                              toggleGroupSelection(g());
                              return;
                            }
                            if (g().books.length > 1) openSeries.set(g());
                            else props.onOpenBook(g().rep);
                          }}
                          onQuickRead={() => props.onOpenBook(g().rep)}
                          onOpenSeriesModal={g().books.length > 1 ? () => openSeries.set(g()) : undefined}
                          onReveal={() => void doReveal(g().rep.sourcePath)}
                          onToggleFav={() => void toggleFavForBooks([g().rep])}
                          onEdit={() => beginEdit(g().rep)}
                          onResetProgress={() => void resetProgressForBooks(g().books)}
                          onDelete={() => void deleteBooksFromShelf(g().books)}
                        />
                      )}
                    </Each>
                  </View>
                </If>

                {/* Load more button */}
                <If when={visibleLimit() < seriesGroups().length}>
                  <View style={{ alignItems: "center", paddingTop: 8 }}>
                    <ActionBtn
                      theme={t}
                      icon="chevron-down"
                      label={tr("lib.loadMore", { shown: visibleLimit(), total: seriesGroups().length })}
                      onPress={() => visibleLimit.set(Math.min(seriesGroups().length, visibleLimit() + 80))}
                    />
                  </View>
                </If>
              </View>
            </View>
          </Scroll>
        </If>

        {/* ==================== MOBILE BOTTOM NAVIGATION BAR (ANDROID / COMPACT) ==================== */}
        <If when={props.isCompact()}>
          <View
            style={{
              backgroundColor: t().surface1,
              borderTopWidth: 1,
              borderColor: t().borderHairline,
              paddingBottom: safeArea().bottom,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-around",
            }}
          >
            <MobileTabBtn
              theme={t}
              icon="grid"
              label={tr("platform.mobile.tab.shelf")}
              active={isBookshelfView() && !settingsOpen()}
              onPress={() => {
                hapticSelection();
                settingsOpen.set(false);
                if (!isBookshelfView()) shelf.set("all");
              }}
            />
            <MobileTabBtn
              theme={t}
              icon="bookmark"
              label={tr("platform.mobile.tab.bookmarks")}
              active={shelf() === "bookmarks" && !settingsOpen()}
              onPress={() => {
                hapticSelection();
                settingsOpen.set(false);
                shelf.set("bookmarks");
                activeTag.set("");
              }}
            />
            <MobileTabBtn
              theme={t}
              icon="server"
              label={tr("platform.mobile.tab.remote")}
              active={shelf() === "remote" && !settingsOpen()}
              onPress={() => {
                hapticSelection();
                settingsOpen.set(false);
                shelf.set("remote");
                activeTag.set("");
              }}
            />
            <MobileTabBtn
              theme={t}
              icon="settings"
              label={tr("platform.mobile.tab.settings")}
              active={settingsOpen()}
              dot={props.lan().running ? t().success : undefined}
              onPress={() => {
                hapticSelection();
                settingsOpen.set(true);
              }}
            />
          </View>
        </If>
      </View>

      {/* ==================== MOBILE SHELF & FILTER SHEET ==================== */}
      <If when={mobileFilterOpen()}>
        <View
          onPress={() => mobileFilterOpen.set(false)}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: t().scrim,
            justifyContent: "flex-end",
          }}
        >
          <View
            onPress={() => {}}
            style={{
              backgroundColor: t().surface1,
              borderTopLeftRadius: 18,
              borderTopRightRadius: 18,
              borderTopWidth: 1,
              borderColor: t().borderStrong,
              paddingTop: 16,
              paddingBottom: Math.max(20, safeArea().bottom + 12),
              paddingLeft: 20,
              paddingRight: 20,
              maxHeight: "78%",
              gap: 16,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ fontSize: 16, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                {tr("platform.mobile.filtersTitle")}
              </Text>
              <CloseIconBtn theme={t} onPress={() => mobileFilterOpen.set(false)} />
            </View>

            <Scroll style={{ maxHeight: 420 }}>
              <View style={{ gap: 16 }}>
                {/* Smart Shelves */}
                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                    {tr("lib.section.shelf")}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {(
                      [
                        ["all", tr("lib.shelf.all"), counts().all],
                        ["reading", tr("lib.shelf.reading"), counts().reading],
                        ["unread", tr("lib.shelf.unread"), counts().unread],
                        ["completed", tr("lib.shelf.completed"), counts().completed],
                        ["favorite", tr("lib.shelf.favorite"), counts().favorite],
                      ] as const
                    ).map(([id, label, count]) => {
                      const active = shelf() === id && !activeTag();
                      return (
                        <View
                          onPress={() => {
                            hapticSelection();
                            shelf.set(id);
                            activeTag.set("");
                            visibleLimit.set(72);
                            mobileFilterOpen.set(false);
                          }}
                          style={{
                            minHeight: 40,
                            paddingLeft: 12,
                            paddingRight: 12,
                            borderRadius: 10,
                            backgroundColor: active ? t().chipActiveBg : t().surface2,
                            borderWidth: 1,
                            borderColor: active ? t().accent : t().borderHairline,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 13,
                              fontWeight: active ? "600" : "500",
                              color: active ? t().chipActiveText : t().textPrimary,
                              fontFamily: FONT_SANS,
                            }}
                          >
                            {label}
                          </Text>
                          <Text
                            style={{
                              fontSize: 12,
                              color: active ? t().chipActiveText : t().textMuted,
                              fontFamily: FONT_SANS,
                              fontVariant: TABULAR_NUMS,
                            }}
                          >
                            {count}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </View>

                {/* Sort Order */}
                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                    {tr("lib.sort.recent")} / {tr("lib.sort.title")}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {(
                      [
                        ["recent", tr("lib.sort.recent")],
                        ["title", tr("lib.sort.title")],
                        ["added", tr("lib.sort.added")],
                      ] as const
                    ).map(([id, label]) => {
                      const active = sortBy() === id;
                      return (
                        <View
                          onPress={() => {
                            hapticSelection();
                            sortBy.set(id);
                            mobileFilterOpen.set(false);
                          }}
                          style={{
                            minHeight: 40,
                            paddingLeft: 12,
                            paddingRight: 12,
                            borderRadius: 10,
                            backgroundColor: active ? t().chipActiveBg : t().surface2,
                            borderWidth: 1,
                            borderColor: active ? t().accent : t().borderHairline,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 13,
                              fontWeight: active ? "600" : "500",
                              color: active ? t().chipActiveText : t().textPrimary,
                              fontFamily: FONT_SANS,
                            }}
                          >
                            {label}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </View>

                {/* Tags */}
                <If when={counts().tagList.length > 0}>
                  <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                      {tr("lib.section.tags")}
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <Each of={counts().tagList} key={(x) => x.name}>
                        {(tag) => {
                          const active = activeTag() === tag().name;
                          return (
                            <View
                              onPress={() => {
                                hapticSelection();
                                shelf.set("all");
                                activeTag.set(active ? "" : tag().name);
                                visibleLimit.set(72);
                                mobileFilterOpen.set(false);
                              }}
                              style={{
                                minHeight: 38,
                                paddingLeft: 12,
                                paddingRight: 12,
                                borderRadius: 10,
                                backgroundColor: active ? t().chipActiveBg : t().surface2,
                                borderWidth: 1,
                                borderColor: active ? t().accent : t().borderHairline,
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 6,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 13,
                                  color: active ? t().chipActiveText : t().textPrimary,
                                  fontFamily: FONT_SANS,
                                }}
                              >
                                {tag().name}
                              </Text>
                              <Text
                                style={{
                                  fontSize: 11,
                                  color: active ? t().chipActiveText : t().textMuted,
                                  fontFamily: FONT_SANS,
                                  fontVariant: TABULAR_NUMS,
                                }}
                              >
                                {tag().count}
                              </Text>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </View>
                </If>
              </View>
            </Scroll>
          </View>
        </View>
      </If>

      {/* ==================== DRAG & DROP OVERLAY ==================== */}
      <If when={fileDragOver()}>
        <View
          style={{
            pointerEvents: "none",
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: t().scrim,
            alignItems: "center",
            justifyContent: "center",
            padding: 32,
          }}
        >
          <View
            style={{
              width: 440,
              padding: 32,
              borderRadius: 16,
              backgroundColor: t().surface1,
              borderWidth: 2,
              borderColor: t().accent,
              alignItems: "center",
              gap: 12,
              boxShadow: t().shadowOverlay,
            }}
          >
            <MaaiIcon name="upload" size={24} color={t().accentText} />
            <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
              {tr("lib.drop.title")}
            </Text>
            <Text style={{ fontSize: 13, lineHeight: 20, color: t().textSecondary, fontFamily: FONT_SANS }}>
              {tr("lib.drop.sub")}
            </Text>
          </View>
        </View>
      </If>

      {/* ==================== SETTINGS MODAL ==================== */}
      <If when={settingsOpen()}>
        <View
          onPress={() => settingsOpen.set(false)}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: t().scrim,
            alignItems: "center",
            justifyContent: "center",
            padding: props.isCompact() ? 10 : 24,
            paddingTop: props.isCompact() ? Math.max(12, safeArea().top + 8) : 24,
            paddingBottom: props.isCompact() ? Math.max(12, safeArea().bottom + 8) : 24,
          }}
        >
          <View
            onPress={() => {}}
            style={{
              width: "100%",
              maxWidth: 620,
              height: props.isCompact() ? "100%" : 640,
              borderRadius: 16,
              backgroundColor: t().surface1,
              borderWidth: 1,
              borderColor: t().borderStrong,
              boxShadow: t().shadowOverlay,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                paddingLeft: 20,
                paddingRight: 20,
                paddingTop: 16,
                paddingBottom: 16,
                borderBottomWidth: 1,
                borderColor: t().borderHairline,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                {tr("settings.title")}
              </Text>
              <CloseIconBtn theme={t} onPress={() => settingsOpen.set(false)} />
            </View>

            <Scroll style={{ flex: 1 }}>
              <View style={{ padding: props.isCompact() ? 16 : 20, gap: props.isCompact() ? 20 : 24 }}>
                {/* Interface Language Switcher (zh-CN / en / ja) */}
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                    {tr("settings.language.section")}
                  </Text>
                  <View
                    style={{
                      padding: props.isCompact() ? 14 : 16,
                      borderRadius: 12,
                      backgroundColor: t().surface2,
                      flexDirection: props.isCompact() ? "column" : "row",
                      alignItems: props.isCompact() ? "stretch" : "center",
                      justifyContent: "space-between",
                      gap: 12,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 12,
                        flex: props.isCompact() ? undefined : 1,
                        minWidth: 0,
                      }}
                    >
                      <MaaiIcon name="globe" size={16} color={t().textSecondary} />
                      <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 14, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
                          {tr("settings.language.title")}
                        </Text>
                        <Text style={{ fontSize: 12, lineHeight: 17, color: t().textSecondary, fontFamily: FONT_SANS }}>
                          {tr("settings.language.desc")}
                        </Text>
                      </View>
                    </View>
                    <View
                      style={{
                        flexDirection: "row",
                        padding: 4,
                        borderRadius: 8,
                        backgroundColor: t().surface3,
                        borderWidth: 1,
                        borderColor: t().borderHairline,
                        gap: 2,
                        flexShrink: 0,
                      }}
                    >
                      <Each of={LOCALE_OPTIONS} key={(opt) => opt.code}>
                        {(opt) => (
                          <SegBtn
                            theme={t}
                            fill={props.isCompact()}
                            label={opt().nativeName}
                            active={appLocale() === opt().code}
                            onPress={() => applyAppLocale(opt().code, true)}
                          />
                        )}
                      </Each>
                    </View>
                  </View>
                </View>

                {/* Theme Mode (System / Light / Dark) */}
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                    {tr("settings.theme.section")}
                  </Text>
                  <View
                    style={{
                      padding: props.isCompact() ? 14 : 16,
                      borderRadius: 12,
                      backgroundColor: t().surface2,
                      flexDirection: props.isCompact() ? "column" : "row",
                      alignItems: props.isCompact() ? "stretch" : "center",
                      justifyContent: "space-between",
                      gap: 12,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 12,
                        flex: props.isCompact() ? undefined : 1,
                        minWidth: 0,
                      }}
                    >
                      <MaaiIcon name={t().dark ? "moon" : "sun"} size={16} color={t().textSecondary} />
                      <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 14, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
                          {props.themeMode() === "system"
                            ? tr("settings.theme.system")
                            : t().dark
                            ? tr("settings.theme.dark")
                            : tr("settings.theme.light")}
                        </Text>
                        <Text style={{ fontSize: 12, lineHeight: 17, color: t().textSecondary, fontFamily: FONT_SANS }}>
                          {tr("settings.theme.desc")}
                        </Text>
                      </View>
                    </View>
                    <View
                      style={{
                        flexDirection: "row",
                        padding: 4,
                        borderRadius: 8,
                        backgroundColor: t().surface3,
                        borderWidth: 1,
                        borderColor: t().borderHairline,
                        gap: 2,
                        flexShrink: 0,
                      }}
                    >
                      <SegBtn
                        theme={t}
                        fill={props.isCompact()}
                        label={tr("settings.theme.modeSystem")}
                        active={props.themeMode() === "system"}
                        onPress={() => props.onSetTheme("system", t().palette)}
                      />
                      <SegBtn
                        theme={t}
                        fill={props.isCompact()}
                        label={tr("settings.theme.modeLight")}
                        active={props.themeMode() === "light"}
                        onPress={() => props.onSetTheme("light", t().palette)}
                      />
                      <SegBtn
                        theme={t}
                        fill={props.isCompact()}
                        label={tr("settings.theme.modeDark")}
                        active={props.themeMode() === "dark"}
                        onPress={() => props.onSetTheme("dark", t().palette)}
                      />
                    </View>
                  </View>
                </View>

                {/* Color Palettes (flexible 2-column grid on desktop, full-width stack on mobile) */}
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                    {tr("settings.palette.section")}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                    <Each of={PALETTES} key={(p) => p.id}>
                      {(pal) => (
                        <PaletteOptionCard
                          theme={t}
                          fullWidth={props.isCompact()}
                          label={tr(pal().labelKey)}
                          subtitle={tr(pal().subtitleKey)}
                          swatch={t().dark ? pal().swatchDark : pal().swatchLight}
                          active={t().palette === pal().id}
                          onPress={() => props.onSetTheme(props.themeMode(), pal().id)}
                        />
                      )}
                    </Each>
                  </View>
                </View>

                {/* Watched Library Folders (Desktop Only) */}
                <If when={hasDesktopApis}>
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                      {tr("settings.watch.section")}
                    </Text>
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <If when={props.watchedFolders().length > 0}>
                        <ActionBtn theme={t} compact icon="rotate-cw" label={tr("settings.watch.rescan")} onPress={() => void doRescanWatched()} />
                      </If>
                      <ActionBtn theme={t} compact accent icon="folder-plus" label={tr("settings.watch.add")} onPress={() => void doAddWatchedFolder()} />
                    </View>
                  </View>

                  <View style={{ padding: 12, borderRadius: 12, backgroundColor: t().surface2, gap: 8 }}>
                    <If when={props.watchedFolders().length === 0}>
                      <Text style={{ fontSize: 13, lineHeight: 20, color: t().textSecondary, fontFamily: FONT_SANS }}>
                        {tr("settings.watch.empty")}
                      </Text>
                    </If>
                    <Each of={props.watchedFolders()} key={(f) => f}>
                      {(dir) => (
                        <View
                          style={{
                            padding: 10,
                            borderRadius: 8,
                            backgroundColor: t().surface1,
                            borderWidth: 1,
                            borderColor: t().borderHairline,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                          }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                            <MaaiIcon name="folder" size={16} color={t().textMuted} />
                            <Text
                              style={{
                                flex: 1,
                                fontSize: 13,
                                color: t().textPrimary,
                                fontFamily: FONT_SANS,
                                numberOfLines: 1,
                                textOverflow: "ellipsis",
                              }}
                            >
                              {dir()}
                            </Text>
                          </View>
                          <IconActionBtn
                            theme={t}
                            icon="trash"
                            danger
                            tooltipText={tr("settings.watch.removeTooltip")}
                            onPress={() => void doRemoveWatchedFolder(dir())}
                          />
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
                </If>

                {/* LAN Sharing */}
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                    {tr("settings.lan.section")}
                  </Text>
                  <View
                    style={{
                      padding: props.isCompact() ? 14 : 16,
                      borderRadius: 12,
                      backgroundColor: t().surface2,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1, minWidth: 0 }}>
                      <MaaiIcon name="wifi" size={16} color={props.lan().running ? t().success : t().textMuted} />
                      <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 14, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
                          {tr("settings.lan.title")}
                        </Text>
                        <Text
                          style={{
                            fontSize: 12,
                            color: props.lan().running ? t().success : t().textSecondary,
                            fontFamily: FONT_SANS,
                            fontVariant: TABULAR_NUMS,
                          }}
                        >
                          {props.lan().running
                            ? tr("settings.lan.running", {
                                port: props.lan().port ?? 17890,
                                token: props.lan().token ?? "",
                              })
                            : tr("settings.lan.idle")}
                        </Text>
                      </View>
                    </View>
                    <Switch
                      checked={props.lan().running}
                      onChange={({ checked }) => props.onToggleLan(checked)}
                      trackStyle={{
                        width: 44,
                        height: 24,
                        borderRadius: 12,
                        padding: 2,
                        backgroundColor: props.lan().running ? t().accent : t().surface3,
                      }}
                      thumbStyle={{
                        width: 20,
                        height: 20,
                        borderRadius: 10,
                        backgroundColor: "#ffffff",
                        transform: props.lan().running ? "translateX(20px)" : "translateX(0px)",
                      }}
                    />
                  </View>
                </View>

                {/* WebDAV Lightweight Data Sync */}
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                      {tr("settings.sync.section")}
                    </Text>
                    <Text
                      style={{
                        fontSize: 11,
                        color: t().textMuted,
                        fontFamily: FONT_SANS,
                        fontVariant: TABULAR_NUMS,
                      }}
                    >
                      {formatLastSync(props.webdavSync().lastSyncAt)}
                    </Text>
                  </View>
                  <View
                    style={{
                      padding: props.isCompact() ? 14 : 16,
                      borderRadius: 12,
                      backgroundColor: t().surface2,
                      gap: 12,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: props.isCompact() ? "column" : "row",
                        alignItems: props.isCompact() ? "flex-start" : "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <View style={{ gap: 2, flex: props.isCompact() ? undefined : 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 14, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
                          {tr("settings.sync.title")}
                        </Text>
                        <Text style={{ fontSize: 12, lineHeight: 18, color: t().textSecondary, fontFamily: FONT_SANS }}>
                          {tr("settings.sync.desc")}
                        </Text>
                      </View>
                      <If when={existingWebDavSource() && !syncUrl().trim()}>
                        <ActionBtn
                          theme={t}
                          compact
                          icon="server"
                          label={tr("settings.sync.useExisting")}
                          onPress={() => {
                            const src = existingWebDavSource();
                            if (!src) return;
                            syncUrl.set(src.baseUrl);
                            syncUser.set(src.username ?? "");
                            syncPass.set(src.password ?? "");
                          }}
                        />
                      </If>
                    </View>

                    <Input
                      value={syncUrl()}
                      onChange={(e) => syncUrl.set(e.value)}
                      placeholder={tr("settings.sync.urlPlaceholder")}
                      style={inputStyle(t())}
                    />
                    <View style={{ flexDirection: props.isCompact() ? "column" : "row", gap: 8 }}>
                      <Input
                        value={syncUser()}
                        onChange={(e) => syncUser.set(e.value)}
                        placeholder={tr("settings.sync.userPlaceholder")}
                        style={inputStyle(t(), props.isCompact() ? undefined : 1)}
                      />
                      <Input
                        masked
                        value={syncPass()}
                        onChange={(e) => syncPass.set(e.value)}
                        placeholder={tr("settings.sync.passPlaceholder")}
                        style={inputStyle(t(), props.isCompact() ? undefined : 1)}
                      />
                    </View>
                    <Input
                      value={syncPath()}
                      onChange={(e) => syncPath.set(e.value)}
                      placeholder={tr("settings.sync.pathPlaceholder")}
                      style={inputStyle(t())}
                    />

                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        paddingTop: 2,
                      }}
                    >
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={{ fontSize: 13, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
                          {tr("settings.sync.autoSync")}
                        </Text>
                        <Text style={{ fontSize: 11, color: t().textMuted, fontFamily: FONT_SANS }}>
                          {tr("settings.sync.autoSyncDesc")}
                        </Text>
                      </View>
                      <Switch
                        checked={syncAuto()}
                        onChange={({ checked }) => {
                          syncAuto.set(checked);
                          void doSaveWebDavSync(true);
                        }}
                        trackStyle={{
                          width: 40,
                          height: 22,
                          borderRadius: 11,
                          padding: 2,
                          backgroundColor: syncAuto() ? t().accent : t().surface3,
                        }}
                        thumbStyle={{
                          width: 18,
                          height: 18,
                          borderRadius: 9,
                          backgroundColor: "#ffffff",
                          transform: syncAuto() ? "translateX(18px)" : "translateX(0px)",
                        }}
                      />
                    </View>

                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
                      <ActionBtn
                        theme={t}
                        compact
                        accent
                        icon="rotate-cw"
                        label={syncBusy() ? tr("settings.sync.syncing") : tr("settings.sync.syncNow")}
                        onPress={() => void doRunWebDavSync("sync")}
                      />
                      <ActionBtn
                        theme={t}
                        compact
                        icon="wifi"
                        label={syncTesting() ? tr("settings.sync.testing") : tr("settings.sync.test")}
                        onPress={() => void doTestWebDavSync()}
                      />
                      <ActionBtn
                        theme={t}
                        compact
                        icon="upload"
                        label={tr("settings.sync.push")}
                        onPress={() => void doRunWebDavSync("push")}
                      />
                      <ActionBtn
                        theme={t}
                        compact
                        icon="download"
                        label={tr("settings.sync.pull")}
                        onPress={() => void doRunWebDavSync("pull")}
                      />
                      <ActionBtn
                        theme={t}
                        compact
                        icon="check"
                        label={tr("settings.sync.save")}
                        onPress={() => void doSaveWebDavSync(false)}
                      />
                    </View>
                  </View>
                </View>

                {/* Data & Cache */}
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                    {tr("settings.data.section")}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    <ActionBtn theme={t} icon="download" label={tr("settings.data.backup")} onPress={() => void doBackup()} />
                    <ActionBtn theme={t} icon="upload" label={tr("settings.data.restore")} onPress={() => void doRestoreBackup()} />
                    <ActionBtn theme={t} icon="hard-drive" label={tr("settings.data.clearCache")} onPress={() => void doClearCache()} />
                  </View>
                </View>
              </View>
            </Scroll>
          </View>
        </View>
      </If>

      {/* ==================== READING STATS MODAL (DATA HIERARCHY) ==================== */}
      <If when={statsOpen()}>
        <View
          onPress={() => statsOpen.set(false)}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: t().scrim,
            alignItems: "center",
            justifyContent: "center",
            padding: props.isCompact() ? 10 : 24,
            paddingTop: props.isCompact() ? Math.max(12, safeArea().top + 8) : 24,
            paddingBottom: props.isCompact() ? Math.max(12, safeArea().bottom + 8) : 24,
          }}
        >
          <View
            onPress={() => {}}
            style={{
              width: "100%",
              maxWidth: 540,
              maxHeight: "100%",
              borderRadius: 16,
              backgroundColor: t().surface1,
              borderWidth: 1,
              borderColor: t().borderStrong,
              boxShadow: t().shadowOverlay,
              padding: props.isCompact() ? 16 : 20,
              gap: props.isCompact() ? 16 : 20,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                {tr("stats.title")}
              </Text>
              <CloseIconBtn theme={t} onPress={() => statsOpen.set(false)} />
            </View>

            {/* Primary Reading Progress Moment (ONLY place carrying accent) */}
            <View
              style={{
                padding: 16,
                borderRadius: 12,
                backgroundColor: t().surface2,
                borderWidth: 1,
                borderColor: t().borderHairline,
                gap: 12,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" }}>
                <Text style={{ fontSize: 13, fontWeight: "500", color: t().textSecondary, fontFamily: FONT_SANS }}>
                  {tr("stats.totalProgress")}
                </Text>
                <Text
                  style={{
                    fontSize: 22,
                    fontWeight: "600",
                    color: t().accentText,
                    fontFamily: FONT_SANS,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {`${readPct()}%`}
                </Text>
              </View>
              <View
                style={{
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: t().surface3,
                  overflow: "hidden",
                }}
              >
                <View
                  style={{
                    width: `${readPct()}%`,
                    height: "100%",
                    borderRadius: 3,
                    backgroundColor: t().accent,
                  }}
                />
              </View>
              <View
                style={{
                  flexDirection: props.isCompact() ? "column" : "row",
                  justifyContent: "space-between",
                  alignItems: props.isCompact() ? "flex-start" : "center",
                  gap: 4,
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    color: t().textPrimary,
                    fontFamily: FONT_SANS,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {tr("stats.pagesProgress", {
                    read: counts().readPages.toLocaleString(),
                    total: counts().totalPages.toLocaleString(),
                  })}
                </Text>
                <Text
                  style={{
                    fontSize: 12,
                    color: t().textMuted,
                    fontFamily: FONT_SANS,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {tr("stats.breakdown", {
                    reading: counts().reading,
                    unread: counts().unread,
                    bookmarks: counts().bookmarks,
                  })}
                </Text>
              </View>
            </View>

            {/* 4 Compact Neutral Stat Cards (tabular figures, quiet textPrimary) */}
            <View style={{ flexDirection: "row", flexWrap: props.isCompact() ? "wrap" : "nowrap", gap: 8 }}>
              <StatBox theme={t} compact={props.isCompact()} label={tr("stats.totalBooks")} value={`${counts().all}`} />
              <StatBox theme={t} compact={props.isCompact()} label={tr("stats.totalSeries")} value={`${allSeriesCount()}`} />
              <StatBox theme={t} compact={props.isCompact()} label={tr("stats.completed")} value={`${counts().completed}`} />
              <StatBox theme={t} compact={props.isCompact()} label={tr("stats.favorites")} value={`${counts().favorite}`} />
            </View>

            {/* Format Distribution Ranked List with Thin Bars */}
            <If when={counts().formatList.length > 0}>
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: 12, fontWeight: "500", color: t().textMuted, fontFamily: FONT_SANS }}>
                  {tr("stats.formats")}
                </Text>
                <View style={{ gap: 8 }}>
                  <Each of={counts().formatList} key={(f) => f.name}>
                    {(fmt, idx) => {
                      const pct = () =>
                        counts().all > 0 ? Math.max(4, Math.round((fmt().count / counts().all) * 100)) : 0;
                      return (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                          <Text
                            style={{
                              width: 52,
                              fontSize: 12,
                              fontWeight: "500",
                              color: t().textPrimary,
                              fontFamily: FONT_SANS,
                            }}
                          >
                            {fmt().name}
                          </Text>
                          <View
                            style={{
                              flex: 1,
                              height: 6,
                              borderRadius: 3,
                              backgroundColor: t().surface2,
                              overflow: "hidden",
                            }}
                          >
                            <View
                              style={{
                                width: `${pct()}%`,
                                height: "100%",
                                borderRadius: 3,
                                backgroundColor: idx() === 0 ? t().accent : t().textMuted,
                                opacity: idx() === 0 ? 1 : 0.45,
                              }}
                            />
                          </View>
                          <Text
                            style={{
                              width: 68,
                              textAlign: "right",
                              fontSize: 12,
                              color: t().textSecondary,
                              fontFamily: FONT_SANS,
                              fontVariant: TABULAR_NUMS,
                            }}
                          >
                            {tr("common.volumesCount", { count: fmt().count })}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </View>
            </If>
          </View>
        </View>
      </If>

      {/* ==================== CLEAR SHELF CONFIRM MODAL (WCAG FIXED!) ==================== */}
      <If when={clearConfirmOpen()}>
        <View
          onPress={() => clearConfirmOpen.set(false)}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: t().scrim,
            alignItems: "center",
            justifyContent: "center",
            padding: props.isCompact() ? 12 : 24,
            paddingTop: props.isCompact() ? Math.max(12, safeArea().top + 8) : 24,
            paddingBottom: props.isCompact() ? Math.max(12, safeArea().bottom + 8) : 24,
          }}
        >
          <View
            onPress={() => {}}
            style={{
              width: "100%",
              maxWidth: 420,
              borderRadius: 16,
              backgroundColor: t().surface1,
              borderWidth: 1,
              borderColor: t().borderStrong,
              boxShadow: t().shadowOverlay,
              padding: 20,
              gap: 16,
            }}
          >
            <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
              {tr("clear.title")}
            </Text>
            <Text
              style={{
                fontSize: 13,
                lineHeight: 20,
                color: t().textSecondary,
                fontFamily: FONT_SANS,
                fontVariant: TABULAR_NUMS,
              }}
            >
              {tr("clear.desc", { count: props.books().length })}
            </Text>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>
              <ActionBtn theme={t} label={tr("common.cancel")} onPress={() => clearConfirmOpen.set(false)} />
              <ActionBtn theme={t} dangerFill label={tr("clear.confirm")} onPress={() => void doClearShelf()} />
            </View>
          </View>
        </View>
      </If>

      {/* ==================== BATCH EDIT & ORGANIZE MODALS ==================== */}
      <If when={batchEditOpen()}>
        <BatchEditModal
          theme={t}
          selectedIds={selectedIds}
          onClose={() => batchEditOpen.set(false)}
          onDone={props.onRefresh}
          onToast={props.onToast}
        />
      </If>

      <If when={organizeOpen()}>
        <OrganizeLibraryModal
          theme={t}
          books={organizeTargetBooks}
          onClose={() => organizeOpen.set(false)}
          onDone={props.onRefresh}
          onToast={props.onToast}
        />
      </If>

      {/* ==================== SERIES DETAIL MODAL ==================== */}
      <If when={openSeries()}>
        {(sg) => (
          <View
            onPress={() => openSeries.set(null)}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: t().scrim,
              alignItems: "center",
              justifyContent: "center",
              padding: props.isCompact() ? 10 : 24,
              paddingTop: props.isCompact() ? Math.max(12, safeArea().top + 8) : 24,
              paddingBottom: props.isCompact() ? Math.max(12, safeArea().bottom + 8) : 24,
            }}
          >
            <View
              onPress={() => {}}
              style={{
                width: "100%",
                maxWidth: 820,
                height: props.isCompact() ? "100%" : 600,
                borderRadius: 16,
                backgroundColor: t().surface1,
                borderWidth: 1,
                borderColor: t().borderStrong,
                boxShadow: t().shadowOverlay,
                overflow: "hidden",
              }}
            >
              <View
                style={{
                  paddingLeft: props.isCompact() ? 16 : 20,
                  paddingRight: props.isCompact() ? 16 : 20,
                  paddingTop: 14,
                  paddingBottom: 14,
                  borderBottomWidth: 1,
                  borderColor: t().borderHairline,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <Text
                    style={{
                      fontSize: props.isCompact() ? 16 : 18,
                      fontWeight: "600",
                      color: t().textPrimary,
                      fontFamily: FONT_SANS,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                    }}
                  >
                    {sg().name}
                  </Text>
                  <Text
                    style={{
                      fontSize: 12,
                      color: t().textMuted,
                      fontFamily: FONT_SANS,
                      fontVariant: TABULAR_NUMS,
                    }}
                  >
                    {tr("series.summary", { total: sg().books.length, done: sg().completedCount })}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
                  <ActionBtn
                    theme={t}
                    compact={props.isCompact()}
                    accent
                    icon="book-open"
                    label={tr("lib.menu.continueReading")}
                    onPress={() => {
                      const target = sg().rep;
                      openSeries.set(null);
                      props.onOpenBook(target);
                    }}
                  />
                  <CloseIconBtn theme={t} onPress={() => openSeries.set(null)} />
                </View>
              </View>

              <Scroll style={{ flex: 1 }}>
                <View style={{ padding: props.isCompact() ? 14 : 20, flexDirection: "row", flexWrap: "wrap", gap: props.isCompact() ? 12 : 16 }}>
                  <Each of={sg().books} key={(b) => b.id}>
                    {(vol) => (
                      <PosterCardWithMenu
                        theme={t}
                        menuPopupStyle={menuPopupStyle}
                        baseUrl={props.localBaseUrl}
                        cardWidth={props.isCompact() ? Math.max(120, Math.floor((Math.max(300, shelfContainerW()) - 62) / 2)) : 156}
                        title={vol().title}
                        subtitle={vol().format.toUpperCase()}
                        format={vol().format.toUpperCase()}
                        coverBook={vol()}
                        favorite={vol().favorite}
                        progressPct={
                          vol().pageCount > 0 && vol().lastReadAt > 0
                            ? (vol().currentPage + 1) / vol().pageCount
                            : 0
                        }
                        progressText={
                          vol().pageCount > 0 && vol().lastReadAt > 0
                            ? `${vol().currentPage + 1}/${vol().pageCount}`
                            : tr("lib.card.unread")
                        }
                        isUnread={vol().lastReadAt <= 0}
                        onOpen={() => {
                          openSeries.set(null);
                          props.onOpenBook(vol());
                        }}
                        onReveal={() => void doReveal(vol().sourcePath)}
                        onToggleFav={() => void toggleFavForBooks([vol()])}
                        onEdit={() => {
                          openSeries.set(null);
                          beginEdit(vol());
                        }}
                        onResetProgress={() => void resetProgressForBooks([vol()])}
                        onDelete={() => {
                          openSeries.set(null);
                          void deleteBooksFromShelf([vol()]);
                        }}
                      />
                    )}
                  </Each>
                </View>
              </Scroll>
            </View>
          </View>
        )}
      </If>

      {/* ==================== EDIT & ONLINE METADATA SCRAPE MODAL ==================== */}
      <If when={editBook()}>
        {(eb) => (
          <View
            onPress={() => editBook.set(null)}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: t().scrim,
              alignItems: "center",
              justifyContent: "center",
              padding: props.isCompact() ? 10 : 24,
              paddingTop: props.isCompact() ? Math.max(12, safeArea().top + 8) : 24,
              paddingBottom: props.isCompact() ? Math.max(12, safeArea().bottom + 8) : 24,
            }}
          >
            <View
              onPress={() => {}}
              style={{
                width: "100%",
                maxWidth: 660,
                height: props.isCompact() ? "100%" : 640,
                borderRadius: 16,
                backgroundColor: t().surface1,
                borderWidth: 1,
                borderColor: t().borderStrong,
                boxShadow: t().shadowOverlay,
                overflow: "hidden",
              }}
            >
              <View
                style={{
                  paddingLeft: props.isCompact() ? 16 : 20,
                  paddingRight: props.isCompact() ? 16 : 20,
                  paddingTop: 14,
                  paddingBottom: 14,
                  borderBottomWidth: 1,
                  borderColor: t().borderHairline,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
                  {tr("edit.title")}
                </Text>
                <CloseIconBtn theme={t} onPress={() => editBook.set(null)} />
              </View>

              <Scroll style={{ flex: 1 }}>
                <View style={{ padding: props.isCompact() ? 16 : 20, gap: 16 }}>
                  <View
                    style={{
                      padding: props.isCompact() ? 12 : 16,
                      borderRadius: 12,
                      backgroundColor: t().surface2,
                      borderWidth: 1,
                      borderColor: t().borderHairline,
                      gap: 10,
                    }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: "500", color: t().textSecondary, fontFamily: FONT_SANS }}>
                      {tr("edit.scrapeHeader")}
                    </Text>
                    <View style={{ flexDirection: props.isCompact() ? "column" : "row", gap: 8 }}>
                      <Input
                        value={scrapeQuery()}
                        onChange={(e) => scrapeQuery.set(e.value)}
                        placeholder={tr("edit.scrapePlaceholder")}
                        style={inputStyle(t(), props.isCompact() ? undefined : 1)}
                      />
                      <View style={{ flexDirection: "row", gap: 8 }}>
                        <ActionBtn theme={t} compact={props.isCompact()} accent icon="search" label="Bangumi" onPress={() => void doScrape("bangumi")} />
                        <ActionBtn theme={t} compact={props.isCompact()} icon="globe" label="AniList" onPress={() => void doScrape("anilist")} />
                      </View>
                    </View>
                    <If when={scrapeStatus()}>
                      <Text style={{ fontSize: 12, color: t().textSecondary, fontFamily: FONT_SANS }}>
                        {scrapeStatus()}
                      </Text>
                    </If>
                    <If when={scrapeResults().length > 0}>
                      <View style={{ gap: 6 }}>
                        <Each of={scrapeResults()} key={(c) => `${c.source}-${c.id}`}>
                          {(c) => (
                            <ScrapeResultRow theme={t} candidate={c} onApply={() => void applyCandidate(c())} />
                          )}
                        </Each>
                      </View>
                    </If>
                  </View>

                  <FieldRow theme={t} label={tr("edit.field.title")} value={editTitle} onChange={(v) => editTitle.set(v)} />
                  <FieldRow theme={t} label={tr("edit.field.series")} value={editSeries} onChange={(v) => editSeries.set(v)} />
                  <FieldRow theme={t} label={tr("edit.field.author")} value={editAuthor} onChange={(v) => editAuthor.set(v)} />
                  <FieldRow theme={t} label={tr("edit.field.tags")} value={editTags} onChange={(v) => editTags.set(v)} />
                  <FieldRow theme={t} label={tr("edit.field.summary")} value={editSummary} onChange={(v) => editSummary.set(v)} />

                  <Text
                    style={{
                      fontSize: 12,
                      color: t().textMuted,
                      fontFamily: FONT_SANS,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                    }}
                  >
                    {tr("edit.filePath", { path: eb().sourcePath })}
                  </Text>
                </View>
              </Scroll>

              <View
                style={{
                  paddingLeft: props.isCompact() ? 16 : 20,
                  paddingRight: props.isCompact() ? 16 : 20,
                  paddingTop: 12,
                  paddingBottom: 12,
                  borderTopWidth: 1,
                  borderColor: t().borderHairline,
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <ActionBtn theme={t} compact={props.isCompact()} icon="file-text" label={tr("edit.writeComicInfo")} onPress={() => void writeComicInfo()} />
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <ActionBtn theme={t} compact={props.isCompact()} label={tr("common.cancel")} onPress={() => editBook.set(null)} />
                  <ActionBtn theme={t} compact={props.isCompact()} accent label={tr("common.save")} onPress={() => void saveEdit()} />
                </View>
              </View>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

function shelfLabel(s: ShelfId): string {
  switch (s) {
    case "reading":
      return tr("lib.shelf.reading");
    case "unread":
      return tr("lib.shelf.unread");
    case "completed":
      return tr("lib.shelf.completed");
    case "favorite":
      return tr("lib.shelf.favoriteTitle");
    case "bookmarks":
      return tr("lib.shelf.bookmarksTitle");
    case "remote":
      return tr("lib.shelf.remote");
    default:
      return tr("lib.shelf.all");
  }
}

function CloseIconBtn(props: { theme: () => ThemeTokens; onPress: () => void }) {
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
        width: 32,
        height: 32,
        borderRadius: 8,
        backgroundColor: hovered() ? t().surface2 : "transparent",
        transform: pressed() ? "scale(0.96)" : "scale(1)",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <MaaiIcon name="x" size={16} hover={hovered()} color={hovered() ? t().textPrimary : t().textMuted} />
    </View>
  );
}

function IconActionBtn(props: {
  theme: () => ThemeTokens;
  icon: IconName;
  danger?: boolean;
  tooltipText?: string;
  onPress: () => void;
}) {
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
      tooltip={
        props.tooltipText ? (
          <Tooltip placement="top" delay={260} style={tooltipStyle(t())}>
            <Text style={{ fontSize: 12, color: "#f4f4f5", fontFamily: FONT_SANS }}>{props.tooltipText}</Text>
          </Tooltip>
        ) : undefined
      }
      style={{
        ...MOTION_INTERACTIVE,
        width: 32,
        height: 32,
        borderRadius: 8,
        backgroundColor: hovered() ? (props.danger ? t().dangerSoft : t().surface2) : "transparent",
        transform: pressed() ? "scale(0.96)" : "scale(1)",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <MaaiIcon
        name={props.icon}
        size={16}
        hover={hovered()}
        color={props.danger ? t().danger : hovered() ? t().textPrimary : t().textMuted}
      />
    </View>
  );
}

function MenuEntry(props: {
  theme: () => ThemeTokens;
  icon: IconName;
  label: string;
  danger?: boolean;
  onSelect: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  return (
    <MenuItem
      destructive={props.danger}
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
      }}
    >
      <MaaiIcon name={props.icon} size={16} hover={hovered()} color={props.danger ? t().danger : t().textMuted} />
      <Text
        style={{
          fontSize: 13,
          fontWeight: "400",
          color: props.danger ? t().danger : t().textPrimary,
          fontFamily: FONT_SANS,
        }}
      >
        {props.label}
      </Text>
    </MenuItem>
  );
}

function SidebarRow(props: {
  theme: () => ThemeTokens;
  icon: IconName;
  label: string;
  count: number;
  active: boolean;
  dot?: string;
  onPress: () => void;
}) {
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
        height: 36,
        paddingLeft: 10,
        paddingRight: 10,
        borderRadius: 8,
        backgroundColor: props.active ? t().chipActiveBg : hovered() ? t().surface2 : "transparent",
        transform: pressed() ? "scale(0.99)" : "scale(1)",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
        <MaaiIcon
          name={props.icon}
          size={16}
          hover={hovered()}
          color={props.active ? t().chipActiveText : hovered() ? t().textPrimary : t().textMuted}
        />
        <Text
          style={{
            flex: 1,
            fontSize: 14,
            fontWeight: props.active ? "500" : "400",
            color: props.active ? t().chipActiveText : t().textPrimary,
            fontFamily: FONT_SANS,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.label}
        </Text>
      </View>
      <If when={props.dot}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: props.dot }} />
      </If>
      <If when={props.count > 0}>
        <Text
          style={{
            fontSize: 12,
            fontWeight: "500",
            color: props.active ? t().chipActiveText : t().textMuted,
            fontFamily: FONT_SANS,
            fontVariant: TABULAR_NUMS,
          }}
        >
          {`${props.count}`}
        </Text>
      </If>
    </View>
  );
}

function ActionBtn(props: {
  theme: () => ThemeTokens;
  icon?: IconName;
  label: string;
  accent?: boolean;
  danger?: boolean;
  dangerFill?: boolean;
  compact?: boolean;
  onPress: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  const pressed = signal(false);

  const bg = () => {
    if (props.dangerFill) return t().danger;
    if (props.accent) return t().accent;
    if (props.danger) return hovered() ? t().dangerSoft : t().surface1;
    return hovered() ? t().surface2 : t().surface1;
  };
  const fg = () => {
    if (props.dangerFill) return t().dangerInk;
    if (props.accent) return t().accentInk;
    if (props.danger) return t().danger;
    return t().textPrimary;
  };
  const borderCol = () => {
    if (props.accent || props.dangerFill) return "transparent";
    if (props.danger) return hovered() ? t().danger : t().border;
    return hovered() ? t().borderStrong : t().border;
  };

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
        height: props.compact ? 32 : 36,
        paddingLeft: props.compact ? 10 : 12,
        paddingRight: props.compact ? 12 : 12,
        borderRadius: 8,
        backgroundColor: bg(),
        borderWidth: props.accent || props.dangerFill ? 0 : 1,
        borderColor: borderCol(),
        opacity: hovered() && (props.accent || props.dangerFill) ? 0.92 : 1,
        transform: pressed() ? "scale(0.98)" : "scale(1)",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
      }}
    >
      <If when={props.icon}>
        {(ic) => <MaaiIcon name={ic()} size={16} hover={hovered()} color={fg()} />}
      </If>
      <Text
        style={{
          fontSize: 13,
          fontWeight: "500",
          color: fg(),
          fontFamily: FONT_SANS,
          fontVariant: TABULAR_NUMS,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function SegBtn(props: {
  theme: () => ThemeTokens;
  label: string;
  active: boolean;
  fill?: boolean;
  onPress: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  return (
    <View
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={props.onPress}
      style={{
        ...MOTION_INTERACTIVE,
        flex: props.fill ? 1 : undefined,
        height: props.fill ? 34 : 28,
        paddingLeft: props.fill ? 8 : 12,
        paddingRight: props.fill ? 8 : 12,
        borderRadius: 6,
        backgroundColor: props.active ? t().surface1 : hovered() ? t().surface3 : "transparent",
        boxShadow: props.active ? t().shadowSm : undefined,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: props.active ? "600" : "500",
          color: props.active ? t().textPrimary : t().textSecondary,
          fontFamily: FONT_SANS,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function PaletteOptionCard(props: {
  theme: () => ThemeTokens;
  label: string;
  subtitle: string;
  swatch: string;
  active: boolean;
  fullWidth?: boolean;
  onPress: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  return (
    <View
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={props.onPress}
      style={{
        ...MOTION_INTERACTIVE,
        width: props.fullWidth ? "100%" : "48%",
        minWidth: props.fullWidth ? 0 : 232,
        padding: 12,
        borderRadius: 12,
        backgroundColor: props.active ? t().chipActiveBg : hovered() ? t().surface3 : t().surface2,
        borderWidth: 1,
        borderColor: props.active ? t().accent : hovered() ? t().borderStrong : t().borderHairline,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      }}
    >
      <View
        style={{
          width: 20,
          height: 20,
          borderRadius: 10,
          backgroundColor: props.swatch,
        }}
      />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: 14, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS }}>
          {props.label}
        </Text>
        <Text style={{ fontSize: 12, color: t().textMuted, fontFamily: FONT_SANS }}>{props.subtitle}</Text>
      </View>
      <If when={props.active}>
        <MaaiIcon name="check" size={16} color={t().accentText} />
      </If>
    </View>
  );
}

function StatBox(props: { theme: () => ThemeTokens; label: string; value: string; compact?: boolean }) {
  const t = () => props.theme();
  return (
    <View
      style={{
        flex: props.compact ? undefined : 1,
        width: props.compact ? "48%" : undefined,
        padding: props.compact ? 12 : 16,
        borderRadius: 12,
        backgroundColor: t().surface2,
        borderWidth: 1,
        borderColor: t().borderHairline,
        gap: 6,
      }}
    >
      <Text style={{ fontSize: 12, color: t().textMuted, fontFamily: FONT_SANS }}>{props.label}</Text>
      <Text
        style={{
          fontSize: props.compact ? 22 : 24,
          fontWeight: "600",
          color: t().textPrimary,
          fontFamily: FONT_SANS,
          fontVariant: TABULAR_NUMS,
        }}
      >
        {props.value}
      </Text>
    </View>
  );
}

function BookmarkRowCard(props: {
  theme: () => ThemeTokens;
  baseUrl: () => string;
  book: () => BookRecord | undefined;
  subtitle: () => string;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  return (
    <View
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={props.onOpen}
      style={{
        ...MOTION_INTERACTIVE,
        padding: 12,
        borderRadius: 12,
        backgroundColor: hovered() ? t().surface2 : t().surface1,
        borderWidth: 1,
        borderColor: hovered() ? t().borderStrong : t().borderHairline,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      }}
    >
      <If when={props.book()}>
        {(book) => (
          <Image
            src={coverUrlFor(props.baseUrl(), book())}
            style={{ width: 44, height: 60, borderRadius: 6, objectFit: "cover", backgroundColor: t().surface2 }}
          />
        )}
      </If>
      <View style={{ flex: 1, gap: 4 }}>
        <Text
          style={{
            fontSize: 14,
            fontWeight: "500",
            color: t().textPrimary,
            fontFamily: FONT_SANS,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.book()?.title ?? tr("lib.bm.removedBook")}
        </Text>
        <Text
          style={{
            fontSize: 12,
            color: t().textSecondary,
            fontFamily: FONT_SANS,
            fontVariant: TABULAR_NUMS,
          }}
        >
          {props.subtitle()}
        </Text>
      </View>
      <IconActionBtn theme={t} icon="trash" danger tooltipText={tr("lib.bm.deleteTooltip")} onPress={props.onDelete} />
    </View>
  );
}

function RemoteFileRow(props: {
  theme: () => ThemeTokens;
  entry: () => RemoteEntry;
  onPress: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  return (
    <View
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={props.onPress}
      style={{
        ...MOTION_INTERACTIVE,
        height: 40,
        paddingLeft: 12,
        paddingRight: 12,
        borderRadius: 8,
        backgroundColor: hovered() ? t().surface2 : "transparent",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
        <MaaiIcon
          name={props.entry().isDir ? "folder-open" : "book-open"}
          size={16}
          hover={hovered()}
          color={props.entry().isDir ? t().textPrimary : t().textMuted}
        />
        <Text
          style={{
            flex: 1,
            fontSize: 14,
            color: t().textPrimary,
            fontFamily: FONT_SANS,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.entry().name}
        </Text>
      </View>
      <Text
        style={{
          fontSize: 12,
          color: t().textMuted,
          fontFamily: FONT_SANS,
          fontVariant: TABULAR_NUMS,
        }}
      >
        {props.entry().isDir ? tr("lib.remote.folder") : `${Math.max(1, Math.round(props.entry().size / 1024))} KB`}
      </Text>
    </View>
  );
}

function ScrapeResultRow(props: {
  theme: () => ThemeTokens;
  candidate: () => MetadataCandidate;
  onApply: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  return (
    <View
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={props.onApply}
      style={{
        ...MOTION_INTERACTIVE,
        padding: 10,
        borderRadius: 8,
        backgroundColor: hovered() ? t().surface3 : t().surface1,
        borderWidth: 1,
        borderColor: hovered() ? t().borderStrong : t().borderHairline,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 14, fontWeight: "500", color: t().textPrimary, fontFamily: FONT_SANS, numberOfLines: 1 }}>
          {props.candidate().title}
        </Text>
        <Text style={{ fontSize: 12, color: t().textMuted, fontFamily: FONT_SANS, numberOfLines: 1 }}>
          {[
            props.candidate().author,
            props.candidate().year ? tr("edit.yearSuffix", { year: props.candidate().year! }) : "",
            props.candidate().source,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>
      <Text style={{ fontSize: 12, fontWeight: "500", color: t().accentText, fontFamily: FONT_SANS }}>
        {tr("edit.fill")}
      </Text>
    </View>
  );
}

function ListRowWithMenu(props: {
  theme: () => ThemeTokens;
  menuPopupStyle: () => ViewStyle;
  baseUrl: () => string;
  group: SeriesGroup;
  selectMode?: boolean;
  selected?: boolean;
  onOpen: () => void;
  onQuickRead: () => void;
  onOpenSeriesModal?: () => void;
  onReveal: () => void;
  onToggleFav: () => void;
  onEdit: () => void;
  onResetProgress: () => void;
  onDelete: () => void;
}) {
  const t = () => props.theme();
  const g = () => props.group;
  const hovered = signal(false);
  const isUnread = () => g().books.length === 1 && g().rep.lastReadAt <= 0;

  const rowNode = (
    <View
      focusable
      focusVisibleStyle={focusRingStyle(t())}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={props.onOpen}
      style={{
        ...MOTION_INTERACTIVE,
        padding: 12,
        borderRadius: 12,
        backgroundColor: props.selected ? t().chipActiveBg : hovered() ? t().surface2 : t().surface1,
        borderWidth: 1,
        borderColor: props.selected ? t().accent : hovered() ? t().borderStrong : t().borderHairline,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      }}
    >
      <If when={props.selectMode}>
        <MaaiIcon
          name={props.selected ? "check" : "square"}
          size={16}
          hover={hovered()}
          color={props.selected ? t().accentText : t().textMuted}
        />
      </If>
      <Image
        src={coverUrlFor(props.baseUrl(), g().rep)}
        style={{ width: 44, height: 60, borderRadius: 6, objectFit: "cover", backgroundColor: t().surface2 }}
      />
      <View style={{ flex: 1, gap: 4 }}>
        <Text
          style={{
            fontSize: 14,
            fontWeight: "500",
            color: t().textPrimary,
            fontFamily: FONT_SANS,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {g().name}
        </Text>
        <Text
          style={{
            fontSize: 12,
            color: t().textMuted,
            fontFamily: FONT_SANS,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {[
            g().books.length > 1
              ? tr("lib.card.seriesBadge", { count: g().books.length })
              : g().rep.format.toUpperCase(),
            g().rep.author || "",
            g().rep.sourcePath,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>
      <Text
        style={{
          fontSize: 12,
          fontWeight: "500",
          color: isUnread() ? t().textMuted : t().textSecondary,
          fontFamily: FONT_SANS,
          fontVariant: TABULAR_NUMS,
        }}
      >
        {g().books.length > 1
          ? tr("lib.card.progressVolumes", { done: g().completedCount, total: g().books.length })
          : g().rep.pageCount > 0 && g().rep.lastReadAt > 0
          ? `${g().rep.currentPage + 1}/${g().rep.pageCount}`
          : tr("lib.card.unread")}
      </Text>
    </View>
  );

  return (
    <ContextMenu popupStyle={props.menuPopupStyle()} trigger={rowNode}>
      <MenuEntry theme={t} icon="book-open" label={tr("lib.menu.startOrContinue")} onSelect={props.onQuickRead} />
      <If when={g().books.length > 1 && props.onOpenSeriesModal}>
        <MenuEntry theme={t} icon="books" label={tr("lib.menu.viewAllVolumes", { count: g().books.length })} onSelect={() => props.onOpenSeriesModal?.()} />
      </If>
      <If when={hasDesktopApis}>
        <MenuEntry theme={t} icon="external-link" label={tr("lib.menu.reveal")} onSelect={props.onReveal} />
      </If>
      <MenuEntry theme={t} icon="edit" label={tr("lib.menu.editMeta")} onSelect={props.onEdit} />
      <MenuEntry theme={t} icon="star" label={g().favorite ? tr("lib.menu.removeFav") : tr("lib.menu.addFav")} onSelect={props.onToggleFav} />
      <MenuEntry theme={t} icon="rotate-cw" label={tr("lib.menu.resetProgress")} onSelect={props.onResetProgress} />
      <MenuSeparator style={{ height: 1, backgroundColor: t().borderHairline, marginTop: 4, marginBottom: 4 }} />
      <MenuEntry theme={t} icon="trash" label={g().books.length > 1 ? tr("lib.menu.removeSeries") : tr("lib.menu.removeBook")} danger onSelect={props.onDelete} />
    </ContextMenu>
  );
}

function PosterCardWithMenu(props: {
  theme: () => ThemeTokens;
  menuPopupStyle: () => ViewStyle;
  baseUrl: () => string;
  cardWidth: number;
  selectMode?: boolean;
  selected?: boolean;
  title: string;
  subtitle: string;
  format: string;
  isSeries?: boolean;
  seriesCount?: number;
  coverBook: BookRecord;
  favorite: boolean;
  progressPct: number;
  progressText: string;
  isUnread?: boolean;
  onOpen: () => void;
  onQuickRead?: () => void;
  onOpenSeriesModal?: () => void;
  onReveal: () => void;
  onToggleFav: () => void;
  onEdit: () => void;
  onResetProgress: () => void;
  onDelete: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  const coverFailed = signal(false);
  const w = () => props.cardWidth;
  const coverH = () => Math.round(props.cardWidth * 1.33);

  const cardNode = (
    <View style={{ width: w() }}>
      {/* Subtle manga tankobon stacked paper-edge hairlines for multi-volume series */}
      <If when={Boolean(props.isSeries)}>
        <View style={{ alignItems: "center" }}>
          <View
            style={{
              width: Math.max(40, w() - 24),
              height: 3,
              borderTopLeftRadius: 4,
              borderTopRightRadius: 4,
              backgroundColor: t().surface3,
              borderWidth: 1,
              borderBottomWidth: 0,
              borderColor: t().borderHairline,
            }}
          />
          <View
            style={{
              width: Math.max(48, w() - 12),
              height: 3,
              borderTopLeftRadius: 4,
              borderTopRightRadius: 4,
              backgroundColor: t().surface2,
              borderWidth: 1,
              borderBottomWidth: 0,
              borderColor: t().borderHairline,
            }}
          />
        </View>
      </If>
      <View
        focusable
        focusVisibleStyle={focusRingStyle(t())}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        onPress={props.onOpen}
        style={{
          ...MOTION_INTERACTIVE,
          width: w(),
          borderRadius: 12,
          backgroundColor: props.selected ? t().chipActiveBg : t().surface1,
          borderWidth: props.selected ? 2 : 1,
          borderColor: props.selected ? t().accent : hovered() ? t().borderStrong : t().borderHairline,
          overflow: "hidden",
          boxShadow: t().shadowSm,
        }}
      >
      <View
        style={{
          width: w(),
          height: coverH(),
          backgroundColor: t().surface2,
          position: "relative",
          overflow: "hidden",
        }}
      >
        <If when={!coverFailed()}>
          <Image
            src={coverUrlFor(props.baseUrl(), props.coverBook)}
            onError={() => coverFailed.set(true)}
            style={{ width: w(), height: coverH(), objectFit: "cover" }}
          />
        </If>

        {/* Tasteful Washi Bookplate Fallback when cover is missing */}
        <If when={coverFailed()}>
          <View
            style={{
              width: w(),
              height: coverH(),
              padding: 16,
              backgroundColor: t().surface2,
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
            }}
          >
            <View
              style={{
                width: 28,
                height: 2,
                backgroundColor: t().borderStrong,
                borderRadius: 1,
              }}
            />
            <Text
              style={{
                fontSize: 13,
                fontWeight: "500",
                color: t().textSecondary,
                fontFamily: FONT_SANS,
                textAlign: "center",
                numberOfLines: 3,
                textOverflow: "ellipsis",
              }}
            >
              {props.title}
            </Text>
            <Text
              style={{
                fontSize: 11,
                color: t().textMuted,
                fontFamily: FONT_SANS,
              }}
            >
              {props.format}
            </Text>
          </View>
        </If>

        {/* Multi-select checkbox badge OR Quiet Format/Volume badge (never loud red block!) */}
        <If when={props.selectMode}>
          <View
            style={{
              position: "absolute",
              top: 8,
              left: 8,
              width: 24,
              height: 24,
              borderRadius: 6,
              backgroundColor: props.selected ? t().accent : "rgba(17,18,20,0.72)",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <MaaiIcon
              name={props.selected ? "check" : "square"}
              size={14}
              color={props.selected ? t().accentInk : "#f3f4f6"}
            />
          </View>
        </If>
        <If when={!props.selectMode}>
          <View
            style={{
              position: "absolute",
              top: 8,
              left: 8,
              paddingLeft: 8,
              paddingRight: 8,
              paddingTop: 4,
              paddingBottom: 4,
              borderRadius: 6,
              backgroundColor: "rgba(17,18,20,0.72)",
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
              {props.format}
            </Text>
          </View>
        </If>

        {/* Favorite Star — quiet: ONLY shown when favorited or card hovered */}
        <If when={props.favorite || hovered()}>
          <View
            onPress={props.onToggleFav}
            style={{
              ...MOTION_INTERACTIVE,
              position: "absolute",
              top: 8,
              right: 8,
              width: 28,
              height: 28,
              borderRadius: 14,
              backgroundColor: props.favorite ? t().accent : "rgba(17,18,20,0.68)",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <MaaiIcon
              name="star"
              size={14}
              filled={props.favorite}
              hover={hovered()}
              color={props.favorite ? t().accentInk : "#f3f4f6"}
            />
          </View>
        </If>

        {/* Sleek Signature Vermilion Progress Hairline */}
        <If when={props.progressPct > 0}>
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: 3,
              backgroundColor: "rgba(0,0,0,0.34)",
            }}
          >
            <View
              style={{
                width: `${Math.min(100, Math.round(props.progressPct * 100))}%`,
                height: "100%",
                backgroundColor: t().accent,
              }}
            />
          </View>
        </If>
      </View>

      {/* Quiet Card Footer Info */}
      <View style={{ padding: 12, gap: 4 }}>
        <Text
          style={{
            fontSize: w() <= 160 ? 13 : 14,
            fontWeight: "500",
            color: t().textPrimary,
            fontFamily: FONT_SANS,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.title}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text
            style={{
              flex: 1,
              fontSize: 12,
              color: t().textMuted,
              fontFamily: FONT_SANS,
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {props.subtitle || " "}
          </Text>
          <Text
            style={{
              fontSize: 12,
              fontWeight: "500",
              color: props.isUnread ? t().textMuted : t().textSecondary,
              fontFamily: FONT_SANS,
              fontVariant: TABULAR_NUMS,
            }}
          >
            {props.progressText}
          </Text>
        </View>
      </View>
      </View>
    </View>
  );

  return (
    <ContextMenu popupStyle={props.menuPopupStyle()} trigger={cardNode}>
      <MenuEntry
        theme={t}
        icon="book-open"
        label={props.progressPct > 0 ? tr("lib.menu.continueReading") : tr("lib.menu.startReading")}
        onSelect={props.onQuickRead ?? props.onOpen}
      />
      <If when={props.isSeries && props.onOpenSeriesModal}>
        <MenuEntry
          theme={t}
          icon="books"
          label={tr("lib.menu.viewAllVolumes", { count: props.seriesCount ?? 0 })}
          onSelect={() => props.onOpenSeriesModal?.()}
        />
      </If>
      <If when={hasDesktopApis}>
        <MenuEntry theme={t} icon="external-link" label={tr("lib.menu.reveal")} onSelect={props.onReveal} />
      </If>
      <MenuEntry theme={t} icon="edit" label={tr("lib.menu.editMeta")} onSelect={props.onEdit} />
      <MenuEntry
        theme={t}
        icon="star"
        label={props.favorite ? tr("lib.menu.removeFav") : tr("lib.menu.addFav")}
        onSelect={props.onToggleFav}
      />
      <MenuEntry theme={t} icon="rotate-cw" label={tr("lib.menu.resetProgress")} onSelect={props.onResetProgress} />
      <MenuSeparator style={{ height: 1, backgroundColor: t().borderHairline, marginTop: 4, marginBottom: 4 }} />
      <MenuEntry
        theme={t}
        icon="trash"
        label={props.isSeries ? tr("lib.menu.removeSeries") : tr("lib.menu.removeBook")}
        danger
        onSelect={props.onDelete}
      />
    </ContextMenu>
  );
}

function FieldRow(props: {
  theme: () => ThemeTokens;
  label: string;
  value: () => string;
  onChange: (v: string) => void;
}) {
  const t = () => props.theme();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 13, fontWeight: "500", color: t().textSecondary, fontFamily: FONT_SANS }}>
        {props.label}
      </Text>
      <Input value={props.value()} onChange={(e) => props.onChange(e.value)} style={inputStyle(t())} />
    </View>
  );
}

function MobileTabBtn(props: {
  theme: () => ThemeTokens;
  icon: IconName;
  label: string;
  active: boolean;
  dot?: string;
  onPress: () => void;
}) {
  const t = () => props.theme();
  return (
    <View
      focusable
      focusVisibleStyle={focusRingStyle(t())}
      onPress={props.onPress}
      style={{
        ...MOTION_INTERACTIVE,
        flex: 1,
        minHeight: 54,
        paddingTop: 6,
        paddingBottom: 6,
        alignItems: "center",
        justifyContent: "center",
        gap: 3,
      }}
    >
      <View style={{ position: "relative" }}>
        <MaaiIcon
          name={props.icon}
          size={20}
          filled={props.active}
          color={props.active ? t().accent : t().textMuted}
        />
        <If when={Boolean(props.dot)}>
          <View
            style={{
              position: "absolute",
              top: -2,
              right: -4,
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: props.dot,
            }}
          />
        </If>
      </View>
      <Text
        style={{
          fontSize: 11,
          fontWeight: props.active ? "600" : "500",
          color: props.active ? t().accentText : t().textMuted,
          fontFamily: FONT_SANS,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function inputStyle(t: ThemeTokens, flex?: number) {
  return {
    flex,
    height: 36,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: t.border,
    backgroundColor: t.surface2,
    color: t.textPrimary,
    paddingLeft: 12,
    paddingRight: 12,
    fontSize: 14,
    fontFamily: FONT_SANS,
  };
}
