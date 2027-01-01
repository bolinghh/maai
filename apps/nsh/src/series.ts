import type { BookRecord, SeriesGroup, SortBy } from "./types";
import { appLocale } from "./i18n";
import {
  extractChapterNumber,
  extractVolumeNumber,
  inferSeriesFromPath,
  smartSeriesOf,
} from "./seriesNaming";

// Bounded memoization caches so typing/filtering across 1,000+ books stays sub-millisecond
const MAX_CACHE_ENTRIES = 12000;
const seriesNameCache = new Map<string, string>();
const sortKeyCache = new Map<string, [number, number]>();

function memoSeriesKey(book: BookRecord): string {
  return `${book.id}|${book.series ?? ""}|${book.title}|${book.sourcePath}|${book.format}`;
}

export function resolvedSeriesOf(book: BookRecord): string {
  if (book.series && book.series.trim()) return book.series.trim();
  const cacheKey = memoSeriesKey(book);
  const hit = seriesNameCache.get(cacheKey);
  if (hit !== undefined) return hit;

  const kind = book.format === "pdf" ? "pdf" : book.format === "dir" ? "images" : "archive";
  const fromPath = inferSeriesFromPath(book.sourcePath, kind);
  let resolved: string;
  if (fromPath && fromPath.trim()) {
    resolved = fromPath.trim();
  } else {
    const smart = smartSeriesOf(book.title);
    resolved = smart.trim() || book.title;
  }

  if (seriesNameCache.size >= MAX_CACHE_ENTRIES) seriesNameCache.clear();
  seriesNameCache.set(cacheKey, resolved);
  return resolved;
}

function chapterSortNums(title: string): [number, number] {
  const hit = sortKeyCache.get(title);
  if (hit) return hit;
  const pair: [number, number] = [extractVolumeNumber(title), extractChapterNumber(title)];
  if (sortKeyCache.size >= MAX_CACHE_ENTRIES) sortKeyCache.clear();
  sortKeyCache.set(title, pair);
  return pair;
}

function compareChapters(a: BookRecord, b: BookRecord): number {
  const [va, ca] = chapterSortNums(a.title);
  const [vb, cb] = chapterSortNums(b.title);
  if (va !== vb) {
    if (va < 0) return 1;
    if (vb < 0) return -1;
    return va - vb;
  }
  if (ca !== cb) {
    if (ca < 0) return 1;
    if (cb < 0) return -1;
    return ca - cb;
  }
  return a.title.localeCompare(b.title, appLocale(), { numeric: true, sensitivity: "base" });
}

export function groupIntoSeries(books: BookRecord[], sortBy: SortBy): SeriesGroup[] {
  const map = new Map<string, BookRecord[]>();
  for (const b of books) {
    const name = resolvedSeriesOf(b);
    const key = name.toLowerCase();
    const list = map.get(key);
    if (list) list.push(b);
    else map.set(key, [b]);
  }

  const groups: SeriesGroup[] = [];
  for (const [key, list] of map.entries()) {
    if (list.length > 1) list.sort(compareChapters);
    const name = resolvedSeriesOf(list[0]!);
    let latestReadAt = 0;
    let latestAddedAt = 0;
    let favorite = false;
    let completedCount = 0;
    let latestReadBook: BookRecord | null = null;

    for (const b of list) {
      if (b.lastReadAt > latestReadAt) {
        latestReadAt = b.lastReadAt;
        latestReadBook = b;
      }
      if (b.addedAt > latestAddedAt) latestAddedAt = b.addedAt;
      if (b.favorite) favorite = true;
      if (b.pageCount > 0 && b.currentPage + 1 >= b.pageCount) completedCount++;
    }

    const rep = list[0] ?? latestReadBook!;
    groups.push({
      key,
      name,
      books: list,
      rep,
      latestReadAt,
      latestAddedAt,
      favorite,
      completedCount,
    });
  }

  if (sortBy === "title") {
    groups.sort((a, b) => a.name.localeCompare(b.name, appLocale(), { numeric: true, sensitivity: "base" }));
  } else if (sortBy === "added") {
    groups.sort((a, b) => b.latestAddedAt - a.latestAddedAt);
  } else {
    groups.sort((a, b) => (b.latestReadAt - a.latestReadAt) || (b.latestAddedAt - a.latestAddedAt));
  }

  return groups;
}
