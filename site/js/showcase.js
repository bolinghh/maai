import { SCREENSHOT_OVERRIDES } from "./config.js";
import { t, onLocaleChange } from "./i18n.js";

/**
 * Three original monochrome manga double-page spreads rendered in crisp SVG,
 * echoing Maai's crescent moon, halftone screentone, and quiet Eastern architecture.
 */
const SPREADS = [
  {
    pages: ["01", "02"],
    timing: "CBZ · zune-jpeg · 2.1ms",
    primary: `
      <svg viewBox="0 0 300 420" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <pattern id="tone-a" width="6" height="6" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="1.05" fill="#18181b" opacity="0.22"/>
          </pattern>
          <linearGradient id="sky-a" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#17171a"/>
            <stop offset="68%" stop-color="#2e2f35"/>
            <stop offset="100%" stop-color="#d7d2c8"/>
          </linearGradient>
        </defs>
        <rect x="6" y="6" width="288" height="408" fill="#faf7f0"/>
        <!-- Top wide panel: moonlit ridge -->
        <rect x="14" y="14" width="272" height="170" fill="url(#sky-a)" stroke="#18181b" stroke-width="2.4"/>
        <rect x="14" y="14" width="272" height="170" fill="url(#tone-a)"/>
        <path d="M236 42 a18 18 0 1 0 16 26 a14 14 0 1 1 -16 -26 z" fill="#faf7f0"/>
        <path d="M14 152 Q82 114 154 138 T286 122 L286 184 L14 184 Z" fill="#18181b"/>
        <path d="M14 164 Q106 138 190 154 T286 146 L286 184 L14 184 Z" fill="#2c2b29" opacity="0.65"/>
        <!-- Bottom split panels -->
        <rect x="14" y="196" width="128" height="206" fill="#f3efe6" stroke="#18181b" stroke-width="2.4"/>
        <rect x="14" y="196" width="128" height="206" fill="url(#tone-a)"/>
        <line x1="56" y1="196" x2="56" y2="402" stroke="#18181b" stroke-width="1.6"/>
        <line x1="98" y1="196" x2="98" y2="402" stroke="#18181b" stroke-width="1.6"/>
        <line x1="14" y1="252" x2="142" y2="252" stroke="#18181b" stroke-width="1.6"/>
        <line x1="14" y1="308" x2="142" y2="308" stroke="#18181b" stroke-width="1.6"/>
        <line x1="14" y1="362" x2="142" y2="362" stroke="#18181b" stroke-width="1.6"/>
        <!-- Speech bubble -->
        <ellipse cx="78" cy="244" rx="28" ry="42" fill="#faf7f0" stroke="#18181b" stroke-width="2"/>
        <text x="78" y="232" text-anchor="middle" font-size="13" font-weight="700" fill="#18181b">静</text>
        <text x="78" y="250" text-anchor="middle" font-size="13" font-weight="700" fill="#18181b">寂</text>
        <text x="78" y="268" text-anchor="middle" font-size="13" font-weight="700" fill="#18181b">。</text>
        <!-- Bottom-right angled dramatic panel -->
        <polygon points="154,196 286,196 286,402 154,402" fill="#1b1c20" stroke="#18181b" stroke-width="2.4"/>
        <polygon points="154,288 286,262 286,402 154,402" fill="#ece7dc"/>
        <path d="M168 394 L208 294 L222 294 L204 394 Z" fill="#18181b"/>
        <path d="M238 394 L254 316 L264 316 L256 394 Z" fill="#18181b"/>
        <circle cx="256" cy="230" r="14" fill="none" stroke="#faf7f0" stroke-width="1.6" opacity="0.7"/>
      </svg>
      <span class="page-folio tnum">01</span>
    `,
    secondary: `
      <svg viewBox="0 0 300 420" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <pattern id="tone-b" width="5" height="5" patternUnits="userSpaceOnUse">
            <circle cx="1.8" cy="1.8" r="0.95" fill="#18181b" opacity="0.28"/>
          </pattern>
        </defs>
        <rect x="6" y="6" width="288" height="408" fill="#faf7f0"/>
        <!-- Vertical left panel -->
        <rect x="14" y="14" width="102" height="388" fill="#ede8dc" stroke="#18181b" stroke-width="2.4"/>
        <rect x="14" y="14" width="102" height="190" fill="url(#tone-b)"/>
        <path d="M36 402 L58 210 L74 210 L96 402 Z" fill="#18181b" opacity="0.9"/>
        <circle cx="65" cy="166" r="24" fill="#faf7f0" stroke="#18181b" stroke-width="2"/>
        <!-- Top-right corridor panel -->
        <rect x="128" y="14" width="158" height="196" fill="#faf7f0" stroke="#18181b" stroke-width="2.4"/>
        <line x1="128" y1="14" x2="206" y2="112" stroke="#18181b" stroke-width="1.5"/>
        <line x1="286" y1="14" x2="206" y2="112" stroke="#18181b" stroke-width="1.5"/>
        <line x1="128" y1="210" x2="206" y2="112" stroke="#18181b" stroke-width="1.5"/>
        <line x1="286" y1="210" x2="206" y2="112" stroke="#18181b" stroke-width="1.5"/>
        <rect x="180" y="84" width="52" height="58" fill="#18181b"/>
        <rect x="189" y="93" width="34" height="40" fill="#faf7f0"/>
        <!-- Bottom-right panel echoing Maai logo crescent -->
        <polygon points="128,242 286,216 286,402 128,402" fill="#17171a" stroke="#18181b" stroke-width="2.4"/>
        <rect x="128" y="316" width="158" height="46" fill="url(#tone-b)"/>
        <rect x="128" y="348" width="158" height="54" fill="#141416"/>
        <line x1="128" y1="348" x2="286" y2="348" stroke="#faf7f0" stroke-width="1.8"/>
        <path d="M242 248 a16 16 0 1 0 14 22 a12 12 0 1 1 -14 -22 z" fill="#faf7f0"/>
      </svg>
      <span class="page-folio tnum">02</span>
    `,
  },
  {
    pages: ["03", "04"],
    timing: "CBZ · SIMD Lanczos3 · 1.8ms",
    primary: `
      <svg viewBox="0 0 300 420" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <pattern id="tone-c" width="6" height="6" patternUnits="userSpaceOnUse">
            <line x1="0" y1="6" x2="6" y2="0" stroke="#18181b" stroke-width="0.9" opacity="0.22"/>
          </pattern>
        </defs>
        <rect x="6" y="6" width="288" height="408" fill="#faf7f0"/>
        <!-- Dynamic speedline panel -->
        <rect x="14" y="14" width="272" height="232" fill="#f6f2e8" stroke="#18181b" stroke-width="2.4"/>
        <g stroke="#18181b" stroke-width="1.2" opacity="0.45">
          <line x1="14" y1="36" x2="132" y2="128"/>
          <line x1="14" y1="78" x2="124" y2="130"/>
          <line x1="14" y1="130" x2="118" y2="132"/>
          <line x1="14" y1="184" x2="124" y2="136"/>
          <line x1="286" y1="28" x2="176" y2="126"/>
          <line x1="286" y1="90" x2="184" y2="130"/>
          <line x1="286" y1="160" x2="180" y2="138"/>
          <line x1="286" y1="214" x2="170" y2="144"/>
        </g>
        <circle cx="152" cy="132" r="56" fill="#faf7f0" stroke="#18181b" stroke-width="2.4"/>
        <path d="M116 144 Q152 92 188 144" fill="none" stroke="#18181b" stroke-width="3.2"/>
        <circle cx="152" cy="118" r="7" fill="#18181b"/>
        <!-- Lower twin panels -->
        <rect x="14" y="258" width="130" height="144" fill="url(#tone-c)" stroke="#18181b" stroke-width="2.4"/>
        <rect x="156" y="258" width="130" height="144" fill="#191a1d" stroke="#18181b" stroke-width="2.4"/>
        <path d="M174 366 Q220 296 270 342" fill="none" stroke="#faf7f0" stroke-width="2.4"/>
        <rect x="34" y="286" width="90" height="86" fill="#faf7f0" stroke="#18181b" stroke-width="1.8"/>
        <text x="79" y="336" text-anchor="middle" font-size="16" font-weight="700" fill="#18181b">間合</text>
      </svg>
      <span class="page-folio tnum">03</span>
    `,
    secondary: `
      <svg viewBox="0 0 300 420" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <pattern id="tone-d" width="5" height="5" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="1" fill="#18181b" opacity="0.24"/>
          </pattern>
        </defs>
        <rect x="6" y="6" width="288" height="408" fill="#faf7f0"/>
        <!-- Full-bleed shrine torii silhouette -->
        <rect x="14" y="14" width="272" height="388" fill="#eee9dd" stroke="#18181b" stroke-width="2.4"/>
        <rect x="14" y="14" width="272" height="220" fill="url(#tone-d)"/>
        <!-- Torii gate -->
        <rect x="44" y="128" width="212" height="16" rx="3" fill="#18181b"/>
        <rect x="62" y="164" width="176" height="12" fill="#18181b"/>
        <rect x="82" y="142" width="18" height="202" fill="#18181b"/>
        <rect x="200" y="142" width="18" height="202" fill="#18181b"/>
        <!-- Stone steps -->
        <rect x="48" y="344" width="204" height="12" fill="#2c2c30"/>
        <rect x="34" y="362" width="232" height="14" fill="#1f1f23"/>
        <rect x="14" y="382" width="272" height="20" fill="#18181b"/>
        <!-- Caption box -->
        <rect x="228" y="32" width="38" height="118" fill="#faf7f0" stroke="#18181b" stroke-width="2"/>
        <text x="247" y="64" text-anchor="middle" font-size="13" font-weight="700" fill="#18181b">風</text>
        <text x="247" y="88" text-anchor="middle" font-size="13" font-weight="700" fill="#18181b">止</text>
        <text x="247" y="112" text-anchor="middle" font-size="13" font-weight="700" fill="#18181b">む</text>
      </svg>
      <span class="page-folio tnum">04</span>
    `,
  },
  {
    pages: ["05", "06"],
    timing: "PDFium · 32 MiB LRU · 3.2ms",
    primary: `
      <svg viewBox="0 0 300 420" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <pattern id="tone-e" width="6" height="6" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="1.1" fill="#18181b" opacity="0.2"/>
          </pattern>
        </defs>
        <rect x="6" y="6" width="288" height="408" fill="#faf7f0"/>
        <!-- Calm sea horizon -->
        <rect x="14" y="14" width="272" height="130" fill="#18181b" stroke="#18181b" stroke-width="2.4"/>
        <circle cx="96" cy="72" r="22" fill="#faf7f0"/>
        <line x1="14" y1="112" x2="286" y2="112" stroke="#faf7f0" stroke-width="1.4" opacity="0.7"/>
        <line x1="56" y1="126" x2="140" y2="126" stroke="#faf7f0" stroke-width="1.4" opacity="0.5"/>
        <!-- Mid panel: rain over rooftops -->
        <rect x="14" y="156" width="272" height="118" fill="#f2ede2" stroke="#18181b" stroke-width="2.4"/>
        <rect x="14" y="156" width="272" height="118" fill="url(#tone-e)"/>
        <polygon points="14,274 96,210 186,274" fill="#18181b"/>
        <polygon points="132,274 226,200 286,248 286,274" fill="#2c2c31"/>
        <!-- Bottom epilogue panel -->
        <rect x="14" y="286" width="272" height="116" fill="#faf7f0" stroke="#18181b" stroke-width="2.4"/>
        <line x1="36" y1="344" x2="264" y2="344" stroke="#18181b" stroke-width="1.5" stroke-dasharray="4 4"/>
        <rect x="112" y="316" width="76" height="54" fill="#faf7f0" stroke="#18181b" stroke-width="2"/>
        <text x="150" y="349" text-anchor="middle" font-size="14" font-weight="700" fill="#18181b">つづく</text>
      </svg>
      <span class="page-folio tnum">05</span>
    `,
    secondary: `
      <svg viewBox="0 0 300 420" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <rect x="6" y="6" width="288" height="408" fill="#faf7f0"/>
        <rect x="14" y="14" width="272" height="388" fill="#f4efe4" stroke="#18181b" stroke-width="2.4"/>
        <rect x="34" y="34" width="232" height="348" fill="none" stroke="#18181b" stroke-width="1.2" opacity="0.45"/>
        <circle cx="150" cy="176" r="46" fill="#18181b"/>
        <path d="M156 146 a26 26 0 1 0 22 38 a20 20 0 1 1 -22 -38 z" fill="#faf7f0"/>
        <text x="150" y="268" text-anchor="middle" font-size="18" font-weight="700" letter-spacing="4" fill="#18181b">MAAI</text>
        <text x="150" y="294" text-anchor="middle" font-size="12" fill="#54524d">PURE RUST · ZERO FLICKER</text>
      </svg>
      <span class="page-folio tnum">06</span>
    `,
  },
];

