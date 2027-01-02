import {
  cleanup,
  colorScheme,
  computed,
  effect,
  keymap,
  mount,
  safeArea,
  Scroll,
  setColorScheme,
  signal,
  Text,
  untracked,
  UrlScheme,
  View,
  windowSize,
} from "nsh";
import { Input } from "nsh/base";
import { Application, currentWindow, Menu, Window } from "nsh/desktop";
import { BackHandler } from "nsh/mobile";
import type {
  ActiveReaderSession,
  BookReaderOverride,
  BookRecord,
  BookmarkRecord,
  BootstrapResponse,
  LanStatus,
  LibraryPrefs,
  PageMeta,
  PaletteId,
  ReaderSettings,
  RemoteSourceConfig,
  ThemeMode,
  WebDavSyncConfig,
} from "./src/types";
import {
  callNative,
  DEFAULT_LIBRARY_PREFS,
  DEFAULT_READER_SETTINGS,
  DEFAULT_WEBDAV_SYNC_CONFIG,
} from "./src/types";
import {
  focusRingStyle,
  FONT_SANS,
  MOTION_INTERACTIVE,
  resolveTheme,
  TABULAR_NUMS,
  type ThemeTokens,
} from "./src/theme";
import { groupIntoSeries, resolvedSeriesOf } from "./src/series";
import { MaaiIcon, type IconName } from "./src/Icons";
import { appLocale, applyAppLocale, normalizeLocale, tr } from "./src/i18n";
import {
  hasDesktopApis,
  isCompactViewport,
  isMac,
  isMobile,
  parseMaaiConnectUrl,
  pickComicFiles,
  pickComicFolder,
} from "./src/platform";
import { LibraryView } from "./src/LibraryView";
import { ReaderView } from "./src/ReaderView";

type ToastTone = "default" | "success" | "danger";

interface CmdEntry {
  key: string;
  kind: "book" | "action";
  title: string;
  subtitle: string;
  meta: string;
  icon: IconName;
  run: () => void;
}

