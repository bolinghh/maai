import { MaaiApi } from "maai-native";

export type PaletteId = "washi" | "indigo" | "celadon" | "monochrome";
export type ThemeMode = "system" | "light" | "dark";
export type ShelfId = "all" | "reading" | "unread" | "completed" | "favorite" | "bookmarks" | "remote";
export type SortBy = "recent" | "title" | "added";
export type GridDensity = "compact" | "comfortable" | "spacious";
export type LibraryViewMode = "grid" | "list";

export interface ReaderSettings {
  brightness: number;       // -50..50
  contrast: number;         // 60..150
  warmth: number;           // 0..100
  nightDim: number;         // 0..75 (soft darkroom dimming overlay %, preserves color fidelity)
  invert: boolean;
  sharpen: boolean;
  sharpenStrength: number;  // 0.3..3.0
  sharpenRadius: number;    // 1..3
  sharpenThreshold: number; // 0..40
  autoCrop: boolean;
  loupeZoom: number;        // 1.5..4.0
  defaultReadMode: "paged" | "webtoon";
  defaultDoublePage: boolean;
  defaultDirection: "rtl" | "ltr";
  autoScrollSpeed: number;  // 0.5..3.0
  splitSpread: boolean;     // split wide landscape spreads in single-page & webtoon modes
  seamlessChapter: boolean; // auto-advance across sibling volumes/chapters without extra prompt
  webtoonWidthPct: number;  // 40..100 (% of viewport width in webtoon mode)
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  brightness: 0,
  contrast: 100,
  warmth: 0,
  nightDim: 0,
  invert: false,
  sharpen: false,
  sharpenStrength: 1.0,
  sharpenRadius: 1,
  sharpenThreshold: 6,
  autoCrop: false,
  loupeZoom: 2.4,
  defaultReadMode: "paged",
  defaultDoublePage: true,
  defaultDirection: "rtl",
  autoScrollSpeed: 1.0,
  splitSpread: false,
  seamlessChapter: true,
  webtoonWidthPct: 85,
};

/** Optional per-book reader override stored per `bookId` when the user enables independent settings. */
export interface BookReaderOverride {
  readMode?: "paged" | "webtoon";
  doublePage?: boolean;
  direction?: "rtl" | "ltr";
  fitMode?: 0 | 1 | 2;
  splitSpread?: boolean;
  webtoonWidthPct?: number;
  nightDim?: number;
  brightness?: number;
  contrast?: number;
  warmth?: number;
  invert?: boolean;
  sharpen?: boolean;
  autoCrop?: boolean;
}

export interface WebDavSyncConfig {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
  remotePath: string;
  autoSync: boolean;
  lastSyncAt?: number;
}

export const DEFAULT_WEBDAV_SYNC_CONFIG: WebDavSyncConfig = {
  enabled: false,
  url: "",
  username: "",
  password: "",
  remotePath: "maai-sync.json",
  autoSync: false,
  lastSyncAt: 0,
};

export interface LibraryPrefs {
  viewMode: LibraryViewMode;
  gridDensity: GridDensity;
  autoScrapeCovers: boolean;
}

export const DEFAULT_LIBRARY_PREFS: LibraryPrefs = {
  viewMode: "grid",
  gridDensity: "comfortable",
  autoScrapeCovers: false,
};

export interface BookRecord {
  id: string;
  title: string;
  series?: string | null;
  author?: string | null;
  summary?: string | null;
  tags: string[];
  year?: number | null;
  format: string;
  sourceType: string;
  sourcePath: string;
  remoteSourceId?: string | null;
  pageCount: number;
  currentPage: number;
  scrollOffset: number;
  readDirection: "rtl" | "ltr" | string;
  spreadOffset?: number;
  autoSpread?: boolean;
  favorite: boolean;
  coverId?: string | null;
  coverRev: number;
  addedAt: number;
  lastReadAt: number;
  updatedAt: number;
}

export interface PageMeta {
  index: number;
  name: string;
  mime: string;
  size: number;
  width?: number | null;
  height?: number | null;
}

export interface BookmarkRecord {
  id: string;
  bookId: string;
  page: number;
  scrollOffset: number;
  label?: string | null;
  createdAt: number;
}

export interface LanStatus {
  running: boolean;
  port?: number;
  token?: string;
  name?: string;
  localIp?: string | null;
  pairingUri?: string | null;
}

export interface DiscoveredLanServer {
  id: string;
  name: string;
  host: string;
  port: number;
  baseUrl: string;
  version?: string;
}

export type RemoteSourceConfig =
  | { kind: "maaiServer"; id: string; name: string; baseUrl: string; token: string }
  | { kind: "webDav"; id: string; name: string; baseUrl: string; username?: string; password?: string }
  | { kind: "smb"; id: string; name: string; host: string; share: string; username?: string; password?: string; basePath: string };

export interface RemoteEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

export interface MetadataCandidate {
  source: string;
  id: string;
  title: string;
  series?: string | null;
  author?: string | null;
  summary?: string | null;
  tags: string[];
  year?: number | null;
  coverUrl?: string | null;
}