const state = {
  view: "reader",
  spreadIndex: 0,
  mode: "double", // single | double | webtoon
  dir: "rtl", // rtl | ltr
  nightDim: 0,
  sharpen: false,
  crop: false,
  shelf: "all",
};

function updateWindowChrome() {
  const win = document.getElementById("app-window");
  const titleEl = document.getElementById("window-title");
  const metaEl = document.getElementById("window-meta");
  if (!win || !titleEl || !metaEl) return;

  win.dataset.view = state.view;
  const spread = SPREADS[state.spreadIndex];

  if (state.view === "reader") {
    const pageLabel =
      state.mode === "single"
        ? spread.pages[0]
        : `${spread.pages[0]}–${spread.pages[1]}`;
    titleEl.textContent = t("showcase.readerTitle", { pages: pageLabel });
    metaEl.textContent = spread.timing;
  } else if (state.view === "library") {
    titleEl.textContent = t("showcase.libraryTitle");
    metaEl.textContent = "SQLite WAL · LAN :17890";
  } else {
    titleEl.textContent = t("showcase.screenshotTitle");
    metaEl.textContent = "NSH Native";
  }
}

function renderReader() {
  const stage = document.getElementById("panel-reader");
  const spreadEl = document.getElementById("reader-spread");
  const primarySlot = document.getElementById("page-slot-primary");
  const secondarySlot = document.getElementById("page-slot-secondary");
  const dimLayer = document.getElementById("night-dim-layer");
  const dimVal = document.getElementById("night-dim-value");
  const counter = document.getElementById("reader-page-counter");
  const dirBtn = document.getElementById("toggle-direction");
  const sharpenBtn = document.getElementById("toggle-sharpen");
  const cropBtn = document.getElementById("toggle-crop");

  if (!stage || !spreadEl || !primarySlot || !secondarySlot) return;

  const spread = SPREADS[state.spreadIndex];
  primarySlot.innerHTML = spread.primary;
  secondarySlot.innerHTML = spread.secondary;

  spreadEl.dataset.mode = state.mode;
  spreadEl.dataset.dir = state.dir;
  stage.dataset.sharpen = String(state.sharpen);
  stage.dataset.crop = String(state.crop);

  if (dimLayer) dimLayer.style.opacity = String(state.nightDim / 100);
  if (dimVal) dimVal.textContent = `${state.nightDim}%`;

  if (counter) {
    const label =
      state.mode === "single"
        ? `${spread.pages[0]} / 06`
        : `${spread.pages[0]}–${spread.pages[1]} / 06`;
    counter.textContent = label;
  }

  document.querySelectorAll("[data-read-mode]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.readMode === state.mode));
  });

  if (dirBtn) {
    dirBtn.setAttribute("aria-pressed", String(state.dir === "rtl"));
    dirBtn.textContent = state.dir === "rtl" ? t("showcase.dirRtl") : t("showcase.dirLtr");
  }

  if (sharpenBtn) sharpenBtn.setAttribute("aria-pressed", String(state.sharpen));
  if (cropBtn) cropBtn.setAttribute("aria-pressed", String(state.crop));

  updateWindowChrome();
}