function App() {
  const localBaseUrl = signal("");
  const books = signal<BookRecord[]>([]);
  const allBookmarks = signal<BookmarkRecord[]>([]);
  const remoteSources = signal<RemoteSourceConfig[]>([]);
  const watchedFolders = signal<string[]>([]);
  const readerSettings = signal<ReaderSettings>({ ...DEFAULT_READER_SETTINGS });
  const libraryPrefs = signal<LibraryPrefs>({ ...DEFAULT_LIBRARY_PREFS });
  const bookReaderOverrides = signal<Record<string, BookReaderOverride>>({});
  const themeMode = signal<ThemeMode>("light");
  const themePalette = signal<PaletteId>("washi");
  const webdavSync = signal<WebDavSyncConfig>({ ...DEFAULT_WEBDAV_SYNC_CONFIG });
  const lan = signal<LanStatus>({ running: false });
  const importing = signal(false);
  const activeSession = signal<ActiveReaderSession | null>(null);
  const initialWinSize = untracked(windowSize);
  const viewportW = signal(initialWinSize.width > 200 ? initialWinSize.width : isMobile ? 390 : 1360);
  const viewportH = signal(initialWinSize.height > 200 ? initialWinSize.height : isMobile ? 844 : 860);
  const isCompact = computed(() => isCompactViewport(viewportW()));
  const openSettingsTrigger = signal(0);
  const toastText = signal("");
  const toastTone = signal<ToastTone>("default");
  let didBootAutoSync = false;

  // Keep viewport signals synced with native window/device size (including Android rotation).
  // Require both width & height > 200 so minimized/collapsed Windows states (e.g. 0x0 or 160x28)
  // never transiently flip `isCompact` and remount the desktop sidebar/logo.
  effect(() => {
    const ws = windowSize();
    if (ws.width > 200 && ws.height > 200) {
      viewportW.set(ws.width);
      viewportH.set(ws.height);
    }
  });

  // Ctrl+K / ⌘K Global Command Palette
  const cmdOpen = signal(false);
  const cmdQuery = signal("");
  const cmdSelectedIdx = signal(0);

  const effectiveDark = computed(() =>
    themeMode() === "system" ? colorScheme() === "dark" : themeMode() === "dark"
  );
  const theme = computed(() => resolveTheme(effectiveDark(), themePalette()));

  // Keep native window chrome / menus / scrollbars synced with active Darkroom Reader or theme mode
  effect(() => {
    if (activeSession()) {
      setColorScheme("dark");
    } else {
      setColorScheme(themeMode());
    }
  });

  let toastTimer: number | undefined;
  const showToast = (msg: string, tone?: ToastTone) => {
    const inferred: ToastTone =
      tone ??
      (/失败|错误|无效|failed|error|invalid|couldn't|失敗|エラー/i.test(msg)
        ? "danger"
        : /已保存|已完成|已开启|已导入|已恢复|已写回|已添加|扫描完成|刮削完成|整理完成|已还原|已撤销|已设为|saved|imported|restored|wrote|added|complete|enabled|undid|updated|set page|保存|完了|インポート|復元|追加|設定|オン|取り込み|更新しました/i.test(
            msg
          )
        ? "success"
        : "default");
    toastText.set(msg);
    toastTone.set(inferred);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastText.set(""), 2600);
  };
  cleanup(() => clearTimeout(toastTimer));

  const refreshLibrary = async () => {
    const [list, bms] = await Promise.all([
      callNative<BookRecord[]>("list_books"),
      callNative<BookmarkRecord[]>("list_all_bookmarks").catch(() => [] as BookmarkRecord[]),
    ]);
    books.set(list);
    allBookmarks.set(bms);
  };

  const runQuietAutoSync = async () => {
    const cfg = webdavSync();
    if (!cfg.autoSync || !cfg.url.trim()) return;
    try {
      const res = await callNative<{
        updatedBooks: number;
        mergedBookmarks: number;
        syncedAt: number;
        config?: Partial<WebDavSyncConfig>;
      }>("run_webdav_sync", { mode: "sync" });
      webdavSync.set({
        ...cfg,
        ...(res.config ?? {}),
        lastSyncAt: res.syncedAt,
      });
      if (res.updatedBooks > 0 || res.mergedBookmarks > 0) {
        const fresh = await callNative<BootstrapResponse>("bootstrap");
        hydrateBootstrap(fresh);
      }
    } catch {
      // Quiet background sync should never interrupt reading flow
    }
  };

  // Async bootstrap off UI thread
  const hydrateBootstrap = (res: BootstrapResponse) => {
    localBaseUrl.set(res.localBaseUrl);
    books.set(res.books);
    allBookmarks.set(res.bookmarks ?? []);
    remoteSources.set(res.remoteSources);
    watchedFolders.set(res.watchedFolders ?? []);
    readerSettings.set({ ...DEFAULT_READER_SETTINGS, ...(res.readerSettings ?? {}) });
    bookReaderOverrides.set(res.bookReaderOverrides ?? {});
    libraryPrefs.set({ ...DEFAULT_LIBRARY_PREFS, ...(res.libraryPrefs ?? {}) });
    themeMode.set(res.themeMode ?? (res.themeDark ? "dark" : "light"));
    themePalette.set(res.themePalette || "washi");
    webdavSync.set({ ...DEFAULT_WEBDAV_SYNC_CONFIG, ...(res.webdavSync ?? {}) });
    if (res.locale) {
      applyAppLocale(normalizeLocale(res.locale), false);
    } else {
      applyAppLocale(appLocale(), false);
    }
    lan.set(res.lan);
    if (!didBootAutoSync) {
      didBootAutoSync = true;
      void runQuietAutoSync();
    }
  };

  void callNative<BootstrapResponse>("bootstrap")
    .then(hydrateBootstrap)
    .catch((err) => showToast(tr("app.initFailed", { err: String(err) }), "danger"));

  // Poll watched folder background auto-imports when on library screen
  let watchPollTimer: number | undefined;
  effect(() => {
    clearInterval(watchPollTimer);
    if (activeSession() || watchedFolders().length === 0) return;
    watchPollTimer = setInterval(() => {
      void callNative<{ dirty: boolean }>("poll_watch_events")
        .then((res) => {
          if (res.dirty) {
            void refreshLibrary().then(() => showToast(tr("app.watchFoundNew"), "success"));
          }
        })
        .catch(() => {});
    }, 2800);
  });
  cleanup(() => clearInterval(watchPollTimer));

  const setTheme = (mode: ThemeMode, palette: PaletteId) => {
    themeMode.set(mode);
    themePalette.set(palette);
    const dark = mode === "system" ? colorScheme() === "dark" : mode === "dark";
    void callNative("set_theme", { mode, dark, palette }).catch(() => {});
  };

  const updateReaderSettings = (patch: Partial<ReaderSettings>) => {
    const merged: ReaderSettings = { ...readerSettings(), ...patch };
    readerSettings.set(merged);
    void callNative("save_reader_settings", merged as unknown as Record<string, unknown>).catch(() => {});
  };

  const setBookReaderOverride = (bookId: string, override: BookReaderOverride | null) => {
    const next = { ...bookReaderOverrides() };
    if (override) {
      next[bookId] = override;
    } else {
      delete next[bookId];
    }
    bookReaderOverrides.set(next);
    void callNative("set_book_reader_override", {
      bookId,
      override,
    }).catch(() => {});
  };

  const updateLibraryPrefs = (patch: Partial<LibraryPrefs>) => {
    const merged: LibraryPrefs = { ...libraryPrefs(), ...patch };
    libraryPrefs.set(merged);
    void callNative("save_library_prefs", merged as unknown as Record<string, unknown>).catch(() => {});
  };

  const findSiblingsFor = (book: BookRecord): BookRecord[] => {
    const key = resolvedSeriesOf(book).toLowerCase();
    const sameSeries = books().filter((b) => resolvedSeriesOf(b).toLowerCase() === key);
    if (sameSeries.length <= 1) return [book];
    const grouped = groupIntoSeries(sameSeries, "title");
    return grouped[0]?.books ?? [book];
  };

  const openBook = async (
    book: BookRecord,
    opts?: { initialPage?: number; startAtEnd?: boolean },
  ) => {
    try {
      const requestedInitial =
        opts?.initialPage !== undefined
          ? opts.initialPage
          : opts?.startAtEnd
          ? Math.max(0, (book.pageCount || 1) - 1)
          : book.currentPage;
      const res = await callNative<{
        book: BookRecord;
        pages: PageMeta[];
        pageCount: number;
        bookmarks: BookmarkRecord[];
        baseUrl: string;
      }>("open_book", { bookId: book.id, initialPage: requestedInitial });

      const maxPage = Math.max(0, res.pageCount - 1);
      const initialPage =
        opts?.initialPage !== undefined
          ? Math.max(0, Math.min(opts.initialPage, maxPage))
          : opts?.startAtEnd
          ? maxPage
          : Math.min(res.book.currentPage, maxPage);

      activeSession.set({
        book: res.book,
        bookId: res.book.id,
        title: res.book.title,
        pages: res.pages,
        pageCount: res.pageCount,
        baseUrl: res.baseUrl,
        initialPage,
        initialScrollOffset: opts?.initialPage !== undefined || opts?.startAtEnd ? 0 : res.book.scrollOffset,
        rtl: res.book.readDirection !== "ltr",
        bookmarks: res.bookmarks,
        siblings: findSiblingsFor(res.book),
      });
    } catch (err) {
      showToast(tr("app.openFailed", { err: String(err) }), "danger");
    }
  };

  const openRemoteBook = async (sourceId: string, path: string) => {
    showToast(tr("app.remoteConnecting"));
    try {
      const res = await callNative<{
        title: string;
        bookId?: string;
        remoteSessionId?: string;
        pages: PageMeta[];
        pageCount: number;
        baseUrl?: string;
        token?: string;
      }>("open_remote_book", { sourceId, path });
      if (res.baseUrl && (res.bookId || res.remoteSessionId)) {
        activeSession.set({
          bookId: res.bookId ?? res.remoteSessionId!,
          remoteSessionId: res.remoteSessionId,
          title: res.title,
          pages: res.pages,
          pageCount: res.pageCount,
          baseUrl: res.baseUrl,
          token: res.token,
          initialPage: 0,
          initialScrollOffset: 0,
          rtl: true,
          bookmarks: [],
        });
      } else {
        showToast(tr("app.remoteIncomplete"), "danger");
      }
    } catch (err) {
      showToast(tr("app.remoteOpenFailed", { err: String(err) }), "danger");
    }
  };

  const importFiles = async () => {
    if (importing()) return;
    importing.set(true);
    try {
      const res = await pickComicFiles();
      if (!res.cancelled) {
        await refreshLibrary();
        if (res.tooLargeNames.length > 0) {
          showToast(
            tr("platform.import.tooLarge", { names: res.tooLargeNames.join(", ") }),
            "danger"
          );
        } else if (res.imported.length === 1) {
          void openBook(res.imported[0]!);
        } else if (res.imported.length > 1) {
          showToast(tr("app.importedCount", { count: res.imported.length }), "success");
        }
      }
    } catch (err) {
      showToast(tr("app.importFailed", { err: String(err) }), "danger");
    } finally {
      importing.set(false);
    }
  };

  const importFolder = async () => {
    if (importing() || !hasDesktopApis) return;
    importing.set(true);
    showToast(tr("app.scanningFolder"));
    try {
      const res = await pickComicFolder();
      if (!res.cancelled) {
        await refreshLibrary();
        showToast(tr("app.scanImported", { count: res.imported.length }), "success");
      }
    } catch (err) {
      showToast(tr("app.folderImportFailed", { err: String(err) }), "danger");
    } finally {
      importing.set(false);
    }
  };

  const importPaths = async (paths: string[], autoOpenSingle = false) => {
    if (importing() || paths.length === 0) return;
    importing.set(true);
    showToast(tr("app.dropImporting", { count: paths.length }));
    try {
      const res = await callNative<{ imported: BookRecord[] }>("import_paths", { paths });
      await refreshLibrary();
      if (res.imported.length === 0) {
        showToast(tr("app.dropNoneFound"));
      } else if (res.imported.length === 1) {
        showToast(tr("app.dropImportedOne", { title: res.imported[0]!.title }), "success");
        if (autoOpenSingle) {
          void openBook(res.imported[0]!);
        }
      } else {
        showToast(tr("app.dropImportedMany", { count: res.imported.length }), "success");
        if (autoOpenSingle && res.imported[0]) {
          void openBook(res.imported[0]);
        }
      }
    } catch (err) {
      showToast(tr("app.dropFailed", { err: String(err) }), "danger");
    } finally {
      importing.set(false);
    }
  };

  const handlePairingUrl = async (rawUrl: string) => {
    const parsed = parseMaaiConnectUrl(rawUrl);
    if (!parsed) {
      showToast(tr("platform.lan.pairingInvalid"), "danger");
      return;
    }
    try {
      const all = await callNative<RemoteSourceConfig[]>("save_remote_source", parsed as unknown as Record<string, unknown>);
      remoteSources.set(all);
      showToast(tr("platform.lan.pairingAdded", { name: parsed.name }), "success");
    } catch (err) {
      showToast(String(err), "danger");
    }
  };

  // System file open (macOS Finder "Open With", Android Share Sheet / Open With)
  const unsubOpenFiles = Application.on("openFiles", (ev) => {
    if (ev.paths && ev.paths.length > 0) {
      void importPaths(ev.paths, true);
    }
  });
  cleanup(unsubOpenFiles);

  // macOS Dock icon reopen when window is hidden/minimized
  if (hasDesktopApis) {
    const mainWin = currentWindow();
    const unsubReopen = Application.on("reopen", () => {
      mainWin.show();
      mainWin.focus();
    });
    cleanup(unsubReopen);
  }

  // Deep link handler (`maai://connect?url=...&token=...&name=...`)
  const unsubUrlOpen = UrlScheme.on("open", (ev) => {
    if (ev.url) {
      void handlePairingUrl(ev.url);
    }
  });
  cleanup(unsubUrlOpen);

  // Android system back button handler for top-level overlays
  const unsubAppBack = BackHandler.on("press", () => {
    if (cmdOpen()) {
      cmdOpen.set(false);
      return true;
    }
    return false;
  });
  cleanup(unsubAppBack);

  const toggleLan = async (enable: boolean) => {
    try {
      const res = await callNative<LanStatus>("toggle_lan_share", { enable });
      lan.set(res);
      showToast(
        res.running ? tr("app.lanEnabled", { port: res.port ?? 17890 }) : tr("app.lanDisabled"),
        res.running ? "success" : "default"
      );
    } catch (err) {
      showToast(tr("app.lanFailed", { err: String(err) }), "danger");
    }
  };

  const openCommandPalette = () => {
    cmdQuery.set("");
    cmdSelectedIdx.set(0);
    cmdOpen.set(true);
  };

  const closeActiveReader = () => {
    activeSession.set(null);
    void refreshLibrary();
    void runQuietAutoSync();
    // Reclaim unleased manga bitmaps, encoded buffers, and book session after ReaderView unmounts
    setTimeout(() => {
      void callNative("release_reader_memory", {}).catch(() => {});
    }, 80);
  };

  // macOS Native Application Menu Bar & Dock Menu
  if (isMac) {
    effect(() => {
      // Track reactive locale & reading state so menu labels stay in sync
      void appLocale();
      const reading = Boolean(activeSession());
      Menu.setApplicationMenu([
        {
          label: "Maai",
          submenu: [
            { role: "about" },
            { type: "separator" },
            {
              label: tr("platform.menu.preferences"),
              shortcut: "mod+,",
              onSelect: () => {
                if (activeSession()) closeActiveReader();
                openSettingsTrigger.set(openSettingsTrigger() + 1);
              },
            },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "showAll" },
            { type: "separator" },
            { role: "quit" },
          ],
        },
        {
          label: tr("platform.menu.file"),
          submenu: [
            {
              label: tr("platform.menu.importFiles"),
              shortcut: "mod+o",
              onSelect: () => void importFiles(),
            },
            {
              label: tr("platform.menu.importFolder"),
              shortcut: "mod+shift+o",
              onSelect: () => void importFolder(),
            },
            { type: "separator" },
            reading
              ? {
                  label: tr("platform.menu.closeReader"),
                  shortcut: "mod+w",
                  onSelect: () => closeActiveReader(),
                }
              : { role: "close" },
          ],
        },
        {
          label: tr("platform.menu.edit"),
          submenu: [
            { role: "undo" },
            { role: "redo" },
            { type: "separator" },
            { role: "cut" },
            { role: "copy" },
            { role: "paste" },
            { role: "selectAll" },
          ],
        },
        {
          label: tr("platform.menu.view"),
          submenu: [
            {
              label: tr("platform.menu.commandPalette"),
              shortcut: "mod+k",
              onSelect: () => openCommandPalette(),
            },
            {
              label: tr("platform.menu.toggleTheme"),
              onSelect: () => setTheme(effectiveDark() ? "light" : "dark", themePalette()),
            },
            { type: "separator" },
            { role: "toggleFullScreen" },
          ],
        },
        {
          label: tr("platform.menu.window"),
          submenu: [{ role: "minimize" }, { role: "zoom" }],
        },
      ]);

      Menu.setDockMenu([
        {
          label: tr("platform.menu.importFiles"),
          onSelect: () => void importFiles(),
        },
        {
          label: tr("platform.menu.importFolder"),
          onSelect: () => void importFolder(),
        },
      ]);
    });
  }

  // Global Ctrl+K toggle
  const unbindCmdK = keymap.bind("mod+k", () => {
    if (cmdOpen()) {
      cmdOpen.set(false);
    } else {
      openCommandPalette();
    }
  });
  cleanup(unbindCmdK);

  const cmdEntries = computed<CmdEntry[]>(() => {
    const q = cmdQuery().trim().toLowerCase();
    const bookMatches: CmdEntry[] = books()
      .filter(
        (b) =>
          !q ||
          b.title.toLowerCase().includes(q) ||
          (b.series?.toLowerCase().includes(q) ?? false) ||
          (b.author?.toLowerCase().includes(q) ?? false) ||
          b.tags.some((tg) => tg.toLowerCase().includes(q))
      )
      .slice(0, 12)
      .map((b) => ({
        key: `book-${b.id}`,
        kind: "book",
        title: b.title,
        subtitle: [b.series, b.author].filter(Boolean).join(" · ") || b.sourcePath,
        meta: b.pageCount > 0 && b.lastReadAt > 0 ? `${b.currentPage + 1}/${b.pageCount}` : b.format.toUpperCase(),
        icon: "book-open",
        run: () => {
          cmdOpen.set(false);
          void openBook(b);
        },
      }));

    const allQuickActions: CmdEntry[] = [
      {
        key: "act-import-file",
        kind: "action",
        title: tr("cmd.importFile.title"),
        subtitle: tr("cmd.importFile.sub"),
        meta: tr("cmd.meta.action"),
        icon: "plus",
        run: () => {
          cmdOpen.set(false);
          void importFiles();
        },
      },
      {
        key: "act-import-folder",
        kind: "action",
        title: tr("cmd.importFolder.title"),
        subtitle: tr("cmd.importFolder.sub"),
        meta: tr("cmd.meta.action"),
        icon: "folder-plus",
        run: () => {
          cmdOpen.set(false);
          void importFolder();
        },
      },
      {
        key: "act-theme",
        kind: "action",
        title: effectiveDark() ? tr("cmd.toggleTheme.toLight") : tr("cmd.toggleTheme.toDark"),
        subtitle: tr("cmd.toggleTheme.sub"),
        meta: tr("cmd.meta.appearance"),
        icon: effectiveDark() ? "sun" : "moon",
        run: () => {
          setTheme(effectiveDark() ? "light" : "dark", themePalette());
          cmdOpen.set(false);
        },
      },
      {
        key: "act-lan",
        kind: "action",
        title: lan().running ? tr("cmd.lan.off") : tr("cmd.lan.on"),
        subtitle: lan().running
          ? tr("cmd.lan.subOn", { port: lan().port ?? 17890 })
          : tr("cmd.lan.subOff"),
        meta: tr("cmd.meta.network"),
        icon: "wifi",
        run: () => {
          cmdOpen.set(false);
          void toggleLan(!lan().running);
        },
      },
    ];
    const quickActions = allQuickActions.filter(
      (a) => !q || a.title.toLowerCase().includes(q) || a.subtitle.toLowerCase().includes(q)
    );

    return [...bookMatches, ...quickActions];
  });

  // Clamp selection index whenever query/matches change
  effect(() => {
    const len = cmdEntries().length;
    if (len === 0) {
      if (cmdSelectedIdx() !== 0) cmdSelectedIdx.set(0);
    } else if (cmdSelectedIdx() >= len) {
      cmdSelectedIdx.set(0);
    }
  });

  // Dynamic keyboard bindings ONLY while Command Palette is open (newest wins over Library/Reader)
  let unbindPaletteKeys: Array<() => void> = [];
  effect(() => {
    unbindPaletteKeys.forEach((u) => u());
    unbindPaletteKeys = [];
    if (!cmdOpen()) return;
    unbindPaletteKeys = [
      keymap.bind("escape", () => cmdOpen.set(false), { overFocused: true }),
      keymap.bind(
        "down",
        () => {
          const len = cmdEntries().length;
          if (len > 0) cmdSelectedIdx.set((cmdSelectedIdx() + 1) % len);
        },
        { overFocused: true }
      ),
      keymap.bind(
        "up",
        () => {
          const len = cmdEntries().length;
          if (len > 0) cmdSelectedIdx.set((cmdSelectedIdx() - 1 + len) % len);
        },
        { overFocused: true }
      ),
      keymap.bind(
        "enter",
        () => {
          const target = cmdEntries()[cmdSelectedIdx()];
          if (target) target.run();
        },
        { overFocused: true }
      ),
    ];
  });
  cleanup(() => unbindPaletteKeys.forEach((u) => u()));

  const toastDotColor = computed(() => {
    const t = theme();
    if (toastTone() === "danger") return t.danger;
    if (toastTone() === "success") return t.success;
    return t.accent;
  });

  return (
    <View
      onLayout={(e) => {
        if (e.bounds.size.width > 200 && e.bounds.size.height > 200) {
          viewportW.set(e.bounds.size.width);
          viewportH.set(e.bounds.size.height);
        }
      }}
      style={{ flex: 1, backgroundColor: theme().canvas, position: "relative" }}
    >
      <If when={activeSession()}>
        {(sess) => (
          <ReaderView
            session={sess}
            theme={theme}
            readerSettings={readerSettings}
            bookOverrides={bookReaderOverrides}
            initialStageW={untracked(viewportW)}
            initialStageH={untracked(viewportH)}
            onUpdateReaderSettings={updateReaderSettings}
            onSetBookOverride={setBookReaderOverride}
            onOpenSibling={(b, startAtEnd) => void openBook(b, { startAtEnd })}
            onBack={closeActiveReader}
            onToast={showToast}
          />
        )}
      </If>

      <If when={!activeSession()}>
        <LibraryView
          theme={theme}
          themeMode={themeMode}
          isCompact={isCompact}
          openSettingsTrigger={openSettingsTrigger}
          localBaseUrl={localBaseUrl}
          books={books}
          bookmarks={allBookmarks}
          remoteSources={remoteSources}
          watchedFolders={watchedFolders}
          libraryPrefs={libraryPrefs}
          webdavSync={webdavSync}
          lan={lan}
          importing={importing}
          onSetTheme={setTheme}
          onUpdateLibraryPrefs={updateLibraryPrefs}
          onWebDavSyncChanged={(cfg) => webdavSync.set(cfg)}
          onWatchedFoldersChanged={(list) => watchedFolders.set(list)}
          onRefresh={refreshLibrary}
          onReloadAll={async () => {
            const res = await callNative<BootstrapResponse>("bootstrap");
            hydrateBootstrap(res);
          }}
          onOpenBook={(b, initialPage) =>
            void openBook(b, initialPage !== undefined ? { initialPage } : undefined)
          }
          onOpenRemoteBook={(sid, p) => void openRemoteBook(sid, p)}
          onImportFiles={() => void importFiles()}
          onImportFolder={() => void importFolder()}
          onImportPaths={(paths) => void importPaths(paths)}
          onToggleLan={(en) => void toggleLan(en)}
          onRemoteSourcesChanged={(list) => remoteSources.set(list)}
          onOpenCommandPalette={openCommandPalette}
          onToast={showToast}
        />
      </If>

      {/* ==================== GLOBAL CTRL+K COMMAND PALETTE ==================== */}
      <If when={cmdOpen()}>
        <View
          onPress={() => cmdOpen.set(false)}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: theme().scrim,
            alignItems: "center",
            paddingTop: 88,
            paddingLeft: 24,
            paddingRight: 24,
          }}
        >
          <View
            onPress={() => {}}
            style={{
              width: "100%",
              maxWidth: 560,
              height: 448,
              borderRadius: 16,
              backgroundColor: theme().surface1,
              borderWidth: 1,
              borderColor: theme().borderStrong,
              boxShadow: theme().shadowOverlay,
              overflow: "hidden",
            }}
          >
            {/* Search Header */}
            <View
              style={{
                padding: 12,
                borderBottomWidth: 1,
                borderColor: theme().borderHairline,
              }}
            >
              <View
                style={{
                  height: 40,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme().border,
                  backgroundColor: theme().surface2,
                  paddingLeft: 12,
                  paddingRight: 12,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <MaaiIcon name="search" size={16} color={theme().textMuted} />
                <Input
                  autoFocus
                  value={cmdQuery()}
                  onChange={(e) => {
                    cmdQuery.set(e.value);
                    cmdSelectedIdx.set(0);
                  }}
                  onSubmit={() => {
                    const target = cmdEntries()[cmdSelectedIdx()];
                    if (target) target.run();
                  }}
                  placeholder={tr("cmd.placeholder")}
                  style={{
                    flex: 1,
                    height: 36,
                    borderWidth: 0,
                    backgroundColor: "transparent",
                    color: theme().textPrimary,
                    fontSize: 14,
                    fontFamily: FONT_SANS,
                  }}
                />
              </View>
            </View>

            {/* Match List */}
            <Scroll style={{ flex: 1 }}>
              <View style={{ padding: 8, gap: 2 }}>
                <If when={cmdEntries().length === 0}>
                  <View style={{ paddingTop: 48, paddingBottom: 48, alignItems: "center", gap: 8 }}>
                    <MaaiIcon name="search" size={24} color={theme().textMuted} />
                    <Text style={{ fontSize: 13, color: theme().textSecondary, fontFamily: FONT_SANS }}>
                      {tr("cmd.empty", { query: cmdQuery().trim() })}
                    </Text>
                  </View>
                </If>
                <Each of={cmdEntries()} key={(entry) => entry.key}>
                  {(entry, idx) => {
                    const isSelected = () => idx() === cmdSelectedIdx();
                    return (
                      <View
                        focusable
                        focusVisibleStyle={focusRingStyle(theme())}
                        onMouseEnter={() => cmdSelectedIdx.set(idx())}
                        onPress={() => entry().run()}
                        style={{
                          ...MOTION_INTERACTIVE,
                          minHeight: 44,
                          paddingLeft: 12,
                          paddingRight: 12,
                          paddingTop: 8,
                          paddingBottom: 8,
                          borderRadius: 8,
                          backgroundColor: isSelected() ? theme().surface2 : "transparent",
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 12,
                        }}
                      >
                        <MaaiIcon
                          name={entry().icon}
                          size={16}
                          hover={isSelected()}
                          color={isSelected() ? theme().textPrimary : theme().textMuted}
                        />
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text
                            style={{
                              fontSize: 14,
                              fontWeight: "500",
                              color: theme().textPrimary,
                              fontFamily: FONT_SANS,
                              numberOfLines: 1,
                              textOverflow: "ellipsis",
                            }}
                          >
                            {entry().title}
                          </Text>
                          <Text
                            style={{
                              fontSize: 12,
                              color: theme().textMuted,
                              fontFamily: FONT_SANS,
                              numberOfLines: 1,
                              textOverflow: "ellipsis",
                            }}
                          >
                            {entry().subtitle}
                          </Text>
                        </View>
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: "500",
                            color: isSelected() ? theme().accentText : theme().textMuted,
                            fontFamily: FONT_SANS,
                            fontVariant: TABULAR_NUMS,
                          }}
                        >
                          {entry().meta}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>

            {/* Keycap Footer */}
            <View
              style={{
                height: 36,
                paddingLeft: 16,
                paddingRight: 16,
                borderTopWidth: 1,
                borderColor: theme().borderHairline,
                backgroundColor: theme().canvas,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
                <KeycapHint theme={theme} keys="↑↓" label={tr("cmd.hint.select")} />
                <KeycapHint theme={theme} keys="Enter" label={tr("cmd.hint.open")} />
                <KeycapHint theme={theme} keys="Esc" label={tr("cmd.hint.close")} />
              </View>
              <Text
                style={{
                  fontSize: 12,
                  color: theme().textMuted,
                  fontFamily: FONT_SANS,
                  fontVariant: TABULAR_NUMS,
                }}
              >
                {tr("common.itemsCount", { count: cmdEntries().length })}
              </Text>
            </View>
          </View>
        </View>
      </If>

      {/* ==================== TOAST NOTIFICATION (NON-OBSTRUCTIVE) ==================== */}
      <If when={toastText()}>
        <View
          style={{
            pointerEvents: "none",
            position: "absolute",
            top: activeSession() ? Math.max(64, safeArea().top + 56) : undefined,
            bottom: activeSession()
              ? undefined
              : (isCompact() ? 76 : 24) + safeArea().bottom,
            left: 24,
            right: 24,
            alignItems: "center",
          }}
        >
          <View
            style={{
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 10,
              paddingBottom: 10,
              borderRadius: 10,
              backgroundColor: activeSession()
                ? theme().hudBg
                : theme().dark
                ? theme().surface2
                : "#18181b",
              borderWidth: 1,
              borderColor: activeSession()
                ? theme().hudBorder
                : theme().dark
                ? theme().borderStrong
                : "rgba(255,255,255,0.08)",
              boxShadow: "0 8px 24px rgba(0,0,0,0.28)",
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
            }}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: toastDotColor(),
              }}
            />
            <Text
              style={{
                fontSize: 13,
                fontWeight: "500",
                color: activeSession() ? theme().hudText : "#f4f4f5",
                fontFamily: FONT_SANS,
              }}
            >
              {toastText()}
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}

function KeycapHint(props: { theme: () => ThemeTokens; keys: string; label: string }) {
  const t = () => props.theme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View
        style={{
          height: 20,
          paddingLeft: 6,
          paddingRight: 6,
          borderRadius: 4,
          backgroundColor: t().surface2,
          borderWidth: 1,
          borderColor: t().border,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text style={{ fontSize: 11, fontWeight: "500", color: t().textSecondary, fontFamily: FONT_SANS }}>
          {props.keys}
        </Text>
      </View>
      <Text style={{ fontSize: 12, color: t().textMuted, fontFamily: FONT_SANS }}>{props.label}</Text>
    </View>
  );
}

mount(() => (
  <Window
    id="main"
    title="Maai · 间合"
    titleBar={{ style: "hidden", controls: isMac ? "system" : "app", height: 48 }}
    defaultSize={{ width: 1360, height: 860 }}
    defaultPosition="center"
    minSize={{ width: 880, height: 600 }}
    restoreBounds
  >
    <App />
  </Window>
));
