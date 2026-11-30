<div align="center">

<img src="docs/brand/logo-512.png" width="92" height="92" alt="Vinyl Value Check icon" />

# Vinyl Value Check

**See live Discogs vinyl prices right on top of YouTube tracks and playlists.**

A fast, zero-dependency Chrome extension built for crate diggers, DJs, and vinyl collectors. Spot bargains, check VG+ market values, inspect pressings, and add records straight to your Discogs Wantlist without leaving YouTube.

[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](https://github.com/jschof1/VinylValueCheck/releases/latest)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-22c55e?style=flat-square)](#architecture)
[![License: MIT](https://img.shields.io/badge/license-MIT-f59e0b?style=flat-square)](LICENSE)
[![Download Extension](https://img.shields.io/badge/download-latest%20zip-ec4899?style=flat-square)](https://github.com/jschof1/VinylValueCheck/releases/latest)

</div>

---

<p align="center">
  <img src="docs/screenshots/playlist-crate-digger.png" alt="YouTube playlist with circular Discogs price badges and Playlist Crate Digger dock" width="100%" />
</p>

<p align="center">
  <img src="docs/screenshots/youtube-search-popover.png" alt="YouTube search results with circular vinyl badge and detailed Discogs popover" width="68%" />
  <img src="docs/screenshots/extension-popup.png" alt="Vinyl Value Check extension popup with 1-click Discogs OAuth" width="29%" />
</p>

---

## Why Vinyl Value Check?

Digging for records on YouTube usually means copying titles into Discogs tab after tab just to find out whether a track is a £6 bargain or a £180 grail. **Vinyl Value Check** puts the Discogs price directly onto every track thumbnail across YouTube:

- **Circular vinyl price badges** in the top-left corner of thumbnails on Home, Search, Subscriptions, Playlists, Liked Videos, and Watch sidebars — color-coded by price tier:
  - 🟢 **≤ £15** Bargain
  - 🟡 **£15 – £45** Mid-range
  - 🟠 **£45 – £120** Collectible
  - 🩷 **£120+** Grail
  - A pink corner dot marks pressings already in your **Discogs Wantlist**.
- **Click any badge for the full breakdown** (without leaving YouTube):
  - **Lowest for sale** (+ live count of copies available)
  - **VG+ / NM / M / VG** Discogs condition price guide
  - Label, catalog number, year, country, format, and **Have / Want** rarity ratio
  - Direct **Discogs** & **Shop** links + **1-click Add / Remove Wantlist**
  - **Switch pressing** between candidate Discogs pressings or refine the search inline
- **Watch page price bar**: Reads direct `discogs.com/release/...` or `/master/...` links from video descriptions and verifies linked YouTube video IDs & tracklist durations for exact pressing matches.
- **Playlist Crate Digger dock** (on `/playlist` pages & Liked Videos):
  - Shows live progress (`checked / total`), playlist **Total / Top / Low** value, and remaining Discogs API quota
  - **Price All** steadily scans huge 500+ track playlists in background cruise control without breaking rate limits
  - **Batch `+ Wantlist`** adds all matched releases in the playlist (or only your active price filter like `≤£15`) straight to your Discogs Wantlist — deduplicated by release ID and rate-limit paced
  - **1-click Price Tier Filters** (`All`, `≤£15`, `£15–45`, `£45+`) dim non-matching rows so you can spot cheap crates or rarities instantly
- **1-Click Discogs Sign-In (OAuth 1.0a)** & **Auto-Update Checks**: No developer portal or token copy-pasting required. Chrome Web Store builds auto-update silently; GitHub unpacked installs check for new releases automatically via `chrome.alarms` and show a `NEW` badge + download link in the popup.

---

## Install in 30 Seconds

### Option A: Download the Release ZIP (Recommended)
1. Download `vinyl-value-check-extension-v2.3.1.zip` from the **[Latest Release](https://github.com/jschof1/VinylValueCheck/releases/latest)** and unzip it.
2. Open `chrome://extensions` in Chrome (or Brave / Edge / Arc / Vivaldi).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder.
5. Click the **Vinyl Value Check** icon in your toolbar → click **Connect Discogs** → click **Authorize**.
6. Open YouTube and start digging.

### Option B: Load Directly from Source
```sh
git clone https://github.com/jschof1/VinylValueCheck.git
```
Then load `VinylValueCheck/extension` via `chrome://extensions` → **Developer mode** → **Load unpacked** (no build step or `npm install` needed).

---

## How Rate Limiting & Giant Playlists Work

Discogs enforces a strict **60 requests/minute** limit per authenticated user. Vinyl Value Check is engineered from the ground up so large playlists and heavy digging sessions stay smooth:

1. **Per-User Independent Quota via Edge-Signed OAuth**:
   - Our lightweight Cloudflare Worker signs OAuth 1.0a headers using our app secret in ~1ms and never calls Discogs on your behalf.
   - Your browser calls `api.discogs.com` directly from your own IP using your own OAuth token — avoiding shared-server `429` blocks and scaling cleanly across thousands of users.
2. **Permanent Caching — Never Refetched (Local + Shared Edge KV)**:
   - Once a track is matched and priced, it is saved **permanently** in your local `chrome.storage.local` (up to 15,000 tracks) AND contributed to the shared Cloudflare KV cache (personal fields like `inWantlist` stripped).
   - Revisiting a giant playlist — or opening a playlist another digger already priced — hydrates all tracks in ~30ms with **0 Discogs API calls**. Want a fresh live check on a specific record? Click **↻ Refresh price** inside its popover anytime.
3. **Two-Gear Adaptive Pacing**:
   - **Browse Burst (`300ms`)** when scrolling Home or Search so visible tracks pop in immediately.
   - **Playlist Cruise Control (`1,180ms` ≈ 50 req/min)** automatically engages on large playlist scans so tracks stream in continuously without hitting 60-second rate-limit walls. If a `429` cooldown ever triggers, the dock displays a calm countdown and resumes automatically.
4. **Smart Music Filtering**:
   - Uses `IntersectionObserver` to prioritize tracks on screen and automatically skips podcasts, reviews, and hour-long DJ sets (leaving a subtle click-to-check vinyl dot if you ever want to look one up manually).

---

## Architecture

```text
VinylValueCheck/
├── extension/                  # Zero-build Chrome MV3 extension (Load unpacked directly)
│   ├── manifest.json           # MV3 manifest (ES module service worker + Shadow DOM content script)
│   ├── src/
│   │   ├── background.js       # Priority queue, OAuth flow, batch cache, Wantlist actions
│   │   ├── content.js          # YouTube SPA observer, circular badges, popover & Playlist dock
│   │   ├── content-helpers.js  # Isolated content-script formatting & music heuristics
│   │   └── lib/
│   │       ├── parser.js       # YouTube title cleaner, catalog code & Discogs link extractor
│   │       ├── matcher.js      # Release ranking, tracklist, duration & exact videoId verifier
│   │       ├── discogs.js      # Edge-signed OAuth / PAT client & cruise-control rate limiter
│   │       ├── lookup.js       # End-to-end track lookup & pressing enrichment pipeline
│   │       ├── pricing.js      # Multi-currency formatting, tiers & VG+ condition parsing
│   │       └── cache.js        # chrome.storage.local TTL/LRU cache & settings
│   └── popup/                  # Toolbar popup UI (Connect Discogs, currency, mode, quota)
├── worker/                     # Zero-dependency Cloudflare Worker (OAuth edge signing + KV cache)
│   ├── wrangler.jsonc
│   └── src/
│       ├── worker.mjs          # Edge-signing endpoints & sanitized shared batch cache
│       ├── oauth.mjs           # Pure Web Crypto RFC 5849 HMAC-SHA1 signer
│       ├── crypto.mjs          # AES-256-GCM stateless session token sealing
│       └── dev-server.mjs      # Local Node 22 dev server
├── scripts/
│   ├── pack-extension.mjs      # Builds clean Chrome Web Store ZIP in dist/
│   ├── price-playlist.mjs      # CLI: price a YouTube playlist to TSV via yt-dlp + Discogs
│   └── liked-youtube-to-discogs-wantlist.mjs  # CLI: match YouTube Liked Videos to Discogs Wantlist
└── tests/                      # 32 zero-dependency Node unit tests (node --test)
```

---

## Development & Self-Hosting

Requires **Node.js 22+**. No `npm install` is needed to run the extension, Worker, or test suite.

```sh
# Run all unit tests (parser, matcher, pricing, rate limiter, OAuth Worker & cache)
npm test

# Package a clean Chrome Web Store / release ZIP into dist/
npm run extension:pack

# Run the OAuth & shared-cache Worker locally on http://127.0.0.1:8787
node worker/src/dev-server.mjs
```

To self-host your own Cloudflare Worker instance (free tier), see **[worker/README.md](worker/README.md)**.

### Optional CLI Tools
The repo also includes two Node CLI scripts for batch workflows:
- **Price a YouTube playlist to TSV:** `node scripts/price-playlist.mjs "<playlist-url>" playlist-prices.tsv`
- **Preview YouTube Liked Videos → Discogs Wantlist:** `npm run wantlist:liked` (and `npm run wantlist:liked:apply` to add confident matches)

---

## Privacy & Attribution

- See **[PRIVACY.md](PRIVACY.md)** for full details on local storage, OAuth edge signing, and permissions.
- This application uses Discogs' API but is not affiliated with, sponsored, or endorsed by Discogs. Discogs is a trademark of Zink Media, LLC.
- Licensed under the **[MIT License](LICENSE)** — built by [Jack Schofield](https://github.com/jschof1).