export interface OrganizeOp {
  comicId: string;
  oldPath: string;
  newPath: string;
  isDir: boolean;
}

export interface OrganizeResultItem {
  comicId: string;
  oldPath: string;
  newPath: string;
  ok: boolean;
  error?: string | null;
}

export interface SeriesGroup {
  key: string;
  name: string;
  books: BookRecord[];
  rep: BookRecord;
  latestReadAt: number;
  latestAddedAt: number;
  favorite: boolean;
  completedCount: number;
}

export interface ActiveReaderSession {
  book?: BookRecord;
  bookId: string;
  /** Non-empty when streaming a WebDAV / SMB book via the embedded local proxy. */
  remoteSessionId?: string;
  title: string;
  pages: PageMeta[];
  pageCount: number;
  baseUrl: string;
  token?: string;
  initialPage: number;
  initialScrollOffset?: number;
  rtl: boolean;
  bookmarks: BookmarkRecord[];
  /** Ordered sibling chapters in the same series (for prev/next chapter & dropdown). */
  siblings?: BookRecord[];
}

export interface BootstrapResponse {
  localBaseUrl: string;
  books: BookRecord[];
  bookmarks: BookmarkRecord[];
  remoteSources: RemoteSourceConfig[];
  watchedFolders: string[];
  readerSettings: ReaderSettings;
  bookReaderOverrides?: Record<string, BookReaderOverride>;
  libraryPrefs: LibraryPrefs;
  themeDark: boolean;
  themeMode?: ThemeMode;
  themePalette: PaletteId;
  locale?: string | null;
  webdavSync?: Partial<WebDavSyncConfig>;
  lan: LanStatus;
}

export async function callNative<T = unknown>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const raw = await MaaiApi.call(action, JSON.stringify(payload));
  return JSON.parse(raw) as T;
}

export async function importNativeBytes(
  fileName: string,
  bytes: Uint8Array,
): Promise<{ imported: BookRecord[] }> {
  const raw = await MaaiApi.importBytes(fileName, bytes);
  return JSON.parse(raw) as { imported: BookRecord[] };
}

export function coverUrlFor(baseUrl: string, book: BookRecord): string {
  return `${baseUrl}/api/v1/books/${encodeURIComponent(book.id)}/cover?rev=${book.coverRev}`;
}

export interface PageEnhancementOpts {
  maxWidth?: number;
  maxHeight?: number;
  smart?: boolean;
  slice?: number;
  sliceH?: number;
  half?: "left" | "right";
  autoCrop?: boolean;
  sharpen?: boolean;
  sharpenStrength?: number;
  sharpenRadius?: number;
  sharpenThreshold?: number;
}

export function pageUrlFor(
  baseUrl: string,
  bookId: string,
  index: number,
  token?: string,
  opts?: number | PageEnhancementOpts,
  remoteSessionId?: string,
): string {
  const params: string[] = [];
  if (token) params.push(`token=${encodeURIComponent(token)}`);
  const o: PageEnhancementOpts = typeof opts === "number" ? { maxWidth: opts } : (opts ?? {});
  if (o.smart) params.push("smart=1");
  if (o.maxWidth && o.maxWidth > 0) {
    params.push(`w=${Math.round(o.maxWidth)}`);
    if (!o.smart && o.slice === undefined && !o.half) params.push("fmt=webp");
  }
  if (o.maxHeight && o.maxHeight > 0) params.push(`h=${Math.round(o.maxHeight)}`);
  if (o.slice !== undefined && o.slice >= 0) {
    params.push(`slice=${Math.round(o.slice)}`);
    if (o.sliceH && o.sliceH > 0) params.push(`sliceH=${Math.round(o.sliceH)}`);
  }
  if (o.half === "left" || o.half === "right") {
    params.push(`half=${o.half}`);
  }
  if (o.autoCrop) params.push("crop=1");
  if (o.sharpen && (o.sharpenStrength ?? 0) > 0.05) {
    params.push(`sharp=${(o.sharpenStrength ?? 1.0).toFixed(2)}`);
    params.push(`srad=${Math.round(o.sharpenRadius ?? 1)}`);
    params.push(`sthr=${Math.round(o.sharpenThreshold ?? 6)}`);
  }
  const qs = params.length ? `?${params.join("&")}` : "";
  if (remoteSessionId) {
    return `${baseUrl}/api/v1/remote/${encodeURIComponent(remoteSessionId)}/page/${index}${qs}`;
  }
  return `${baseUrl}/api/v1/books/${encodeURIComponent(bookId)}/page/${index}${qs}`;
}

export function thumbUrlFor(
  baseUrl: string,
  bookId: string,
  index: number,
  token?: string,
  remoteSessionId?: string,
): string {
  const qs = token ? `?token=${encodeURIComponent(token)}` : "";
  if (remoteSessionId) {
    return `${baseUrl}/api/v1/remote/${encodeURIComponent(remoteSessionId)}/thumb/${index}${qs}`;
  }
  return `${baseUrl}/api/v1/books/${encodeURIComponent(bookId)}/thumb/${index}${qs}`;
}