function renderLibrary() {
  const heading = document.getElementById("lib-heading");
  const shelfKeyMap = {
    all: "showcase.shelfAll",
    reading: "showcase.shelfReading",
    favorite: "showcase.shelfFavorite",
    remote: "showcase.shelfRemote",
  };

  if (heading) {
    heading.textContent = t(shelfKeyMap[state.shelf] || "showcase.shelfAll");
  }

  document.querySelectorAll("[data-shelf-filter]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.shelfFilter === state.shelf));
  });

  document.querySelectorAll("#lib-grid .series-card").forEach((card) => {
    const shelves = (card.dataset.shelves || "").split(/\s+/);
    const visible = state.shelf === "all" || shelves.includes(state.shelf);
    card.classList.toggle("is-hidden", !visible);
  });
}

function switchView(view) {
  state.view = view;
  const panels = {
    reader: document.getElementById("panel-reader"),
    library: document.getElementById("panel-library"),
    screenshot: document.getElementById("panel-screenshot"),
  };

  Object.entries(panels).forEach(([key, panel]) => {
    if (panel) panel.hidden = key !== view;
  });

  document.querySelectorAll("[data-showcase-tab]").forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.showcaseTab === view));
  });

  updateWindowChrome();
}

function stepSpread(delta) {
  const total = SPREADS.length;
  state.spreadIndex = (state.spreadIndex + delta + total) % total;
  renderReader();
}

