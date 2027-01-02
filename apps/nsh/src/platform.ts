import { Clipboard, Picker, platform } from "nsh";
import { FileDialog, isAvailable as isDesktopAvailable } from "nsh/desktop";
import { Haptics } from "nsh/mobile";
import {
  callNative,
  importNativeBytes,
  type BookRecord,
  type RemoteSourceConfig,
} from "./types";
import { tr } from "./i18n";

export const isMac = platform.os === "macos";
export const isWindows = platform.os === "windows";
export const isAndroid = platform.os === "android";
export const isIOS = platform.os === "ios";
export const isMobile = !platform.desktop;
export const isTouchDevice = isMobile;
export const hasDesktopApis = isDesktopAvailable && platform.desktop;

export function isCompactViewport(width: number): boolean {
  return isMobile || width < 768;
}

/** Platform-idiomatic shortcut label (`⌘K` on macOS, `Ctrl+K` on Windows/Linux, `""` on touch mobile). */
export function modKeyLabel(key: string): string {
  if (isMobile) return "";
  return isMac ? `⌘${key.toUpperCase()}` : `Ctrl+${key.toUpperCase()}`;
}

export function hapticSelection(): void {
  if (!isMobile) return;
  try {
    Haptics.selection();
  } catch {
    // Ignore on platforms without haptics motor
  }
}

export const COMIC_EXTENSIONS = [
  "cbz",
  "zip",
  "cbr",
  "rar",
  "cb7",
  "7z",
  "epub",
  "mobi",
  "azw3",
  "pdf",
];

export interface PickImportResult {
  cancelled: boolean;
  imported: BookRecord[];
  tooLargeNames: string[];
}

/** Cross-platform comic file picker (native main-thread FileDialog on Win/macOS, SAF Picker on Android). */
export async function pickComicFiles(): Promise<PickImportResult> {
  if (hasDesktopApis) {
    const paths = await FileDialog.openFiles({
      title: tr("cmd.importFile.title"),
      filters: [{ name: tr("platform.filter.comics"), extensions: COMIC_EXTENSIONS }],
    });
    if (!paths || paths.length === 0) {
      return { cancelled: true, imported: [], tooLargeNames: [] };
    }
    const res = await callNative<{ imported: BookRecord[] }>("import_paths", { paths });
    return { cancelled: false, imported: res.imported ?? [], tooLargeNames: [] };
  }

  const picked = await Picker.pickFiles({
    multiple: true,
    filters: [{ name: tr("platform.filter.comics"), extensions: COMIC_EXTENSIONS }],
  });
  if (!picked || picked.length === 0) {
    return { cancelled: true, imported: [], tooLargeNames: [] };
  }

  const imported: BookRecord[] = [];
  const tooLargeNames: string[] = [];
  for (const item of picked) {
    if (item.status === "tooLarge" || !item.file) {
      tooLargeNames.push(item.name);
      continue;
    }
    const ab = await item.file.arrayBuffer();
    const res = await importNativeBytes(item.name, new Uint8Array(ab));
    if (res.imported.length > 0) {
      imported.push(...res.imported);
    }
  }
  return { cancelled: false, imported, tooLargeNames };
}

/** Desktop-only comic folder picker (runs safely on main thread on macOS & Windows). */
export async function pickComicFolder(): Promise<{ cancelled: boolean; imported: BookRecord[] }> {
  if (!hasDesktopApis) {
    return { cancelled: true, imported: [] };
  }
  const folder = await FileDialog.openFolder({
    title: tr("cmd.importFolder.title"),
  });
  if (!folder) {
    return { cancelled: true, imported: [] };
  }
  const res = await callNative<{ imported: BookRecord[] }>("import_paths", { paths: [folder] });
  return { cancelled: false, imported: res.imported ?? [] };
}

/** Desktop-only watched folder picker. */
export async function pickWatchedFolder(): Promise<{
  cancelled: boolean;
  folders?: string[];
  importedCount?: number;
}> {
  if (!hasDesktopApis) {
    return { cancelled: true };
  }
  const folder = await FileDialog.openFolder({
    title: tr("settings.watch.add"),
  });
  if (!folder) {
    return { cancelled: true };
  }
  return callNative<{ cancelled: boolean; folders?: string[]; importedCount?: number }>(
    "add_watched_folder_path",
    { path: folder }
  );
}

/** Cross-platform backup export (Save dialog on desktop; app backup dir + clipboard on Android). */
export async function exportLibraryBackup(): Promise<{
  cancelled: boolean;
  path?: string;
  copiedToClipboard?: boolean;
}> {
  if (hasDesktopApis) {
    const dest = await FileDialog.saveFile({
      title: tr("lib.more.backup"),
      fileName: "maai-library-backup.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!dest) return { cancelled: true };
    const r = await callNative<{ cancelled: boolean; path?: string }>("export_backup_to_path", {
      path: dest,
    });
    return r;
  }

  const r = await callNative<{ json: string; fileName: string; savedPath: string }>(
    "export_backup_json"
  );
  let copied = false;
  try {
    await Clipboard.writeText(r.json);
    copied = true;
  } catch {
    copied = false;
  }
  return { cancelled: false, path: r.savedPath, copiedToClipboard: copied };
}

/** Cross-platform backup import (Open dialog on desktop; SAF Picker on Android). */
export async function importLibraryBackup(): Promise<{
  cancelled: boolean;
  books?: number;
  bookmarks?: number;
}> {
  if (hasDesktopApis) {
    const path = await FileDialog.openFile({
      title: tr("lib.more.restore"),
      filters: [{ name: tr("platform.filter.jsonBackup"), extensions: ["json"] }],
    });
    if (!path) return { cancelled: true };
    return callNative<{ cancelled: boolean; books?: number; bookmarks?: number }>(
      "import_backup_from_path",
      { path }
    );
  }

  const picked = await Picker.pickFiles({
    multiple: false,
    filters: [{ name: tr("platform.filter.jsonBackup"), extensions: ["json"] }],
  });
  const first = picked[0];
  if (!first || !first.file) return { cancelled: true };
  const text = await first.file.text();
  return callNative<{ cancelled: boolean; books?: number; bookmarks?: number }>(
    "import_backup_json",
    { json: text }
  );
}

/** Parse a `maai://connect?url=...&token=...&name=...` pairing URI into a `MaaiServer` source config. */
export function parseMaaiConnectUrl(rawUrl: string): RemoteSourceConfig | null {
  const trimmed = rawUrl.trim();
  if (!trimmed.toLowerCase().startsWith("maai://")) return null;
  try {
    // Parse query parameters safely without relying on non-http URL host quirks
    const qIdx = trimmed.indexOf("?");
    if (qIdx < 0) return null;
    const qs = trimmed.slice(qIdx + 1);
    const params = new Map<string, string>();
    for (const part of qs.split("&")) {
      if (!part) continue;
      const eq = part.indexOf("=");
      const k = decodeURIComponent((eq >= 0 ? part.slice(0, eq) : part).replace(/\+/g, " "));
      const v = eq >= 0 ? decodeURIComponent(part.slice(eq + 1).replace(/\+/g, " ")) : "";
      params.set(k, v);
    }
    const baseUrl = (params.get("url") ?? "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\/[^/\s]+/i.test(baseUrl)) return null;
    const token = (params.get("token") ?? "").trim();
    const name = (params.get("name") ?? "").trim() || baseUrl.replace(/^https?:\/\//i, "");
    return {
      kind: "maaiServer",
      id: `lan-${Date.now().toString(36)}`,
      name,
      baseUrl,
      token,
    };
  } catch {
    return null;
  }
}
