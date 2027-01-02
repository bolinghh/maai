import { signal, View } from "nsh";
import { focusRingStyle, MOTION_INTERACTIVE, type ThemeTokens } from "./theme";
import { MaaiIcon } from "./Icons";
import { isMac, isMobile } from "./platform";

/**
 * Native-hit-tested window controls (`desktop={{ windowControl }}`) rendered in-flow
 * inside `<TitleBar>`, guaranteeing crisp contrast in both Light Washi and Darkroom HUD
 * and preventing sibling toolbar controls from ever overlapping caption buttons on resize.
 * On macOS (native traffic lights) and mobile (Android/iOS), this renders nothing.
 */
export function WindowControls(props: {
  theme: () => ThemeTokens;
  darkroom?: boolean;
}) {
  if (isMac || isMobile) return null;
  const t = () => props.theme();
  const minHovered = signal(false);
  const maxHovered = signal(false);
  const closeHovered = signal(false);

  const iconColor = () => (props.darkroom ? t().hudText : t().textPrimary);
  const hoverBg = () => (props.darkroom ? "rgba(255,255,255,0.12)" : t().surface2);
  const dividerColor = () => (props.darkroom ? t().hudBorder : t().borderHairline);

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        height: "100%",
        flexShrink: 0,
      }}
    >
      <View
        style={{
          width: 1,
          height: 16,
          backgroundColor: dividerColor(),
          marginLeft: 4,
          marginRight: 4,
        }}
      />

      {/* Minimize */}
      <View
        focusable
        focusVisibleStyle={focusRingStyle(t(), props.darkroom)}
        desktop={{ windowControl: "minimize" }}
        onMouseEnter={() => minHovered.set(true)}
        onMouseLeave={() => minHovered.set(false)}
        style={{
          ...MOTION_INTERACTIVE,
          width: 44,
          height: "100%",
          backgroundColor: minHovered() ? hoverBg() : "transparent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <MaaiIcon name="minus" size={14} color={iconColor()} />
      </View>

      {/* Maximize / Restore (supports Windows 11 Snap Layouts via native hit-test) */}
      <View
        focusable
        focusVisibleStyle={focusRingStyle(t(), props.darkroom)}
        desktop={{ windowControl: "maximize" }}
        onMouseEnter={() => maxHovered.set(true)}
        onMouseLeave={() => maxHovered.set(false)}
        style={{
          ...MOTION_INTERACTIVE,
          width: 44,
          height: "100%",
          backgroundColor: maxHovered() ? hoverBg() : "transparent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <MaaiIcon name="square" size={12} color={iconColor()} />
      </View>

      {/* Close */}
      <View
        focusable
        focusVisibleStyle={focusRingStyle(t(), props.darkroom)}
        desktop={{ windowControl: "close" }}
        onMouseEnter={() => closeHovered.set(true)}
        onMouseLeave={() => closeHovered.set(false)}
        style={{
          ...MOTION_INTERACTIVE,
          width: 44,
          height: "100%",
          backgroundColor: closeHovered() ? "#c42b1c" : "transparent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <MaaiIcon name="x" size={14} color={closeHovered() ? "#ffffff" : iconColor()} />
      </View>
    </View>
  );
}
