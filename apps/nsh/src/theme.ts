import { platform, type ViewStyle } from "nsh";
import type { PaletteId } from "./types";
import type { MessageKey } from "./i18n";

export const FONT_SANS =
  platform.os === "macos"
    ? '"-apple-system", "PingFang SC", "Hiragino Sans", "Noto Sans SC", "Noto Sans JP", sans-serif'
    : '"Noto Sans SC", "Noto Sans JP", "PingFang SC", "Hiragino Sans", "Microsoft YaHei UI", "Yu Gothic UI", "Segoe UI", sans-serif';
export const TABULAR_NUMS: ["tabular-nums"] = ["tabular-nums"];
export const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)" as const;

export const MOTION_INTERACTIVE: Partial<ViewStyle> = {
  cursor: "pointer",
  transitionProperty: "colors, opacity, transform",
  transitionDuration: 140,
  transitionTimingFunction: EASE_OUT,
};

export const MOTION_SURFACE: Partial<ViewStyle> = {
  transitionProperty: "colors, opacity, transform",
  transitionDuration: 180,
  transitionTimingFunction: EASE_OUT,
};

export interface ThemeTokens {
  dark: boolean;
  palette: PaletteId;
  canvas: string;
  surface1: string;
  surface2: string;
  surface3: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  border: string;
  borderHairline: string;
  borderStrong: string;
  accent: string;
  accentText: string;
  accentInk: string;
  chipActiveBg: string;
  chipActiveText: string;
  danger: string;
  dangerInk: string;
  dangerSoft: string;
  success: string;
  successSoft: string;
  stage: string;
  glassBg: string;
  scrim: string;
  shadowSm: string;
  shadowOverlay: string;
  /** Dedicated darkroom chrome for the full-bleed reader stage */
  hudBg: string;
  hudSurface: string;
  hudSurfaceHover: string;
  hudBorder: string;
  hudText: string;
  hudSecondary: string;
  hudMuted: string;
  hudActiveBg: string;
  hudActiveText: string;
}

export interface PaletteMeta {
  id: PaletteId;
  labelKey: MessageKey;
  subtitleKey: MessageKey;
  swatchLight: string;
  swatchDark: string;
}

export const PALETTES: PaletteMeta[] = [
  { id: "washi", labelKey: "palette.washi.label", subtitleKey: "palette.washi.subtitle", swatchLight: "#c84b31", swatchDark: "#e4694f" },
  { id: "indigo", labelKey: "palette.indigo.label", subtitleKey: "palette.indigo.subtitle", swatchLight: "#3b5bdb", swatchDark: "#7c92ff" },
  { id: "celadon", labelKey: "palette.celadon.label", subtitleKey: "palette.celadon.subtitle", swatchLight: "#2b6f63", swatchDark: "#5bb8a6" },
  { id: "monochrome", labelKey: "palette.monochrome.label", subtitleKey: "palette.monochrome.subtitle", swatchLight: "#18181b", swatchDark: "#e4e4e7" },
];

export const MOTION_HUD: Partial<ViewStyle> = {
  transitionProperty: "opacity, transform",
  transitionDuration: 200,
  transitionTimingFunction: EASE_OUT,
};

export function focusRingStyle(t: ThemeTokens, darkroom = false): ViewStyle {
  return {
    outlineWidth: 2,
    outlineColor: darkroom ? t.hudActiveText : t.accent,
    outlineOffset: 1,
  };
}

export function tooltipStyle(t: ThemeTokens, darkroom = false): ViewStyle {
  return {
    paddingLeft: 10,
    paddingRight: 10,
    paddingTop: 6,
    paddingBottom: 6,
    borderRadius: 6,
    backgroundColor: darkroom ? "rgba(24, 25, 29, 0.96)" : t.dark ? t.surface3 : "#18181b",
    borderWidth: 1,
    borderColor: darkroom ? "rgba(255,255,255,0.12)" : t.dark ? t.borderStrong : "rgba(255,255,255,0.08)",
    boxShadow: "0 6px 18px rgba(0,0,0,0.28)",
  };
}

