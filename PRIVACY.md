# Privacy Policy — Vinyl Value Check

**Last updated:** November 2026

Vinyl Value Check is a Chrome extension that displays Discogs vinyl market prices on YouTube pages. We collect the minimum data required for the extension to function and never sell, rent, or monetize user data.

## Data Stored Locally in Your Browser
- **Settings & Preferences:** Currency, display mode (Lowest for sale vs VG+ suggested), auto-scan preference, and paused state are stored locally in `chrome.storage.local`.
- **Discogs Authentication:** If you sign in with Discogs OAuth, your browser stores an encrypted session token and your Discogs username in `chrome.storage.local`. If you enter a manual Discogs Personal Access Token, it stays exclusively in your local browser storage and is never transmitted to our Worker.
- **Local Price Cache:** Looked-up YouTube video IDs and their matched Discogs release metadata/prices are saved persistently in `chrome.storage.local` so playlists never need to be refetched. You can refresh any individual track or clear the entire cache at any time from the extension popup.

## Data Sent to Our Cloudflare Worker
- **OAuth Signing:** When you use 1-click Discogs OAuth, our Worker (`vinyl-value-check-api.jackschofield1.workers.dev`) computes single-use OAuth 1.0a request signatures using our application's Consumer Secret. We do **not** log your Discogs credentials or browsing history; OAuth sessions are statelessly AES-256-GCM encrypted and kept only on your device.
- **Shared Price Cache:** To make playlists load instantaneously and avoid refetching Discogs, matched YouTube video IDs and public Discogs release/price metadata (release ID, title, lowest price, currency, condition guide) are persisted in Cloudflare KV until manually refreshed. **Personal fields (`inWantlist`, `inCollection`, username, and user tokens) are always stripped before caching.**

## Data Sent Directly to Discogs
- All Discogs search, release, marketplace price, and Wantlist API calls are sent directly from your browser to `https://api.discogs.com` subject to [Discogs' Privacy Policy](https://support.discogs.com/hc/en-us/articles/360009334593-Privacy-Policy).

## Permissions Used
- `storage` & `unlimitedStorage` — Saves your settings and persistent local price cache so playlists do not need to be refetched.
- `identity` — Runs Chrome's `launchWebAuthFlow` for 1-click Discogs OAuth sign-in.
- Host access to `*.youtube.com` — Reads visible video titles, durations, and descriptions on YouTube pages to overlay Discogs price badges.
- Host access to `api.discogs.com` — Fetches Discogs vinyl release matches, prices, and optional Wantlist updates.
- Host access to `vinyl-value-check-api.jackschofield1.workers.dev` — Signs OAuth 1.0a requests and serves the shared price cache.

## Contact
Questions or privacy requests can be opened as an issue at [github.com/jschof1/VinylValueCheck/issues](https://github.com/jschof1/VinylValueCheck/issues).
