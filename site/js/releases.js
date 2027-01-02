import { SITE_CONFIG } from "./config.js";
import { t, onLocaleChange } from "./i18n.js";

let latestReleaseData = null;
let detectedOs = "other";

function detectVisitorOs() {
  const ua = (navigator.userAgent || "").toLowerCase();
  const platform = (navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();
  if (ua.includes("android")) return "android";
  if (platform.includes("mac") || ua.includes("macintosh")) return "macos";
  if (platform.includes("win") || ua.includes("windows")) return "windows";
  return "other";
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

function matchAssets(assets = []) {
  const find = (re) => assets.find((a) => a && typeof a.name === "string" && re.test(a.name));
  return {
    windows: find(/windows.*x64.*\.zip$/i) || find(/\.zip$/i),
    macos: find(/macos.*\.dmg$/i) || find(/\.dmg$/i),
    android: find(/android.*\.apk$/i) || find(/\.apk$/i),
    sha256: find(/SHA256SUMS\.txt$/i),
  };
}

function readCachedRelease() {
  try {
    const raw = sessionStorage.getItem(SITE_CONFIG.releaseCacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Date.now() - parsed.ts > SITE_CONFIG.releaseCacheTtlMs) return null;
    return parsed.data;
  } catch (_) {
    return null;
  }
}

function writeCachedRelease(data) {
  try {
    sessionStorage.setItem(
      SITE_CONFIG.releaseCacheKey,
      JSON.stringify({ ts: Date.now(), data })
    );
  } catch (_) {}
}

function renderReleaseUi() {
  const version = latestReleaseData?.tag_name || SITE_CONFIG.fallbackVersion;
  const heroVer = document.getElementById("hero-version-tag");
  if (heroVer) heroVer.textContent = version;

  // Highlight visitor's detected platform card
  document.querySelectorAll("[data-platform-card]").forEach((card) => {
    const isRec = detectedOs !== "other" && card.dataset.platformCard === detectedOs;
    card.classList.toggle("is-recommended", isRec);
  });

  // Update Hero CTA label to reflect visitor OS
  const heroCtaLabel = document.getElementById("hero-cta-label");
  if (heroCtaLabel) {
    if (detectedOs === "windows") heroCtaLabel.textContent = t("hero.ctaWin");
    else if (detectedOs === "macos") heroCtaLabel.textContent = t("hero.ctaMac");
    else if (detectedOs === "android") heroCtaLabel.textContent = t("hero.ctaAndroid");
    else heroCtaLabel.textContent = t("hero.ctaDownload");
  }

  const matched = matchAssets(latestReleaseData?.assets || []);
  const defaults = {
    windows: `Maai-${version}-windows-x64.zip`,
    macos: `Maai-${version}-macos-arm64.dmg`,
    android: `Maai-${version}-android-arm64.apk`,
  };

  ["windows", "macos", "android"].forEach((key) => {
    const asset = matched[key];
    const metaEl = document.querySelector(`[data-asset-meta="${key}"]`);
    const linkEl = document.querySelector(`[data-asset-link="${key}"]`);
    if (asset) {
      const sizeStr = formatBytes(asset.size);
      if (metaEl) metaEl.textContent = sizeStr ? `${asset.name} · ${sizeStr}` : asset.name;
      if (linkEl) linkEl.href = asset.browser_download_url;
    } else {
      if (metaEl) metaEl.textContent = defaults[key];
      if (linkEl) linkEl.href = SITE_CONFIG.releasesPageUrl;
    }
  });

  const shaEl = document.getElementById("sha256-link");
  if (shaEl) {
    if (matched.sha256) {
      shaEl.href = matched.sha256.browser_download_url;
      shaEl.hidden = false;
    } else {
      shaEl.hidden = true;
    }
  }

  const statusEl = document.getElementById("release-status-text");
  if (statusEl) {
    if (latestReleaseData?.tag_name) {
      const dateStr = latestReleaseData.published_at
        ? latestReleaseData.published_at.slice(0, 10)
        : "";
      statusEl.textContent = t("download.statusResolved", {
        version: latestReleaseData.tag_name,
        date: dateStr,
      });
    } else {
      statusEl.textContent = t("download.statusFallback", { version });
    }
  }
}

async function fetchLatestRelease() {
  const cached = readCachedRelease();
  if (cached) {
    latestReleaseData = cached;
    renderReleaseUi();
    return;
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;

  try {
    const res = await fetch(SITE_CONFIG.releasesApiUrl, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller?.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    const data = Array.isArray(raw) ? raw[0] : raw;
    if (data && data.tag_name) {
      latestReleaseData = data;
      writeCachedRelease(data);
    }
  } catch (_) {
    // Graceful fallback to releases page when offline, rate-limited, or unreleased
  } finally {
    if (timer) clearTimeout(timer);
    renderReleaseUi();
  }
}

let toastTimer = null;

function showToast(message) {
  const el = document.getElementById("copy-toast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("is-visible");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove("is-visible");
  }, 2000);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    showToast(t("download.copiedToast"));
  } catch (_) {
    showToast(t("download.copyFailed"));
  }
}

function initCopyButtons() {
  document.querySelectorAll("[data-copy-text]").forEach((btn) => {
    btn.addEventListener("click", () => {
      copyText(btn.dataset.copyText || "");
    });
  });

  const dockerBtn = document.getElementById("copy-docker-btn");
  const dockerCode = document.getElementById("docker-compose-code");
  if (dockerBtn && dockerCode) {
    dockerBtn.addEventListener("click", () => {
      copyText(dockerCode.textContent || "");
    });
  }
}

export function initReleases() {
  detectedOs = detectVisitorOs();
  initCopyButtons();
  renderReleaseUi();
  onLocaleChange(renderReleaseUi);
  fetchLatestRelease();
}
