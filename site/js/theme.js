const PALETTE_KEY = "maai-palette";
const MODE_KEY = "maai-mode";

const VALID_PALETTES = new Set(["washi", "indigo", "celadon", "monochrome"]);
const VALID_MODES = new Set(["system", "light", "dark"]);

const THEME_COLOR_MAP = {
  light: {
    washi: "#faf9f6",
    indigo: "#f7f8fa",
    celadon: "#f8f9f7",
    monochrome: "#fafafa",
  },
  dark: {
    washi: "#111214",
    indigo: "#0e1117",
    celadon: "#101514",
    monochrome: "#0c0c0e",
  },
};

let currentPalette = "washi";
let currentMode = "system";

function getSystemDark() {
  return Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

function resolveDark(mode) {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return getSystemDark();
}

function applyThemeToDom() {
  const root = document.documentElement;
  const isDark = resolveDark(currentMode);
  const resolved = isDark ? "dark" : "light";

  root.dataset.palette = currentPalette;
  root.dataset.theme = resolved;

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", THEME_COLOR_MAP[resolved][currentPalette] || "#faf9f6");
  }

  document.querySelectorAll("[data-palette-select]").forEach((btn) => {
    const selected = btn.dataset.paletteSelect === currentPalette;
    btn.setAttribute("aria-checked", String(selected));
  });

  document.querySelectorAll("[data-mode-select]").forEach((btn) => {
    const selected = btn.dataset.modeSelect === currentMode;
    btn.setAttribute("aria-pressed", String(selected));
  });

  const quickToggle = document.getElementById("theme-quick-toggle");
  if (quickToggle) {
    const sun = quickToggle.querySelector(".icon-sun");
    const moon = quickToggle.querySelector(".icon-moon");
    if (sun && moon) {
      sun.toggleAttribute("hidden", !isDark);
      moon.toggleAttribute("hidden", isDark);
    }
    quickToggle.setAttribute("aria-pressed", String(isDark));
  }
}

export function setPalette(palette) {
  if (!VALID_PALETTES.has(palette)) return;
  currentPalette = palette;
  try {
    localStorage.setItem(PALETTE_KEY, palette);
  } catch (_) {}
  applyThemeToDom();
}

export function setThemeMode(mode) {
  if (!VALID_MODES.has(mode)) return;
  currentMode = mode;
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch (_) {}
  applyThemeToDom();
}

export function toggleLightDark() {
  const isDark = resolveDark(currentMode);
  setThemeMode(isDark ? "light" : "dark");
}

export function initTheme() {
  try {
    const savedPalette = localStorage.getItem(PALETTE_KEY);
    if (savedPalette && VALID_PALETTES.has(savedPalette)) {
      currentPalette = savedPalette;
    }
    const savedMode = localStorage.getItem(MODE_KEY);
    if (savedMode && VALID_MODES.has(savedMode)) {
      currentMode = savedMode;
    }
  } catch (_) {}

  applyThemeToDom();

  document.querySelectorAll("[data-palette-select]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setPalette(btn.dataset.paletteSelect);
    });
  });

  document.querySelectorAll("[data-mode-select]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setThemeMode(btn.dataset.modeSelect);
    });
  });

  const quickToggle = document.getElementById("theme-quick-toggle");
  if (quickToggle) {
    quickToggle.addEventListener("click", toggleLightDark);
  }

  if (window.matchMedia) {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onMediaChange = () => {
      if (currentMode === "system") applyThemeToDom();
    };
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", onMediaChange);
    }
  }
}