export function resolveTheme(dark: boolean, palette: PaletteId): ThemeTokens {
  if (!dark) {
    switch (palette) {
      case "indigo":
        return {
          dark, palette,
          canvas: "#f7f8fa", surface1: "#ffffff", surface2: "#eef0f4", surface3: "#e2e6ee",
          textPrimary: "#14171f", textSecondary: "#4e5668", textMuted: "#6b7385",
          border: "#dfe3ec", borderHairline: "rgba(20,23,31,0.08)", borderStrong: "rgba(20,23,31,0.16)",
          accent: "#3b5bdb", accentText: "#3451c7", accentInk: "#ffffff",
          chipActiveBg: "#edf2ff", chipActiveText: "#2f4ac2",
          danger: "#b4342d", dangerInk: "#ffffff", dangerSoft: "#fbeae7",
          success: "#217a54", successSoft: "#e6f5ee",
          stage: "#0d1016", glassBg: "rgba(255,255,255,0.92)", scrim: "rgba(14,15,17,0.44)",
          shadowSm: "0 1px 2px rgba(20,23,31,0.06)", shadowOverlay: "0 12px 32px rgba(20,23,31,0.14)",
          hudBg: "rgba(18,22,32,0.88)", hudSurface: "rgba(255,255,255,0.08)", hudSurfaceHover: "rgba(255,255,255,0.14)",
          hudBorder: "rgba(255,255,255,0.11)", hudText: "#eef1f7", hudSecondary: "#b0b8c9", hudMuted: "#7f889c",
          hudActiveBg: "rgba(124,146,255,0.22)", hudActiveText: "#a7b7ff",
        };
      case "celadon":
        return {
          dark, palette,
          canvas: "#f8f9f7", surface1: "#ffffff", surface2: "#ecefed", surface3: "#dfe5e1",
          textPrimary: "#1b201e", textSecondary: "#4f5a55", textMuted: "#68746e",
          border: "#dde3df", borderHairline: "rgba(27,32,30,0.08)", borderStrong: "rgba(27,32,30,0.16)",
          accent: "#2b6f63", accentText: "#235f54", accentInk: "#ffffff",
          chipActiveBg: "#e6f3f0", chipActiveText: "#1f5c51",
          danger: "#b4342d", dangerInk: "#ffffff", dangerSoft: "#fbeae7",
          success: "#217a54", successSoft: "#e6f5ee",
          stage: "#0d1211", glassBg: "rgba(255,255,255,0.92)", scrim: "rgba(14,15,17,0.44)",
          shadowSm: "0 1px 2px rgba(27,32,30,0.06)", shadowOverlay: "0 12px 32px rgba(27,32,30,0.14)",
          hudBg: "rgba(18,24,23,0.88)", hudSurface: "rgba(255,255,255,0.08)", hudSurfaceHover: "rgba(255,255,255,0.14)",
          hudBorder: "rgba(255,255,255,0.11)", hudText: "#ecf2f0", hudSecondary: "#aec0ba", hudMuted: "#7d8f89",
          hudActiveBg: "rgba(91,184,166,0.22)", hudActiveText: "#7dd1c0",
        };
      case "monochrome":
        return {
          dark, palette,
          canvas: "#fafafa", surface1: "#ffffff", surface2: "#f1f1f2", surface3: "#e4e4e7",
          textPrimary: "#141415", textSecondary: "#52525b", textMuted: "#71717a",
          border: "#e5e5e7", borderHairline: "rgba(20,20,21,0.08)", borderStrong: "rgba(20,20,21,0.16)",
          accent: "#18181b", accentText: "#18181b", accentInk: "#ffffff",
          chipActiveBg: "#e8e8eb", chipActiveText: "#141415",
          danger: "#b4342d", dangerInk: "#ffffff", dangerSoft: "#fbeae7",
          success: "#217a54", successSoft: "#e6f5ee",
          stage: "#0b0b0c", glassBg: "rgba(255,255,255,0.92)", scrim: "rgba(14,15,17,0.44)",
          shadowSm: "0 1px 2px rgba(20,20,21,0.06)", shadowOverlay: "0 12px 32px rgba(20,20,21,0.14)",
          hudBg: "rgba(18,18,20,0.88)", hudSurface: "rgba(255,255,255,0.08)", hudSurfaceHover: "rgba(255,255,255,0.14)",
          hudBorder: "rgba(255,255,255,0.11)", hudText: "#f4f4f5", hudSecondary: "#b4b4bc", hudMuted: "#82828c",
          hudActiveBg: "rgba(244,244,245,0.18)", hudActiveText: "#f4f4f5",
        };
      default:
        return {
          dark, palette: "washi",
          canvas: "#faf9f6", surface1: "#ffffff", surface2: "#f2f0eb", surface3: "#e7e4dc",
          textPrimary: "#18181b", textSecondary: "#54524d", textMuted: "#73706a",
          border: "#e5e2da", borderHairline: "rgba(24,24,27,0.08)", borderStrong: "rgba(24,24,27,0.16)",
          accent: "#c84b31", accentText: "#b23d25", accentInk: "#ffffff",
          chipActiveBg: "#fbece8", chipActiveText: "#a53620",
          danger: "#b4342d", dangerInk: "#ffffff", dangerSoft: "#fbeae7",
          success: "#217a54", successSoft: "#e6f5ee",
          stage: "#0e0f11", glassBg: "rgba(255,255,255,0.92)", scrim: "rgba(14,15,17,0.44)",
          shadowSm: "0 1px 2px rgba(24,24,27,0.06)", shadowOverlay: "0 12px 32px rgba(24,24,27,0.14)",
          hudBg: "rgba(20,21,24,0.88)", hudSurface: "rgba(255,255,255,0.08)", hudSurfaceHover: "rgba(255,255,255,0.14)",
          hudBorder: "rgba(255,255,255,0.11)", hudText: "#f3f4f6", hudSecondary: "#b2b6be", hudMuted: "#818691",
          hudActiveBg: "rgba(228,105,79,0.22)", hudActiveText: "#f49580",
        };
    }
  } else {
    switch (palette) {
      case "indigo":
        return {
          dark, palette,
          canvas: "#0e1117", surface1: "#161a23", surface2: "#1f2432", surface3: "#2a3144",
          textPrimary: "#eef1f7", textSecondary: "#a3acc0", textMuted: "#768096",
          border: "#262d3d", borderHairline: "rgba(238,241,247,0.08)", borderStrong: "rgba(238,241,247,0.16)",
          accent: "#7c92ff", accentText: "#97a9ff", accentInk: "#0d1226",
          chipActiveBg: "rgba(124,146,255,0.17)", chipActiveText: "#a7b7ff",
          danger: "#f08a80", dangerInk: "#1a0a09", dangerSoft: "rgba(240,138,128,0.15)",
          success: "#58c996", successSoft: "rgba(88,201,150,0.15)",
          stage: "#090b10", glassBg: "rgba(22,26,35,0.90)", scrim: "rgba(0,0,0,0.62)",
          shadowSm: "none", shadowOverlay: "0 16px 40px rgba(0,0,0,0.46)",
          hudBg: "rgba(18,22,32,0.88)", hudSurface: "rgba(255,255,255,0.08)", hudSurfaceHover: "rgba(255,255,255,0.14)",
          hudBorder: "rgba(255,255,255,0.11)", hudText: "#eef1f7", hudSecondary: "#b0b8c9", hudMuted: "#7f889c",
          hudActiveBg: "rgba(124,146,255,0.22)", hudActiveText: "#a7b7ff",
        };
      case "celadon":
        return {
          dark, palette,
          canvas: "#101514", surface1: "#171e1c", surface2: "#202927", surface3: "#2b3734",
          textPrimary: "#ecf2f0", textSecondary: "#a1b2ac", textMuted: "#748680",
          border: "#263330", borderHairline: "rgba(236,242,240,0.08)", borderStrong: "rgba(236,242,240,0.16)",
          accent: "#5bb8a6", accentText: "#72cbb9", accentInk: "#0c1b18",
          chipActiveBg: "rgba(91,184,166,0.16)", chipActiveText: "#7dd1c0",
          danger: "#f08a80", dangerInk: "#1a0a09", dangerSoft: "rgba(240,138,128,0.15)",
          success: "#58c996", successSoft: "rgba(88,201,150,0.15)",
          stage: "#090d0c", glassBg: "rgba(23,30,28,0.90)", scrim: "rgba(0,0,0,0.62)",
          shadowSm: "none", shadowOverlay: "0 16px 40px rgba(0,0,0,0.46)",
          hudBg: "rgba(18,24,23,0.88)", hudSurface: "rgba(255,255,255,0.08)", hudSurfaceHover: "rgba(255,255,255,0.14)",
          hudBorder: "rgba(255,255,255,0.11)", hudText: "#ecf2f0", hudSecondary: "#aec0ba", hudMuted: "#7d8f89",
          hudActiveBg: "rgba(91,184,166,0.22)", hudActiveText: "#7dd1c0",
        };
      case "monochrome":
        return {
          dark, palette,
          canvas: "#0c0c0e", surface1: "#151518", surface2: "#1f1f23", surface3: "#2c2c31",
          textPrimary: "#f4f4f5", textSecondary: "#a8a8b2", textMuted: "#7b7b85",
          border: "#28282d", borderHairline: "rgba(244,244,245,0.08)", borderStrong: "rgba(244,244,245,0.16)",
          accent: "#e4e4e7", accentText: "#f4f4f5", accentInk: "#111113",
          chipActiveBg: "rgba(244,244,245,0.13)", chipActiveText: "#f4f4f5",
          danger: "#f08a80", dangerInk: "#1a0a09", dangerSoft: "rgba(240,138,128,0.15)",
          success: "#58c996", successSoft: "rgba(88,201,150,0.15)",
          stage: "#080809", glassBg: "rgba(21,21,24,0.90)", scrim: "rgba(0,0,0,0.62)",
          shadowSm: "none", shadowOverlay: "0 16px 40px rgba(0,0,0,0.46)",
          hudBg: "rgba(18,18,20,0.88)", hudSurface: "rgba(255,255,255,0.08)", hudSurfaceHover: "rgba(255,255,255,0.14)",
          hudBorder: "rgba(255,255,255,0.11)", hudText: "#f4f4f5", hudSecondary: "#b4b4bc", hudMuted: "#82828c",
          hudActiveBg: "rgba(244,244,245,0.18)", hudActiveText: "#f4f4f5",
        };
      default:
        return {
          dark, palette: "washi",
          canvas: "#111214", surface1: "#191b1e", surface2: "#22252a", surface3: "#2d3138",
          textPrimary: "#f3f4f6", textSecondary: "#a7acb6", textMuted: "#7a7f8a",
          border: "#2a2e35", borderHairline: "rgba(243,244,246,0.08)", borderStrong: "rgba(243,244,246,0.16)",
          accent: "#e4694f", accentText: "#f0836b", accentInk: "#1a0c09",
          chipActiveBg: "rgba(228,105,79,0.16)", chipActiveText: "#f49580",
          danger: "#f08a80", dangerInk: "#1a0a09", dangerSoft: "rgba(240,138,128,0.15)",
          success: "#58c996", successSoft: "rgba(88,201,150,0.15)",
          stage: "#0e0f11", glassBg: "rgba(25,27,30,0.90)", scrim: "rgba(0,0,0,0.62)",
          shadowSm: "none", shadowOverlay: "0 16px 40px rgba(0,0,0,0.46)",
          hudBg: "rgba(20,21,24,0.88)", hudSurface: "rgba(255,255,255,0.08)", hudSurfaceHover: "rgba(255,255,255,0.14)",
          hudBorder: "rgba(255,255,255,0.11)", hudText: "#f3f4f6", hudSecondary: "#b2b6be", hudMuted: "#818691",
          hudActiveBg: "rgba(228,105,79,0.22)", hudActiveText: "#f49580",
        };
    }
  }
}
