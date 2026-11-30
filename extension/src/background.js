// Vinyl Value Check — Chrome MV3 Service Worker
// Coordinates 1-click Discogs OAuth, shared batch cache, cruise-control giant playlist queue,
// priority lookups, wantlist actions, and live status broadcasts.

import { DiscogsClient, buildAuthHeader, hasUserAuth, normalizeWorkerUrl } from './lib/discogs.js';
import { lookupTrack, enrichReleaseRecord } from './lib/lookup.js';
import { parseYouTubeTrack } from './lib/parser.js';
import { selectPrimaryPrice } from './lib/pricing.js';
import { fetchLatestRelease } from './lib/updates.js';
import {
  clearLookupCache,
  getBatchCachedLookups,
  getCacheStats,
  getCachedLookup,
  loadSettings,
  makeCacheKey,
  makeQueryCacheKey,
  saveSettings,
  setCachedLookup,
} from './lib/cache.js';

let cachedSettings = null;
let lastBroadcastAt = 0;

async function getSettings() {
  if (!cachedSettings) {
    cachedSettings = await loadSettings();
  }
  return cachedSettings;
}

function buildPublicSettings(s) {
  const auth = buildAuthHeader(s);
  return {
    enabled: s.enabled,
    workerUrl: normalizeWorkerUrl(s.workerUrl),
    currency: s.currency || 'GBP',
    priceMode: s.priceMode || 'lowest',
    scanMode: s.scanMode || 'smart',
    showNonMusicDot: s.showNonMusicDot !== false,
    username: s.oauthUsername || s.username || '',
    hasToken: hasUserAuth(auth.mode),
    hasOAuth: auth.mode === 'oauth',
    hasPat: Boolean(s.token),
    hasKeySecret: Boolean(s.key && s.secret),
    authMode: auth.mode,
  };
}

// ---------------------------------------------------------------------------
// Giant-Playlist-Safe Priority Queue
// ---------------------------------------------------------------------------

const queue = [];
const pendingByKey = new Map();
let workerRunning = false;
let queuePaused = false;
let pauseResumeWaiters = [];

function getPlaylistQueueCount() {
  let count = 0;
  for (const item of queue) {
    if (item.queueType === 'playlist') count += 1;
  }
  return count;
}

const client = new DiscogsClient({
  getCredentials: async () => {
    const s = await getSettings();
    return {
      oauthSession: s.oauthSession,
      workerUrl: s.workerUrl,
      token: s.token,
      key: s.key,
      secret: s.secret,
    };
  },
  getQueueDepth: () => queue.length + (wantlistBatch.running ? Math.max(15, wantlistBatch.total - wantlistBatch.done) : 0),
  onRateUpdate: (rateState) => {
    const now = Date.now();
    if (now - lastBroadcastAt < 550 && rateState.pausedMs === 0) return;
    lastBroadcastAt = now;
    broadcastQueueStatus(rateState);
  },
});

function broadcastToYouTubeTabs(message) {
  chrome.tabs.query({ url: ['https://*.youtube.com/*'] }, (tabs) => {
    if (chrome.runtime.lastError || !tabs) return;
    for (const tab of tabs) {
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, message).catch(() => {});
      }
    }
  });
}

function broadcastQueueStatus(rateState = client.getRateLimitState()) {
  broadcastToYouTubeTabs({
    type: 'VVC_QUEUE_STATUS',
    rateLimit: rateState,
    queueLength: queue.length,
    playlistQueueLength: getPlaylistQueueCount(),
    queuePaused,
  });
}

function waitWhilePaused() {
  if (!queuePaused) return Promise.resolve();
  return new Promise((resolve) => {
    pauseResumeWaiters.push(resolve);
  });
}

function setQueuePaused(paused) {
  queuePaused = Boolean(paused);
  if (!queuePaused) {
    const waiters = pauseResumeWaiters;
    pauseResumeWaiters = [];
    for (const fn of waiters) fn();
    drainQueue();
  }
  broadcastQueueStatus();
}

function cancelPlaylistJobs() {
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    if (queue[i].queueType === 'playlist') {
      const [removed] = queue.splice(i, 1);
      pendingByKey.delete(removed.jobKey);
      removed.resolve({ status: 'cancelled' });
    }
  }
  broadcastQueueStatus();
}

