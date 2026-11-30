# Vinyl Value Check — OAuth & Shared Cache Worker

Zero-dependency Cloudflare Worker that powers:
1. **One-click "Connect Discogs" (OAuth 1.0a)** — users authorize their own free Discogs account in 5 seconds so every user gets their own **60 req/min** Discogs rate-limit bucket, VG+ price guides, and 1-click Wantlist. Your Discogs Consumer Secret never leaves this Worker.
2. **Shared Edge Batch Cache (`/api/cache/batch` + `/api/cache/put`)** — previously checked YouTube videos hydrate giant playlists in ~30ms with **0 Discogs API calls** (personal fields like `inWantlist` are stripped before caching).

## Local Development (Node 22+, zero npm installs)

```sh
node worker/src/dev-server.mjs
```

It reads `DISCOGS_CONSUMER_KEY` / `DISCOGS_CONSUMER_SECRET` (or `VITE_KEY` / `VITE_SECRET` from `.env`) and serves `http://127.0.0.1:8787`.

## Deploy to Cloudflare Workers

1. Create a Discogs OAuth application at `https://www.discogs.com/settings/developers` and note its Consumer Key & Secret.
2. Set the Worker secrets:
   ```sh
   cd worker
   wrangler secret put DISCOGS_CONSUMER_KEY
   wrangler secret put DISCOGS_CONSUMER_SECRET
   wrangler secret put SESSION_SECRET
   ```
   (Generate `SESSION_SECRET` with `openssl rand -hex 32`.)
3. Optional: create a KV namespace (`wrangler kv namespace create PRICE_CACHE`) and add its binding to `wrangler.jsonc` for globally persistent shared caching (otherwise the Worker falls back automatically to Cloudflare's built-in Cache API).
4. Deploy:
   ```sh
   wrangler deploy
   ```
5. Paste the deployed `https://vinyl-value-check-api.<your-subdomain>.workers.dev` URL into the extension popup (**Advanced → OAuth & Shared Cache Worker URL**), or set it as the default `workerUrl` in `extension/src/lib/cache.js` before publishing to the Chrome Web Store.
