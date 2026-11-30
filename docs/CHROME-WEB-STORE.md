# Chrome Web Store Release Guide

Vinyl Value Check is packaged for the Chrome Web Store with **Manifest V3**, **zero third-party runtime dependencies**, strict host permissions, and no `update_url` (so Chrome Web Store handles silent automatic updates for every user).

## 1. Build the Uploadable Store ZIP
```sh
npm run extension:pack
```
This outputs a clean, secret-free archive at `dist/vinyl-value-check-extension-v2.3.1.zip` (automatically excludes `local-config.json` and `.DS_Store`).

## 2. Ready-to-Use Store Assets
- **Store Icon (`128×128`)**: `extension/icons/icon128.png`
- **Small Promo Tile (`440×280`)**: `docs/store/promo-tile-440x280.png`
- **Store Screenshot (`1280×800`)**: `docs/store/screenshot-1280x800.png`
- **Additional Screenshots**: `docs/screenshots/youtube-search-popover.png`, `docs/screenshots/playlist-crate-digger.png`
- **Privacy Policy URL**: `https://github.com/jschof1/VinylValueCheck/blob/main/PRIVACY.md`
- **Homepage / Support URL**: `https://github.com/jschof1/VinylValueCheck`

## 3. Store Listing Copy

**Title:**
`Vinyl Value Check — Discogs Prices on YouTube`

**Short Description (≤ 132 chars):**
`See Discogs vinyl prices, VG+ guides, rarity & 1-click Wantlist actions right on YouTube tracks and playlists.`

**Category:**
`Entertainment` (or `Shopping`)

**Single Purpose Description:**
`Overlays Discogs vinyl marketplace prices, pressing details, and Wantlist controls onto YouTube music tracks and playlists.`

## 4. Permission Justifications (for Chrome Web Store Review)
- **`storage` & `unlimitedStorage`**: Saves user settings (currency, price mode, scan mode) and persists matched YouTube-to-Discogs prices locally so playlists never need to be refetched.
- **`identity`**: Launches Chrome's `launchWebAuthFlow` for 1-click Discogs OAuth 1.0a sign-in so each user uses their own Discogs API quota and Wantlist.
- **`alarms`**: Schedules periodic update checks against public GitHub Releases for unpacked/sideloaded builds.
- **Host permission `https://*.youtube.com/*`**: Reads visible video titles, durations, and descriptions on YouTube pages to overlay circular Discogs price badges and the Playlist Crate Digger dock.
- **Host permission `https://api.discogs.com/*`**: Queries Discogs search, release details, marketplace stats, condition price suggestions, and user Wantlist endpoints directly from the user's browser.
- **Host permission `https://vinyl-value-check-api.jackschofield1.workers.dev/*`**: Computes single-use OAuth 1.0a request signatures (keeping the app Consumer Secret server-side) and serves the sanitized shared price cache.

## 5. How Auto-Updates Work
- **Chrome Web Store installs**: Chrome checks and silently updates the extension automatically whenever you upload a bumped `manifest.json` version ZIP to the Developer Dashboard.
- **GitHub / Unpacked installs**: The built-in `chrome.alarms` checker polls GitHub Releases every 12 hours, displays a `NEW` badge on the toolbar icon when a newer version ships, and shows a direct download banner inside the popup.
