# Chrome Web Store Release Guide

Vinyl Value Check is packaged for the Chrome Web Store with **Manifest V3**, **zero third-party runtime dependencies**, minimal permissions (`storage`, `unlimitedStorage`, `identity`), and native Chrome Web Store automatic updates.

## 1. Build the Uploadable Store ZIP
```sh
npm run extension:pack:store
```
This outputs a clean, secret-free Chrome Web Store archive at `dist/vinyl-value-check-chrome-web-store-v2.3.2.zip`:
- Excludes `local-config.json` and `.DS_Store`
- Omits `alarms` (Chrome Web Store handles auto-updates natively, and GitHub update UI is automatically disabled on store builds)

## 2. Ready-to-Use Store Assets (Exact Dimensions, 24-bit RGB, No Alpha)
- **Store Icon (`128×128`)**: `extension/icons/icon128.png`
- **Small Promo Tile (`440×280`)**: `docs/store/promo-tile-440x280.png`
- **Screenshot 1 (`1280×800` — Playlist Crate Digger)**: `docs/store/screenshot-1-playlist-1280x800.png`
- **Screenshot 2 (`1280×800` — Search & Detail Popover)**: `docs/store/screenshot-2-search-popover-1280x800.png`
- **Screenshot 3 (`1280×800` — Overview & Dark Popup)**: `docs/store/screenshot-3-popup-overview-1280x800.png`
- **Privacy Policy URL**: `https://github.com/jschof1/VinylValueCheck/blob/main/PRIVACY.md`
- **Homepage / Support URL**: `https://github.com/jschof1/VinylValueCheck`

## 3. Store Listing Copy

**Title:**
`Vinyl Value Check — Discogs Prices on YouTube`

**Summary (≤ 132 chars):**
`See Discogs vinyl prices, VG+ guides, rarity & 1-click Wantlist actions right on YouTube tracks and playlists.`

**Detailed Description:**
```text
Spot Discogs vinyl bargains, VG+ condition guides, pressing rarity, and 1-click Wantlist actions directly on YouTube.

Vinyl Value Check is built for crate diggers, DJs, and vinyl collectors who discover records on YouTube and want instant Discogs market prices without opening dozens of tabs.

KEY FEATURES
• Circular Vinyl Price Badges on YouTube: Color-coded price rings appear on thumbnails across Home, Search, Subscriptions, Playlists, Liked Videos, and Watch sidebars (≤£15, £15–45, £45–120, £120+).
• Instant Detail Popover: Click any badge to inspect Lowest For Sale, M / NM / VG+ / VG Discogs condition guides, label, catalog number, year, country, Have/Want rarity ratio, direct Discogs & Shop links, and a pressing switcher.
• 1-Click Wantlist & Batch Playlist Wantlist: Add or remove individual pressings from your Discogs Wantlist on YouTube, or batch-add all matched tracks (or only your active price filter) from any playlist.
• Playlist Crate Digger Dock: See playlist total/top/low values, scan large 500+ track playlists smoothly within Discogs rate limits, and filter rows by price tier.
• 1-Click Discogs Sign-In (OAuth): Connect your Discogs account in one click—no developer tokens or manual API keys needed. Supports GBP, USD, EUR, JPY, CAD, and AUD.
• Permanent Local + Shared Caching: Matched tracks are saved so revisited playlists load instantaneously without refetching Discogs (with manual refresh anytime).

This extension uses Discogs' API but is not affiliated with, sponsored, or endorsed by Discogs. Discogs is a trademark of Zink Media, LLC.
```

**Category:**
`Entertainment` (or `Shopping`)

**Language:**
`English (UK)` or `English`

## 4. Privacy Practices Tab (Exact Review Answers)

**Single Purpose Description:**
`Overlays Discogs vinyl marketplace prices, pressing details, and Wantlist controls onto YouTube music tracks and playlists.`

**Permission Justifications:**
- **`storage`**: Saves user preferences (currency, badge price mode, auto-scan mode), encrypted Discogs OAuth session state, and the local cache of looked-up track prices.
- **`unlimitedStorage`**: Stores matched YouTube-to-Discogs vinyl prices persistently so users digging through large music playlists do not need to re-query Discogs repeatedly.
- **`identity`**: Launches Chrome's `chrome.identity.launchWebAuthFlow` for 1-click Discogs OAuth 1.0a authentication so each user accesses Discogs using their own account quota and Wantlist.
- **Host permissions (`https://*.youtube.com/*`, `https://api.discogs.com/*`, `https://vinyl-value-check-api.jackschofield1.workers.dev/*`)**:
  - `*.youtube.com`: Reads visible video titles, durations, and descriptions on YouTube pages to overlay circular Discogs price badges, the Watch bar, and the Playlist Crate Digger dock.
  - `api.discogs.com`: Sends search, release, marketplace stats, condition price guide, and user-initiated Wantlist requests directly from the user's browser.
  - `vinyl-value-check-api.jackschofield1.workers.dev`: Computes single-use OAuth 1.0a request signatures (keeping the app Consumer Secret server-side) and serves a sanitized shared cache of public release prices (all personal fields stripped).

**Remote Code:**
- Select **No, I am not using Remote code** (all JavaScript is bundled inside the extension package; zero remote scripts or `eval`).

**Data Usage Disclosures:**
- **Authentication information**: Checked only if declaring OAuth session handling — explain clearly in Privacy Policy that OAuth session tokens stay encrypted in local `chrome.storage.local` and are never logged or shared with third parties beyond Discogs OAuth signing.
- **Website content**: Checked (reads visible YouTube track titles, video IDs, durations, and descriptions on `youtube.com` solely to match vinyl releases on Discogs).
- Certify all 3 Limited Use declarations:
  - Do not sell or transfer user data to third parties outside approved use cases.
  - Do not use or transfer user data for purposes unrelated to the item's single purpose.
  - Do not use or transfer user data to determine creditworthiness or for lending purposes.