function enqueueLookup(jobKey, priority, taskFn, { queueType = 'feed' } = {}) {
  if (pendingByKey.has(jobKey)) {
    const existing = pendingByKey.get(jobKey);
    if (priority < existing.priority) {
      existing.priority = priority;
      queue.sort((a, b) => a.priority - b.priority || a.enqueuedAt - b.enqueuedAt);
    }
    if (queueType === 'playlist' && existing.queueType === 'feed') {
      existing.queueType = 'playlist';
    }
    return existing.promise;
  }

  let resolveFn;
  let rejectFn;
  const promise = new Promise((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });

  const item = {
    jobKey,
    priority,
    queueType,
    enqueuedAt: Date.now(),
    taskFn,
    resolve: resolveFn,
    reject: rejectFn,
    promise,
  };

  pendingByKey.set(jobKey, item);
  queue.push(item);
  queue.sort((a, b) => a.priority - b.priority || a.enqueuedAt - b.enqueuedAt);

  // Only trim overflow from ephemeral feed scrolling — NEVER drop explicit playlist scan jobs!
  let feedCount = 0;
  for (const qItem of queue) {
    if (qItem.queueType === 'feed') feedCount += 1;
  }
  if (feedCount > 48) {
    for (let i = queue.length - 1; i >= 0 && feedCount > 48; i -= 1) {
      if (queue[i].queueType === 'feed' && queue[i] !== item) {
        const [dropped] = queue.splice(i, 1);
        pendingByKey.delete(dropped.jobKey);
        dropped.resolve({ status: 'cancelled' });
        feedCount -= 1;
      }
    }
  }

  broadcastQueueStatus();
  drainQueue();
  return promise;
}

async function drainQueue() {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (queue.length > 0) {
      // Allow urgent user clicks (priority 0) even while a playlist scan is paused
      if (queuePaused && queue[0].priority > 0) {
        await waitWhilePaused();
        continue;
      }
      const item = queue.shift();
      if (!item) continue;
      try {
        const result = await item.taskFn();
        item.resolve(result);
      } catch (err) {
        item.reject(err);
      } finally {
        pendingByKey.delete(item.jobKey);
        broadcastQueueStatus();
      }
    }
  } finally {
    workerRunning = false;
    broadcastQueueStatus();
  }
}

// ---------------------------------------------------------------------------
// Shared Worker Edge Cache Helpers
// ---------------------------------------------------------------------------

