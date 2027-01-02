/**
 * Site-wide configuration for Maai · 间合 product landing page.
 */
export const SITE_CONFIG = {
  repoOwner: "bolinghh",
  repoName: "maai",
  fallbackVersion: "v0.2.0",
  releasesPageUrl: "https://github.com/bolinghh/maai/releases",
  releasesApiUrl: "https://api.github.com/repos/bolinghh/maai/releases?per_page=1",
  releaseCacheKey: "maai-latest-release-v2",
  releaseCacheTtlMs: 10 * 60 * 1000,
};

/**
 * Optional real application screenshot overrides.
 *
 * To showcase real captured screenshots alongside the interactive preview:
 * 1. Place image files inside `site/assets/screenshots/` (e.g. `reader.webp`).
 * 2. Uncomment and point `preview` (or `reader` / `library`) to the relative path.
 * 3. The "Real Screenshot" tab will appear automatically in the showcase toolbar.
 */
export const SCREENSHOT_OVERRIDES = {
  // preview: "./assets/screenshots/maai-reader.webp",
  preview: "",
};