export function initShowcase() {
  // Enable optional real screenshot tab if configured in config.js
  if (SCREENSHOT_OVERRIDES.preview) {
    const tab = document.getElementById("tab-screenshot");
    const img = document.getElementById("screenshot-preview-img");
    if (tab && img) {
      img.src = SCREENSHOT_OVERRIDES.preview;
      tab.hidden = false;
    }
  }

  document.querySelectorAll("[data-showcase-tab]").forEach((tab) => {
    tab.addEventListener("click", () => {
      switchView(tab.dataset.showcaseTab);
    });
  });

  document.querySelectorAll("[data-read-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.mode = btn.dataset.readMode;
      renderReader();
    });
  });

  const dirBtn = document.getElementById("toggle-direction");
  if (dirBtn) {
    dirBtn.addEventListener("click", () => {
      state.dir = state.dir === "rtl" ? "ltr" : "rtl";
      renderReader();
    });
  }

  const dimSlider = document.getElementById("night-dim-slider");
  if (dimSlider) {
    dimSlider.addEventListener("input", () => {
      state.nightDim = Number(dimSlider.value) || 0;
      renderReader();
    });
  }

  const sharpenBtn = document.getElementById("toggle-sharpen");
  if (sharpenBtn) {
    sharpenBtn.addEventListener("click", () => {
      state.sharpen = !state.sharpen;
      renderReader();
    });
  }

  const cropBtn = document.getElementById("toggle-crop");
  if (cropBtn) {
    cropBtn.addEventListener("click", () => {
      state.crop = !state.crop;
      renderReader();
    });
  }

  const prevBtn = document.getElementById("reader-prev");
  const nextBtn = document.getElementById("reader-next");
  if (prevBtn) {
    prevBtn.addEventListener("click", () => {
      stepSpread(state.dir === "rtl" ? 1 : -1);
    });
  }
  if (nextBtn) {
    nextBtn.addEventListener("click", () => {
      stepSpread(state.dir === "rtl" ? -1 : 1);
    });
  }

  const readerPanel = document.getElementById("panel-reader");
  if (readerPanel) {
    readerPanel.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepSpread(state.dir === "rtl" ? 1 : -1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        stepSpread(state.dir === "rtl" ? -1 : 1);
      }
    });
  }

  document.querySelectorAll("[data-shelf-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.shelf = btn.dataset.shelfFilter;
      renderLibrary();
    });
  });

  renderReader();
  renderLibrary();
  switchView("reader");

  onLocaleChange(() => {
    renderReader();
    renderLibrary();
  });
}