async function fetchSharedBatchCache(videoIds, currency, workerUrl) {
  if (!workerUrl || !videoIds.length) return {};
  const unique = [...new Set(videoIds.filter(Boolean))];
  const allHits = {};
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    try {
      const res = await fetch(`${workerUrl}/api/cache/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currency, videoIds: chunk }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (data?.hits && typeof data.hits === 'object') {
        Object.assign(allHits, data.hits);
      }
    } catch {
      // Keep any hits collected from other chunks
    }
  }
  return allHits;
}

function contributeSharedCache(videoId, currency, record, settings) {
  const workerUrl = normalizeWorkerUrl(settings.workerUrl);
  if (!workerUrl || !settings.oauthSession || !videoId || !record) return;
  if (!['priced', 'no_price', 'unmatched'].includes(record.status)) return;
  fetch(`${workerUrl}/api/cache/put`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-VVC-Session': settings.oauthSession,
    },
    body: JSON.stringify({ videoId, currency, record }),
  }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Lookup & Enrichment Handlers
// ---------------------------------------------------------------------------

function applyPriceMode(record, priceMode) {
  if (!record) return null;
  if (record.status === 'unmatched') return record;
  const primary = selectPrimaryPrice(record, priceMode);
  return {
    ...record,
    primaryPrice: primary,
    status: primary ? 'priced' : 'no_price',
  };
}

async function handleBatchCacheCheck(req) {
  const settings = await getSettings();
  const currency = settings.currency || 'GBP';
  const priceMode = settings.priceMode || 'lowest';
  const videoIds = Array.isArray(req.videoIds) ? req.videoIds.filter(Boolean) : [];
  if (!videoIds.length) return { hits: {} };

  // 1. Instant local chrome.storage.local batch lookup
  const localHits = await getBatchCachedLookups(videoIds, currency);
  const hits = {};
  const missing = [];

  for (const vid of videoIds) {
    if (localHits[vid]) {
      hits[vid] = { ...applyPriceMode(localHits[vid], priceMode), fromCache: true };
    } else {
      missing.push(vid);
    }
  }

  // 2. Shared Worker edge cache for any local misses (instant hydration across users!)
  const workerUrl = normalizeWorkerUrl(settings.workerUrl);
  if (workerUrl && missing.length > 0) {
    const sharedHits = await fetchSharedBatchCache(missing, currency, workerUrl);
    for (const [vid, rec] of Object.entries(sharedHits)) {
      const normalized = applyPriceMode(rec, priceMode);
      hits[vid] = { ...normalized, fromCache: true, sharedCache: true };
      const cacheKey = makeCacheKey({ videoId: vid, currency });
      setCachedLookup(cacheKey, normalized).catch(() => {});
    }
  }

  return { hits };
}

async function handleLookupRequest(req) {
  const settings = await getSettings();
  if (!settings.enabled && !req.force) {
    return { status: 'paused' };
  }

  const auth = buildAuthHeader(settings);
  const currency = settings.currency || 'GBP';
  const priceMode = settings.priceMode || 'lowest';
  const userAuthed = hasUserAuth(auth.mode);
  const cacheKey = makeCacheKey({ videoId: req.videoId, title: req.title, currency });

  const parsed = !req.customQuery && req.title ? parseYouTubeTrack(req.title, req.channel) : null;
  const queryKey = parsed ? makeQueryCacheKey({ artist: parsed.artist, track: parsed.track, currency }) : null;

  // 1. Check local videoId cache AND secondary artist+track cache (deduplicates re-uploads in giant playlists!)
  if (!req.force && !req.customQuery) {
    let hit = await getCachedLookup(cacheKey);
    if (!hit && queryKey) {
      hit = await getCachedLookup(queryKey);
    }
    if (hit) {
      const needsVgFetch =
        priceMode === 'vgplus' &&
        userAuthed &&
        !hit.enriched &&
        (!hit.suggestions || hit.suggestions.length === 0) &&
        hit.releaseId;
      if (!needsVgFetch) {
        return { ...applyPriceMode(hit, priceMode), fromCache: true };
      }
    }
  }

  // 2. Check shared Worker cache before requiring auth or burning Discogs quota!
  const workerUrl = normalizeWorkerUrl(settings.workerUrl);
  if (!req.force && !req.customQuery && workerUrl && req.videoId) {
    const shared = await fetchSharedBatchCache([req.videoId], currency, workerUrl);
    if (shared[req.videoId]) {
      const normalized = applyPriceMode(shared[req.videoId], priceMode);
      await setCachedLookup(cacheKey, normalized, queryKey ? [queryKey] : []);
      return { ...normalized, fromCache: true, sharedCache: true };
    }
  }

  if (auth.mode === 'none') {
    return {
      status: 'needs_auth',
      message: 'Connect your Discogs account in the Vinyl Value Check popup.',
    };
  }

  const priority = Number.isFinite(req.priority) ? req.priority : 2;
  const queueType = req.queueType || (priority === 0 ? 'urgent' : 'feed');
  const jobKey = req.customQuery ? `custom:${cacheKey}:${req.customQuery}` : cacheKey;

  return enqueueLookup(
    jobKey,
    priority,
    async () => {
      try {
        const result = await lookupTrack(
          {
            videoId: req.videoId,
            title: req.title,
            channel: req.channel,
            durationSeconds: req.durationSeconds,
            descriptionReleaseIds: req.descriptionReleaseIds,
            descriptionMasterIds: req.descriptionMasterIds,
            customQuery: req.customQuery,
            detailed: Boolean(req.detailed),
          },
          { client, currency, priceMode, hasToken: userAuthed },
        );

        if (result.status !== 'cancelled') {
          const extraKeys =
            result.status !== 'unmatched' && queryKey && !req.customQuery ? [queryKey] : [];
          await setCachedLookup(cacheKey, result, extraKeys);
          if (!req.customQuery && req.videoId) {
            contributeSharedCache(req.videoId, currency, result, settings);
          }
        }
        return result;
      } catch (err) {
        return {
          status: 'error',
          code: err?.code || 'ERROR',
          retryAfter: err?.retryAfter || null,
          message: err?.message || 'Discogs lookup failed',
        };
      }
    },
    { queueType },
  );
}

async function handleEnrichRequest(req) {
  const settings = await getSettings();
  const auth = buildAuthHeader(settings);
  if (auth.mode === 'none') {
    return { status: 'needs_auth', message: 'Connect Discogs in the popup to inspect full details.' };
  }

  const currency = settings.currency || 'GBP';
  const priceMode = settings.priceMode || 'lowest';
  const userAuthed = hasUserAuth(auth.mode);
  const cacheKey = makeCacheKey({ videoId: req.videoId, title: req.title, currency });
  const existing = await getCachedLookup(cacheKey);

  if (
    !req.force &&
    existing &&
    existing.enriched &&
    String(existing.releaseId) === String(req.releaseId)
  ) {
    return { ...applyPriceMode(existing, priceMode), fromCache: true };
  }

  return enqueueLookup(
    `enrich:${req.releaseId}:${currency}`,
    0,
    async () => {
      try {
        const enriched = await enrichReleaseRecord(req.releaseId, {
          existingRecord: existing,
          client,
          currency,
          priceMode,
          hasToken: userAuthed,
        });
        await setCachedLookup(cacheKey, enriched);
        if (req.videoId) {
          contributeSharedCache(req.videoId, currency, enriched, settings);
        }
        return enriched;
      } catch (err) {
        return {
          status: 'error',
          code: err?.code || 'ERROR',
          message: err?.message || 'Could not load full Discogs details.',
        };
      }
    },
    { queueType: 'urgent' },
  );
}

async function handleWantlistToggle(req) {
  const settings = await getSettings();
  const auth = buildAuthHeader(settings);
  if (!hasUserAuth(auth.mode)) {
    return { ok: false, error: 'Connect your Discogs account in the popup to use Wantlist.' };
  }

  let username = settings.oauthUsername || settings.username;
  if (!username) {
    try {
      const identity = await client.getIdentity();
      username = identity?.username || '';
      if (username) {
        cachedSettings = await saveSettings(
          auth.mode === 'oauth' ? { oauthUsername: username } : { username },
        );
      }
    } catch (err) {
      return { ok: false, error: err?.message || 'Could not verify Discogs username.' };
    }
  }
  if (!username) {
    return { ok: false, error: 'Could not determine your Discogs username.' };
  }

  try {
    if (req.add) {
      await client.addToWantlist(username, req.releaseId, req.notes || 'Added from YouTube via Vinyl Value Check');
    } else {
      await client.removeFromWantlist(username, req.releaseId);
    }

    const cacheKey = makeCacheKey({ videoId: req.videoId, title: req.title, currency: settings.currency || 'GBP' });
    const existing = await getCachedLookup(cacheKey);
    if (existing && String(existing.releaseId) === String(req.releaseId)) {
      await setCachedLookup(cacheKey, { ...existing, inWantlist: Boolean(req.add) });
    }

    return { ok: true, inWantlist: Boolean(req.add), username };
  } catch (err) {
    return { ok: false, error: err?.message || 'Wantlist update failed.' };
  }
}

// ---------------------------------------------------------------------------
// 1-Click Discogs OAuth via chrome.identity.launchWebAuthFlow
// ---------------------------------------------------------------------------

async function handleStartOAuth(req) {
  const settings = await getSettings();
  const workerUrl = normalizeWorkerUrl(req.workerUrl || settings.workerUrl);
  if (!workerUrl) {
    return { ok: false, error: 'Enter your Cloudflare Worker URL first.' };
  }

  if (!chrome.identity?.launchWebAuthFlow) {
    return { ok: false, error: 'Chrome Identity API is unavailable in this browser.' };
  }

  if (workerUrl !== settings.workerUrl) {
    cachedSettings = await saveSettings({ workerUrl });
  }

  const redirectUri = chrome.identity.getRedirectURL('discogs-callback');
  const ua = 'VinylValueCheckExtension/2.1 (+https://github.com/jschof1/VinylValueCheck)';

  try {
    // 1. Ask Cloudflare Worker to HMAC-sign /oauth/request_token (Consumer Secret stays on Worker)
    const signReqRes = await fetch(`${workerUrl}/api/oauth/sign-request-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callbackUrl: redirectUri }),
    });
    const signReqData = await signReqRes.json().catch(() => ({}));
    if (!signReqRes.ok || !signReqData.authorization) {
      return { ok: false, error: signReqData.error || `Could not sign OAuth start (${signReqRes.status}).` };
    }

    // 2. User's browser fetches Discogs /oauth/request_token from their OWN IP (zero shared-IP 429!)
    const reqTokRes = await fetch(signReqData.url, {
      method: 'GET',
      headers: { Authorization: signReqData.authorization, 'User-Agent': ua },
    });
    const reqTokText = await reqTokRes.text();
    if (!reqTokRes.ok) {
      return { ok: false, error: `Discogs request_token failed (${reqTokRes.status}). Try again shortly.` };
    }
    const reqParams = new URLSearchParams(reqTokText);
    const requestToken = reqParams.get('oauth_token');
    const requestTokenSecret = reqParams.get('oauth_token_secret');
    if (!requestToken || !requestTokenSecret) {
      return { ok: false, error: 'Discogs did not return an OAuth request token.' };
    }

    // 3. Open official Discogs Authorize popup window
    const authorizeUrl = `https://www.discogs.com/oauth/authorize?oauth_token=${encodeURIComponent(requestToken)}`;
    const callbackUrl = await new Promise((resolve, reject) => {
      chrome.identity.launchWebAuthFlow({ url: authorizeUrl, interactive: true }, (responseUrl) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else if (!responseUrl) {
          reject(new Error('Authorization window closed before completing sign-in.'));
        } else {
          resolve(responseUrl);
        }
      });
    });

    const parsedCb = new URL(callbackUrl);
    const returnedToken = parsedCb.searchParams.get('oauth_token') || '';
    const verifier = parsedCb.searchParams.get('oauth_verifier') || '';
    if (!verifier || returnedToken !== requestToken) {
      return { ok: false, error: 'Discogs authorization was cancelled or declined.' };
    }

    // 4. Ask Cloudflare Worker to sign /oauth/access_token exchange
    const signAccRes = await fetch(`${workerUrl}/api/oauth/sign-access-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        oauthToken: requestToken,
        oauthTokenSecret: requestTokenSecret,
        verifier,
      }),
    });
    const signAccData = await signAccRes.json().catch(() => ({}));
    if (!signAccRes.ok || !signAccData.authorization) {
      return { ok: false, error: signAccData.error || 'Could not sign Discogs access token exchange.' };
    }

    // 5. Browser exchanges verifier directly with Discogs from the user's own IP
    const accRes = await fetch(signAccData.url, {
      method: 'POST',
      headers: { Authorization: signAccData.authorization, 'User-Agent': ua },
    });
    const accText = await accRes.text();
    if (!accRes.ok) {
      return { ok: false, error: `Discogs access_token exchange failed (${accRes.status}).` };
    }
    const accParams = new URLSearchParams(accText);
    const userToken = accParams.get('oauth_token');
    const userSecret = accParams.get('oauth_token_secret');
    if (!userToken || !userSecret) {
      return { ok: false, error: 'Discogs returned an incomplete OAuth access token.' };
    }

    // 6. Seal into encrypted session token on Worker (temporary seal before fetching username, then re-seal with username)
    const seal1 = await fetch(`${workerUrl}/api/oauth/seal-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oauthToken: userToken, oauthTokenSecret: userSecret, username: '' }),
    }).then((r) => r.json());
    if (!seal1?.session) {
      return { ok: false, error: seal1?.error || 'Could not seal Discogs session.' };
    }

    // 7. Fetch Discogs username using the newly signed OAuth session
    let oauthUsername = '';
    try {
      const tempClient = new DiscogsClient({
        getCredentials: async () => ({ oauthSession: seal1.session, workerUrl }),
      });
      const identity = await tempClient.getIdentity();
      oauthUsername = identity?.username || '';
    } catch {
      // Non-fatal
    }

    let finalSession = seal1.session;
    if (oauthUsername) {
      const seal2 = await fetch(`${workerUrl}/api/oauth/seal-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oauthToken: userToken, oauthTokenSecret: userSecret, username: oauthUsername }),
      }).then((r) => r.json()).catch(() => null);
      if (seal2?.session) finalSession = seal2.session;
    }

    cachedSettings = await saveSettings({ workerUrl, oauthSession: finalSession, oauthUsername });
    const publicSettings = buildPublicSettings(cachedSettings);
    broadcastToYouTubeTabs({
      type: 'VVC_SETTINGS_UPDATED',
      settings: publicSettings,
      needsRescan: true,
    });

    return {
      ok: true,
      username: oauthUsername,
      message: `Signed in as @${oauthUsername || 'Discogs user'} (your own 60 req/min quota + VG+ prices + Wantlist)`,
      settings: publicSettings,
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Discogs sign-in was cancelled.' };
  }
}

async function handleDisconnectOAuth() {
  cachedSettings = await saveSettings({ oauthSession: '', oauthUsername: '' });
  const publicSettings = buildPublicSettings(cachedSettings);
  broadcastToYouTubeTabs({
    type: 'VVC_SETTINGS_UPDATED',
    settings: publicSettings,
    needsRescan: true,
  });
  return { ok: true, settings: publicSettings };
}

async function handleTestCredentials(override = null) {
  const settings = override ? { ...(await getSettings()), ...override } : await getSettings();
  const auth = buildAuthHeader(settings);
  if (auth.mode === 'none') {
    return { ok: false, mode: 'none', error: 'Not connected yet. Click Connect Discogs or enter a token.' };
  }

  const tempClient = new DiscogsClient({ getCredentials: async () => settings });
  try {
    if (hasUserAuth(auth.mode)) {
      const id = await tempClient.getIdentity();
      if (id?.username && !override) {
        cachedSettings = await saveSettings(
          auth.mode === 'oauth' ? { oauthUsername: id.username } : { username: id.username },
        );
      }
      return {
        ok: true,
        mode: auth.mode,
        username: id?.username || '',
        message: `Connected as @${id?.username || 'Discogs user'} (${auth.mode === 'oauth' ? 'OAuth' : 'PAT'} · 60 req/min + VG+ prices + Wantlist)`,
      };
    }
    const res = await tempClient.search({ q: 'Daft Punk Homework', format: 'Vinyl', perPage: 1 });
    return {
      ok: true,
      mode: 'key_secret',
      message: `Connected via Consumer Key (${res?.pagination?.items || 0} test hits, 60 req/min)`,
    };
  } catch (err) {
    return { ok: false, mode: auth.mode, error: err?.message || 'Authentication failed.' };
  }
}

// ---------------------------------------------------------------------------
// Auto-Update Checker (GitHub Releases for unpacked installs; CWS auto-updates natively)
// ---------------------------------------------------------------------------

const UPDATE_ALARM_NAME = 'vvc_check_updates';
const UPDATE_INFO_KEY = 'vvc_update_info_v1';
let cachedUpdateInfo = null;

async function getStoredUpdateInfo() {
  if (cachedUpdateInfo) return cachedUpdateInfo;
  return new Promise((resolve) => {
    chrome.storage.local.get(UPDATE_INFO_KEY, (res) => {
      cachedUpdateInfo = res?.[UPDATE_INFO_KEY] || null;
      resolve(cachedUpdateInfo);
    });
  });
}

function isStoreManagedInstall() {
  const manifest = chrome.runtime?.getManifest?.();
  if (!manifest) return false;
  if (manifest.update_url) return true;
  if (Array.isArray(manifest.permissions) && !manifest.permissions.includes('alarms')) return true;
  return false;
}

async function runUpdateCheck() {
  const currentVersion = chrome.runtime?.getManifest?.()?.version || '2.3.2';
  if (isStoreManagedInstall()) {
    return {
      ok: true,
      managedByStore: true,
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
    };
  }
  const info = await fetchLatestRelease(currentVersion);
  cachedUpdateInfo = info;
  chrome.storage.local.set({ [UPDATE_INFO_KEY]: info });
  if (chrome.action?.setBadgeText) {
    if (info.updateAvailable) {
      chrome.action.setBadgeText({ text: 'NEW' });
      chrome.action.setBadgeBackgroundColor({ color: '#FFA800' });
    } else {
      chrome.action.setBadgeText({ text: '' });
    }
  }
  return info;
}

function scheduleUpdateAlarm() {
  if (isStoreManagedInstall() || !chrome.alarms?.create) return;
  chrome.alarms.create(UPDATE_ALARM_NAME, { periodInMinutes: 720 });
}

if (chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm?.name === UPDATE_ALARM_NAME) {
      runUpdateCheck().catch(() => {});
    }
  });
}

// ---------------------------------------------------------------------------
// Batch Playlist Wantlist Engine (cruise-control paced, deduplicated by releaseId)
// ---------------------------------------------------------------------------

let wantlistBatch = {
  running: false,
  cancelRequested: false,
  total: 0,
  done: 0,
  added: 0,
  failed: 0,
  lastError: '',
};

function broadcastWantlistBatch(extra = {}) {
  broadcastToYouTubeTabs({
    type: 'VVC_WANTLIST_BATCH_PROGRESS',
    batch: {
      running: wantlistBatch.running,
      total: wantlistBatch.total,
      done: wantlistBatch.done,
      added: wantlistBatch.added,
      failed: wantlistBatch.failed,
      lastError: wantlistBatch.lastError,
      ...extra,
    },
  });
}

async function handleBatchWantlist(req) {
  if (wantlistBatch.running) {
    return { ok: false, error: 'A batch Wantlist import is already running.' };
  }

  const settings = await getSettings();
  const auth = buildAuthHeader(settings);
  if (!hasUserAuth(auth.mode)) {
    return { ok: false, error: 'Connect your Discogs account in the popup first.' };
  }

  let username = settings.oauthUsername || settings.username;
  if (!username) {
    try {
      const identity = await client.getIdentity();
      username = identity?.username || '';
      if (username) {
        cachedSettings = await saveSettings(
          auth.mode === 'oauth' ? { oauthUsername: username } : { username },
        );
      }
    } catch (err) {
      return { ok: false, error: err?.message || 'Could not verify Discogs username.' };
    }
  }
  if (!username) {
    return { ok: false, error: 'Could not determine your Discogs username.' };
  }

  // Deduplicate by releaseId while preserving all videoIds that map to each release
  const rawItems = Array.isArray(req.items) ? req.items : [];
  const byRelease = new Map();
  for (const item of rawItems) {
    const rid = String(item?.releaseId || '').trim();
    if (!/^\d+$/.test(rid)) continue;
    if (!byRelease.has(rid)) {
      byRelease.set(rid, {
        releaseId: rid,
        title: String(item.title || '').trim(),
        videoIds: [],
      });
    }
    if (item.videoId) byRelease.get(rid).videoIds.push(item.videoId);
  }

  const uniqueReleases = [...byRelease.values()];
  if (!uniqueReleases.length) {
    return { ok: false, error: 'No matched tracks to add yet. Run Price All first.' };
  }

  const currency = settings.currency || 'GBP';
  const playlistLabel = String(req.playlistTitle || 'YouTube playlist').trim().slice(0, 80);

  wantlistBatch = {
    running: true,
    cancelRequested: false,
    total: uniqueReleases.length,
    done: 0,
    added: 0,
    failed: 0,
    lastError: '',
  };
  broadcastWantlistBatch();

  // Run asynchronously so the message returns immediately and streams progress smoothly
  (async () => {
    try {
      for (const entry of uniqueReleases) {
        if (wantlistBatch.cancelRequested) break;
        try {
          const note = `YouTube (${playlistLabel}): ${entry.title}`.slice(0, 255);
          await client.addToWantlist(username, entry.releaseId, note);
          wantlistBatch.added += 1;

          // Persist inWantlist=true in local cache for every matching videoId
          for (const vid of entry.videoIds) {
            const cacheKey = makeCacheKey({ videoId: vid, currency });
            const existing = await getCachedLookup(cacheKey);
            if (existing && String(existing.releaseId) === entry.releaseId) {
              await setCachedLookup(cacheKey, { ...existing, inWantlist: true });
            }
          }

          wantlistBatch.done += 1;
          broadcastWantlistBatch({ addedReleaseId: entry.releaseId, addedVideoIds: entry.videoIds });
        } catch (err) {
          wantlistBatch.failed += 1;
          wantlistBatch.done += 1;
          wantlistBatch.lastError = err?.message || 'Wantlist add failed';
          broadcastWantlistBatch();
          if (err?.code === 'UNAUTHORIZED') break;
        }
      }
    } finally {
      const wasCancelled = wantlistBatch.cancelRequested;
      wantlistBatch.running = false;
      wantlistBatch.cancelRequested = false;
      broadcastWantlistBatch({ completed: true, cancelled: wasCancelled });
    }
  })();

  return { ok: true, started: true, total: uniqueReleases.length };
}

function handleCancelBatchWantlist() {
  if (wantlistBatch.running) {
    wantlistBatch.cancelRequested = true;
  }
  return { ok: true };
}

chrome.runtime.onInstalled.addListener(() => {
  loadSettings().then((s) => {
    cachedSettings = s;
  });
  scheduleUpdateAlarm();
  runUpdateCheck().catch(() => {});
});

if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    scheduleUpdateAlarm();
    runUpdateCheck().catch(() => {});
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  (async () => {
    switch (message.type) {
      case 'VVC_GET_STATE': {
        const settings = await getSettings();
        const cache = await getCacheStats();
        return {
          settings: buildPublicSettings(settings),
          rateLimit: client.getRateLimitState(),
          cache,
          queueLength: queue.length,
          playlistQueueLength: getPlaylistQueueCount(),
          queuePaused,
        };
      }

      case 'VVC_GET_POPUP_SETTINGS': {
        const settings = await getSettings();
        const auth = buildAuthHeader(settings);
        const cache = await getCacheStats();
        const updateInfo = await getStoredUpdateInfo();
        return {
          settings,
          authMode: auth.mode,
          rateLimit: client.getRateLimitState(),
          cache,
          queueLength: queue.length,
          playlistQueueLength: getPlaylistQueueCount(),
          queuePaused,
          updateInfo,
        };
      }

      case 'VVC_CHECK_UPDATES':
        return runUpdateCheck();

      case 'VVC_BATCH_WANTLIST':
        return handleBatchWantlist(message);

      case 'VVC_CANCEL_BATCH_WANTLIST':
        return handleCancelBatchWantlist();

      case 'VVC_SAVE_SETTINGS': {
        const prev = await getSettings();
        cachedSettings = await saveSettings(message.patch || {});
        const publicSettings = buildPublicSettings(cachedSettings);
        const needsRescan =
          prev.currency !== cachedSettings.currency ||
          prev.priceMode !== cachedSettings.priceMode ||
          prev.scanMode !== cachedSettings.scanMode ||
          prev.enabled !== cachedSettings.enabled ||
          prev.oauthSession !== cachedSettings.oauthSession ||
          prev.workerUrl !== cachedSettings.workerUrl ||
          prev.token !== cachedSettings.token ||
          prev.key !== cachedSettings.key;

        broadcastToYouTubeTabs({
          type: 'VVC_SETTINGS_UPDATED',
          settings: publicSettings,
          needsRescan,
        });
        return { ok: true, settings: publicSettings };
      }

      case 'VVC_START_OAUTH':
        return handleStartOAuth(message);

      case 'VVC_DISCONNECT_OAUTH':
        return handleDisconnectOAuth();

      case 'VVC_BATCH_CACHE_CHECK':
        return handleBatchCacheCheck(message);

      case 'VVC_LOOKUP_TRACK':
        return handleLookupRequest(message);

      case 'VVC_ENRICH_RELEASE':
        return handleEnrichRequest(message);

      case 'VVC_TOGGLE_WANTLIST':
        return handleWantlistToggle(message);

      case 'VVC_PAUSE_QUEUE':
        setQueuePaused(true);
        return { ok: true, queuePaused: true };

      case 'VVC_RESUME_QUEUE':
        setQueuePaused(false);
        return { ok: true, queuePaused: false };

      case 'VVC_CANCEL_PLAYLIST_QUEUE':
        cancelPlaylistJobs();
        return { ok: true };

      case 'VVC_TEST_CREDENTIALS':
        return handleTestCredentials(message.credentials || null);

      case 'VVC_CLEAR_CACHE': {
        const result = await clearLookupCache();
        broadcastToYouTubeTabs({ type: 'VVC_CACHE_CLEARED' });
        return result;
      }

      default:
        return { error: `Unknown message type: ${message.type}` };
    }
  })()
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ status: 'error', message: err?.message || String(err) }));

  return true;
});
