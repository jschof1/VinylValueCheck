// Persistent chrome.storage.local cache + settings management with TTL, batch lookup,
// secondary artist+track deduplication, and LRU pruning.

export const DEFAULT_WORKER_URL = 'https://vinyl-value-check-api.jackschofield1.workers.dev';

export const DEFAULT_SETTINGS = {
  enabled: true,
  workerUrl: DEFAULT_WORKER_URL, // Deployed Cloudflare Worker for 1-click OAuth & shared KV cache
  oauthSession: '',      // Sealed AES-GCM OAuth session token returned by the Worker
  oauthUsername: '',     // Discogs username from OAuth sign-in
  token: '',             // Optional BYO Personal Access Token (local/power-user fallback)
  key: '',               // Optional Consumer Key fallback
  secret: '',            // Optional Consumer Secret fallback
  username: '',
  currency: 'GBP',
  priceMode: 'lowest',   // 'lowest' | 'vgplus'
  scanMode: 'smart',     // 'smart' | 'all' | 'manual'
  showNonMusicDot: true,
};

const SETTINGS_KEY = 'vvc_settings_v2';
const CACHE_PREFIX = 'vvc_cache_v2:';
const CACHE_INDEX_KEY = 'vvc_cache_index_v2';

const MAX_CACHE_ENTRIES = 15000;
const TTL_UNMATCHED_MS = 7 * 24 * 60 * 60 * 1000; // Retry unmatched after 7 days; matched prices persist until refreshed!

function storageGet(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (res) => resolve(res || {}));
  });
}

function storageSet(items) {
  return new Promise((resolve) => {
    chrome.storage.local.set(items, () => resolve());
  });
}

function storageRemove(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.remove(keys, () => resolve());
  });
}

/**
 * Load optional gitignored local-config.json (if present in the unpacked extension directory)
 * to bootstrap credentials or local Worker URL on first install without committing secrets.
 */
async function loadLocalBootstrapConfig() {
  try {
    const url = chrome.runtime.getURL('local-config.json');
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export async function loadSettings() {
  const stored = await storageGet(SETTINGS_KEY);
  const current = { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };

  const hasAnyAuth = Boolean(current.oauthSession || current.token || (current.key && current.secret));
  if (!hasAnyAuth || !current.workerUrl) {
    const bootstrap = await loadLocalBootstrapConfig();
    if (bootstrap) {
      let changed = false;
      if (!hasAnyAuth) {
        if (bootstrap.token) {
          current.token = String(bootstrap.token).trim();
          changed = true;
        }
        if (bootstrap.key && bootstrap.secret) {
          current.key = String(bootstrap.key).trim();
          current.secret = String(bootstrap.secret).trim();
          changed = true;
        }
        if (bootstrap.username && !current.username) {
          current.username = String(bootstrap.username).trim();
          changed = true;
        }
        if (bootstrap.currency && !stored[SETTINGS_KEY]?.currency) {
          current.currency = String(bootstrap.currency).toUpperCase();
          changed = true;
        }
      }
      if (bootstrap.workerUrl && !current.workerUrl) {
        current.workerUrl = String(bootstrap.workerUrl).trim();
        changed = true;
      }
      if (changed) {
        await storageSet({ [SETTINGS_KEY]: current });
      }
    }
  }

  return current;
}

export async function saveSettings(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch };
  await storageSet({ [SETTINGS_KEY]: next });
  return next;
}

export function makeCacheKey({ videoId, title, currency }) {
  const curr = String(currency || 'GBP').toUpperCase();
  if (videoId) return `${CACHE_PREFIX}vid:${videoId}:${curr}`;
  const norm = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 120);
  return `${CACHE_PREFIX}ttl:${norm}:${curr}`;
}

export function makeQueryCacheKey({ artist, track, currency }) {
  const curr = String(currency || 'GBP').toUpperCase();
  const a = String(artist || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const t = String(track || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!a || !t || t.length < 3) return null;
  return `${CACHE_PREFIX}at:${a}|${t}:${curr}`.slice(0, 160);
}

function isFreshEntry(entry) {
  if (!entry || !entry.checkedAt) return false;
  // Matched releases persist permanently so playlists are never refetched unless the user clicks Refresh.
  if (entry.status === 'priced' || entry.status === 'no_price') {
    return true;
  }
  const age = Date.now() - entry.checkedAt;
  return age >= 0 && age <= TTL_UNMATCHED_MS;
}

export async function getCachedLookup(cacheKey) {
  if (!cacheKey) return null;
  const data = await storageGet(cacheKey);
  const entry = data[cacheKey];
  return isFreshEntry(entry) ? entry : null;
}

/**
 * Batch-read local cached entries for many videoIds at once (instant giant playlist hydration!).
 */
export async function getBatchCachedLookups(videoIds = [], currency = 'GBP') {
  const unique = [...new Set(videoIds.filter(Boolean))];
  if (!unique.length) return {};
  const keyToId = new Map();
  const keys = [];
  for (const vid of unique) {
    const k = makeCacheKey({ videoId: vid, currency });
    keyToId.set(k, vid);
    keys.push(k);
  }
  const raw = await storageGet(keys);
  const hits = {};
  for (const [k, vid] of keyToId.entries()) {
    if (isFreshEntry(raw[k])) {
      hits[vid] = raw[k];
    }
  }
  return hits;
}

export async function setCachedLookup(cacheKey, record, extraKeys = []) {
  const payload = { ...record, checkedAt: record.checkedAt || Date.now() };
  const idxWrap = await storageGet(CACHE_INDEX_KEY);
  const index =
    idxWrap[CACHE_INDEX_KEY] && typeof idxWrap[CACHE_INDEX_KEY] === 'object'
      ? idxWrap[CACHE_INDEX_KEY]
      : {};

  const toWrite = { [cacheKey]: payload };
  index[cacheKey] = payload.checkedAt;

  for (const extra of extraKeys) {
    if (extra && extra !== cacheKey) {
      toWrite[extra] = payload;
      index[extra] = payload.checkedAt;
    }
  }

  const keys = Object.keys(index);
  const toRemove = [];
  if (keys.length > MAX_CACHE_ENTRIES) {
    keys.sort((a, b) => (index[a] || 0) - (index[b] || 0));
    const excess = keys.length - MAX_CACHE_ENTRIES;
    for (let i = 0; i < excess; i += 1) {
      toRemove.push(keys[i]);
      delete index[keys[i]];
    }
  }

  toWrite[CACHE_INDEX_KEY] = index;
  await storageSet(toWrite);
  if (toRemove.length) {
    await storageRemove(toRemove);
  }
}

export async function getCacheStats() {
  const idxWrap = await storageGet(CACHE_INDEX_KEY);
  const index =
    idxWrap[CACHE_INDEX_KEY] && typeof idxWrap[CACHE_INDEX_KEY] === 'object'
      ? idxWrap[CACHE_INDEX_KEY]
      : {};
  return { count: Object.keys(index).length };
}

export async function clearLookupCache() {
  const idxWrap = await storageGet(CACHE_INDEX_KEY);
  const index =
    idxWrap[CACHE_INDEX_KEY] && typeof idxWrap[CACHE_INDEX_KEY] === 'object'
      ? idxWrap[CACHE_INDEX_KEY]
      : {};
  const keys = Object.keys(index);
  if (keys.length) {
    await storageRemove([...keys, CACHE_INDEX_KEY]);
  } else {
    await storageRemove(CACHE_INDEX_KEY);
  }
  return { cleared: keys.length };
}
