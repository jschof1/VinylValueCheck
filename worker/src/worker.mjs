// Vinyl Value Check — Cloudflare Worker for Per-User Discogs OAuth 1.0a & Shared Edge Cache.
// Zero npm dependencies. Each signed-in user gets their own 60 req/min Discogs API bucket.

import { sealJson, unsealJson } from './crypto.mjs';
import { buildOAuthHeader } from './oauth.mjs';

const DISCOGS_API = 'https://api.discogs.com';
const USER_AGENT = 'VinylValueCheckWorker/2.0 (+https://github.com/jschof1/VinylValueCheck)';
const OAUTH_COOKIE_NAME = 'vvc_oauth_tmp';
const SHARED_TTL_PRICED_SEC = null;              // Persist matched tracks in KV so playlists are never refetched
const SHARED_TTL_UNMATCHED_SEC = 7 * 24 * 60 * 60; // Retry unmatched after 7 days

// Fallback in-memory cache when running locally outside Cloudflare Workers (or without KV)
const memoryCache = new Map();

function corsHeaders(request) {
  const origin = request.headers.get('origin') || '';
  const allowed =
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('moz-extension://') ||
    origin.startsWith('http://127.0.0.1') ||
    origin.startsWith('http://localhost');
  return {
    'Access-Control-Allow-Origin': allowed ? origin : '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-VVC-Session',
    'Access-Control-Expose-Headers':
      'X-Discogs-Ratelimit, X-Discogs-Ratelimit-Used, X-Discogs-Ratelimit-Remaining, Retry-After',
  };
}

function jsonResponse(request, data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(request),
      ...extraHeaders,
    },
  });
}

function htmlError(title, message, status = 400) {
  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
    <style>body{font-family:-apple-system,system-ui,sans-serif;background:#0d1017;color:#f1f5f9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}
    .card{max-width:420px;background:#141925;border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:24px}
    h1{margin:0 0 8px;font-size:18px;color:#fbbf24}p{margin:0;color:#cbd5e1;line-height:1.5;font-size:14px}</style></head>
    <body><div class="card"><h1>${esc(title)}</h1><p>${esc(message)}</p></div></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  );
}

export function isAllowedRedirectUri(raw, env = {}) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' && /^[a-p]{32}\.chromiumapp\.org$/i.test(u.hostname)) {
      return true;
    }
    if (
      String(env.ALLOW_LOCAL_REDIRECT || '') === 'true' &&
      u.protocol === 'http:' &&
      ['127.0.0.1', 'localhost'].includes(u.hostname)
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export function validateDiscogsProxyRequest(path, method, sessionUsername) {
  const m = String(method || 'GET').toUpperCase();
  const p = String(path || '');

  if (m === 'GET') {
    if (
      p === '/database/search' ||
      p === '/oauth/identity' ||
      /^\/releases\/\d+$/.test(p) ||
      /^\/masters\/\d+$/.test(p) ||
      /^\/marketplace\/stats\/\d+$/.test(p) ||
      /^\/marketplace\/price_suggestions\/\d+$/.test(p)
    ) {
      return true;
    }
    return false;
  }

  if (m === 'PUT' || m === 'DELETE') {
    const match = p.match(/^\/users\/([^/]+)\/wants\/\d+$/);
    if (!match) return false;
    const targetUser = decodeURIComponent(match[1]);
    return Boolean(sessionUsername) && targetUser.toLowerCase() === String(sessionUsername).toLowerCase();
  }

  return false;
}

// ---------------------------------------------------------------------------
// Shared Cache Store (KV if bound -> Cloudflare Cache API -> in-memory Map)
// ---------------------------------------------------------------------------

function makeSharedCacheKey(videoId, currency) {
  return `vvc:v2:vid:${videoId}:${currency}`;
}

export function sanitizeForSharedCache(record) {
  if (!record || typeof record !== 'object') return null;
  const copy = {
    status: record.status,
    videoId: record.videoId,
    query: record.query,
    releaseId: record.releaseId || null,
    title: record.title || '',
    year: record.year || '',
    country: record.country || '',
    label: record.label || '',
    catno: record.catno || '',
    formats: Array.isArray(record.formats) ? record.formats.slice(0, 4) : [],
    thumb: record.thumb || null,
    coverImage: record.coverImage || null,
    want: Number.isFinite(record.want) ? record.want : null,
    have: Number.isFinite(record.have) ? record.have : null,
    uri: record.uri || '',
    lowestPrice: record.lowestPrice || null,
    numForSale: Number.isFinite(record.numForSale) ? record.numForSale : null,
    blockedFromSale: Boolean(record.blockedFromSale),
    suggestions: Array.isArray(record.suggestions) ? record.suggestions : [],
    confidence: record.confidence || '',
    matchedTrack: record.matchedTrack || '',
    evidence: record.evidence || '',
    candidates: Array.isArray(record.candidates)
      ? record.candidates.slice(0, 5).map(({ inWantlist: _w, inCollection: _c, ...rest }) => rest)
      : [],
    enriched: Boolean(record.enriched),
    currency: record.currency || 'GBP',
    checkedAt: Date.now(),
    sharedCache: true,
  };
  return copy;
}

async function sharedCacheGet(env, key) {
  if (env?.PRICE_CACHE) {
    try {
      const val = await env.PRICE_CACHE.get(key, 'json');
      if (val) return val;
    } catch {
      // fall through
    }
  }
  if (typeof caches !== 'undefined' && caches?.default) {
    try {
      const req = new Request(`https://vvc-shared-cache.internal/${encodeURIComponent(key)}`);
      const hit = await caches.default.match(req);
      if (hit) return await hit.json();
    } catch {
      // fall through
    }
  }
  const mem = memoryCache.get(key);
  if (mem && mem.expiresAt > Date.now()) return mem.data;
  if (mem) memoryCache.delete(key);
  return null;
}

async function sharedCachePut(env, key, data, ttlSeconds) {
  if (env?.PRICE_CACHE) {
    try {
      const opts = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? { expirationTtl: ttlSeconds } : undefined;
      await env.PRICE_CACHE.put(key, JSON.stringify(data), opts);
      return;
    } catch {
      // fall through
    }
  }
  if (typeof caches !== 'undefined' && caches?.default) {
    try {
      const req = new Request(`https://vvc-shared-cache.internal/${encodeURIComponent(key)}`);
      const maxAge = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : 365 * 24 * 60 * 60;
      const res = new Response(JSON.stringify(data), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `public, max-age=${maxAge}`,
        },
      });
      await caches.default.put(req, res);
      return;
    } catch {
      // fall through
    }
  }
  if (memoryCache.size > 10000) {
    memoryCache.delete(memoryCache.keys().next().value);
  }
  const expiresAt = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : Infinity;
  memoryCache.set(key, { data, expiresAt });
}

// ---------------------------------------------------------------------------
// Main Worker Router
// ---------------------------------------------------------------------------

export async function handleRequest(request, env = {}, fetcher = fetch) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  const oauthConfigured = Boolean(
    env.DISCOGS_CONSUMER_KEY && env.DISCOGS_CONSUMER_SECRET && env.SESSION_SECRET,
  );

  // 1. Health check
  if (url.pathname === '/health' && method === 'GET') {
    return jsonResponse(request, {
      ok: true,
      oauthConfigured,
      sharedCache: Boolean(env.PRICE_CACHE || typeof caches !== 'undefined' || true),
    });
  }

  // 2. OAuth Start -> redirects user to Discogs Authorize page
  if (url.pathname === '/auth/start' && method === 'GET') {
    if (!oauthConfigured) {
      return htmlError('OAuth Not Configured', 'Set DISCOGS_CONSUMER_KEY, DISCOGS_CONSUMER_SECRET, and SESSION_SECRET on this Worker.', 503);
    }
    const redirectUri = url.searchParams.get('redirect_uri') || '';
    if (!isAllowedRedirectUri(redirectUri, env)) {
      return htmlError('Invalid Redirect URI', 'This OAuth endpoint only redirects back to the Chrome extension.', 400);
    }

    const callbackUrl = `${url.origin}/auth/callback`;
    const reqTokenUrl = `${DISCOGS_API}/oauth/request_token`;
    const authHeader = await buildOAuthHeader({
      method: 'GET',
      url: reqTokenUrl,
      consumerKey: env.DISCOGS_CONSUMER_KEY,
      consumerSecret: env.DISCOGS_CONSUMER_SECRET,
      callback: callbackUrl,
    });

    const resp = await fetcher(reqTokenUrl, {
      method: 'GET',
      headers: {
        Authorization: authHeader,
        'User-Agent': USER_AGENT,
      },
    });
    const text = await resp.text();
    if (!resp.ok) {
      return htmlError('Discogs OAuth Error', `Could not start Discogs authorization (${resp.status}). Please try again.`, 502);
    }

    const params = new URLSearchParams(text);
    const requestToken = params.get('oauth_token');
    const requestTokenSecret = params.get('oauth_token_secret');
    if (!requestToken || !requestTokenSecret) {
      return htmlError('Discogs OAuth Error', 'Discogs did not return an OAuth request token.', 502);
    }

    const sealedCookie = await sealJson(
      {
        requestToken,
        requestTokenSecret,
        redirectUri,
        exp: Date.now() + 10 * 60 * 1000,
      },
      env.SESSION_SECRET,
    );

    const isHttps = url.protocol === 'https:';
    const cookieFlags = `${OAUTH_COOKIE_NAME}=${encodeURIComponent(sealedCookie)}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=600${isHttps ? '; Secure' : ''}`;
    const authorizeUrl = `https://www.discogs.com/oauth/authorize?oauth_token=${encodeURIComponent(requestToken)}`;

    return new Response(null, {
      status: 302,
      headers: {
        Location: authorizeUrl,
        'Set-Cookie': cookieFlags,
        'Cache-Control': 'no-store',
      },
    });
  }

  // 3. OAuth Callback -> exchanges verifier for user OAuth access token, seals into stateless session token
  if (url.pathname === '/auth/callback' && method === 'GET') {
    if (!oauthConfigured) {
      return htmlError('OAuth Not Configured', 'Missing OAuth secrets on this Worker.', 503);
    }

    const cookies = parseCookies(request.headers.get('cookie'));
    const pending = await unsealJson(cookies[OAUTH_COOKIE_NAME], env.SESSION_SECRET);
    if (!pending || pending.exp < Date.now()) {
      return htmlError('Authorization Expired', 'Please close this window and click Connect Discogs again.', 400);
    }
    if (!isAllowedRedirectUri(pending.redirectUri, env)) {
      return htmlError('Invalid Redirect', 'Session redirect target was rejected.', 400);
    }

    const oauthToken = url.searchParams.get('oauth_token') || '';
    const oauthVerifier = url.searchParams.get('oauth_verifier') || '';
    const denied = url.searchParams.get('denied');

    const clearCookie = `${OAUTH_COOKIE_NAME}=; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=0`;

    if (denied || !oauthToken || !oauthVerifier || oauthToken !== pending.requestToken) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${pending.redirectUri}#error=${encodeURIComponent('Authorization was cancelled.')}`,
          'Set-Cookie': clearCookie,
        },
      });
    }

    const accessUrl = `${DISCOGS_API}/oauth/access_token`;
    const accessHeader = await buildOAuthHeader({
      method: 'POST',
      url: accessUrl,
      consumerKey: env.DISCOGS_CONSUMER_KEY,
      consumerSecret: env.DISCOGS_CONSUMER_SECRET,
      token: oauthToken,
      tokenSecret: pending.requestTokenSecret,
      verifier: oauthVerifier,
    });

    const accessResp = await fetcher(accessUrl, {
      method: 'POST',
      headers: {
        Authorization: accessHeader,
        'User-Agent': USER_AGENT,
      },
    });
    const accessText = await accessResp.text();
    if (!accessResp.ok) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${pending.redirectUri}#error=${encodeURIComponent(`Discogs token exchange failed (${accessResp.status})`)}`,
          'Set-Cookie': clearCookie,
        },
      });
    }

    const accessParams = new URLSearchParams(accessText);
    const userToken = accessParams.get('oauth_token');
    const userSecret = accessParams.get('oauth_token_secret');
    if (!userToken || !userSecret) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${pending.redirectUri}#error=${encodeURIComponent('Discogs returned an incomplete OAuth token.')}`,
          'Set-Cookie': clearCookie,
        },
      });
    }

    // Fetch Discogs username using the user's freshly authorized token
    let username = '';
    try {
      const idUrl = `${DISCOGS_API}/oauth/identity`;
      const idAuth = await buildOAuthHeader({
        method: 'GET',
        url: idUrl,
        consumerKey: env.DISCOGS_CONSUMER_KEY,
        consumerSecret: env.DISCOGS_CONSUMER_SECRET,
        token: userToken,
        tokenSecret: userSecret,
      });
      const idResp = await fetcher(idUrl, {
        headers: { Authorization: idAuth, 'User-Agent': USER_AGENT },
      });
      if (idResp.ok) {
        const idData = await idResp.json();
        username = idData?.username || '';
      }
    } catch {
      // Non-fatal
    }

    const sessionToken = await sealJson(
      {
        oauthToken: userToken,
        oauthTokenSecret: userSecret,
        username,
        issuedAt: Date.now(),
      },
      env.SESSION_SECRET,
    );

    const hash = new URLSearchParams({
      session: sessionToken,
      username,
    }).toString();

    return new Response(null, {
      status: 302,
      headers: {
        Location: `${pending.redirectUri}#${hash}`,
        'Set-Cookie': clearCookie,
        'Cache-Control': 'no-store',
      },
    });
  }

  // 4. Shared Batch Cache Lookup (instant playlist hydration, 0 Discogs API calls!)
  if (url.pathname === '/api/cache/batch' && method === 'POST') {
    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse(request, { error: 'Invalid JSON body' }, 400);
    }

    const currency = String(payload?.currency || 'GBP').toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      return jsonResponse(request, { error: 'Invalid currency code' }, 400);
    }

    const rawIds = Array.isArray(payload?.videoIds) ? payload.videoIds : [];
    const videoIds = [...new Set(rawIds.filter((id) => typeof id === 'string' && /^[\w-]{11}$/.test(id)))].slice(0, 100);

    const hits = {};
    await Promise.all(
      videoIds.map(async (videoId) => {
        const hit = await sharedCacheGet(env, makeSharedCacheKey(videoId, currency));
        if (hit) hits[videoId] = hit;
      }),
    );

    return jsonResponse(request, { hits, checked: videoIds.length });
  }

  // 5. Shared Cache Write (authenticated users contribute sanitized matches back to shared cache)
  if (url.pathname === '/api/cache/put' && method === 'POST') {
    if (!env.SESSION_SECRET) {
      return jsonResponse(request, { ok: false, error: 'Shared cache writes require SESSION_SECRET' }, 503);
    }
    const sessionHeader = request.headers.get('x-vvc-session') || '';
    const session = await unsealJson(sessionHeader, env.SESSION_SECRET);
    if (!session?.oauthToken) {
      return jsonResponse(request, { ok: false, error: 'Valid OAuth session required' }, 401);
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse(request, { error: 'Invalid JSON body' }, 400);
    }

    const videoId = String(payload?.videoId || '');
    const currency = String(payload?.currency || 'GBP').toUpperCase();
    if (!/^[\w-]{11}$/.test(videoId) || !/^[A-Z]{3}$/.test(currency)) {
      return jsonResponse(request, { error: 'Invalid videoId or currency' }, 400);
    }

    const sanitized = sanitizeForSharedCache(payload?.record);
    if (!sanitized || !['priced', 'no_price', 'unmatched'].includes(sanitized.status)) {
      return jsonResponse(request, { error: 'Invalid record payload' }, 400);
    }

    const ttl = sanitized.status === 'unmatched' ? SHARED_TTL_UNMATCHED_SEC : SHARED_TTL_PRICED_SEC;
    await sharedCachePut(env, makeSharedCacheKey(videoId, currency), sanitized, ttl);
    return jsonResponse(request, { ok: true });
  }

  // 6. Client-Side OAuth 1.0a Edge Signing Endpoints (Zero Cloudflare Egress IP 429s!)
  // The Worker signs OAuth headers using DISCOGS_CONSUMER_SECRET in ~1ms without contacting Discogs;
  // each user's browser makes the HTTP call directly to api.discogs.com from their own IP!

  if (url.pathname === '/api/oauth/sign-request-token' && method === 'POST') {
    if (!oauthConfigured) {
      return jsonResponse(request, { error: 'OAuth is not configured on this Worker.' }, 503);
    }
    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse(request, { error: 'Invalid JSON body.' }, 400);
    }
    const callbackUrl = String(payload?.callbackUrl || '');
    if (!isAllowedRedirectUri(callbackUrl, env)) {
      return jsonResponse(request, { error: 'Callback URL must be a Chrome extension redirect URL.' }, 400);
    }
    const targetUrl = `${DISCOGS_API}/oauth/request_token`;
    const authorization = await buildOAuthHeader({
      method: 'GET',
      url: targetUrl,
      consumerKey: env.DISCOGS_CONSUMER_KEY,
      consumerSecret: env.DISCOGS_CONSUMER_SECRET,
      callback: callbackUrl,
    });
    return jsonResponse(request, { url: targetUrl, authorization });
  }

  if (url.pathname === '/api/oauth/sign-access-token' && method === 'POST') {
    if (!oauthConfigured) {
      return jsonResponse(request, { error: 'OAuth is not configured on this Worker.' }, 503);
    }
    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse(request, { error: 'Invalid JSON body.' }, 400);
    }
    const oauthToken = String(payload?.oauthToken || '').trim();
    const oauthTokenSecret = String(payload?.oauthTokenSecret || '').trim();
    const verifier = String(payload?.verifier || '').trim();
    if (!oauthToken || !oauthTokenSecret || !verifier) {
      return jsonResponse(request, { error: 'Missing oauthToken, oauthTokenSecret, or verifier.' }, 400);
    }
    const targetUrl = `${DISCOGS_API}/oauth/access_token`;
    const authorization = await buildOAuthHeader({
      method: 'POST',
      url: targetUrl,
      consumerKey: env.DISCOGS_CONSUMER_KEY,
      consumerSecret: env.DISCOGS_CONSUMER_SECRET,
      token: oauthToken,
      tokenSecret: oauthTokenSecret,
      verifier,
    });
    return jsonResponse(request, { url: targetUrl, authorization });
  }

  if (url.pathname === '/api/oauth/seal-session' && method === 'POST') {
    if (!oauthConfigured) {
      return jsonResponse(request, { error: 'OAuth is not configured on this Worker.' }, 503);
    }
    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse(request, { error: 'Invalid JSON body.' }, 400);
    }
    const oauthToken = String(payload?.oauthToken || '').trim();
    const oauthTokenSecret = String(payload?.oauthTokenSecret || '').trim();
    const username = String(payload?.username || '').trim().slice(0, 80);
    if (!oauthToken || !oauthTokenSecret) {
      return jsonResponse(request, { error: 'Missing OAuth credentials.' }, 400);
    }
    const session = await sealJson(
      { oauthToken, oauthTokenSecret, username, issuedAt: Date.now() },
      env.SESSION_SECRET,
    );
    return jsonResponse(request, { session, username });
  }

  if (url.pathname === '/api/oauth/sign' && method === 'POST') {
    if (!oauthConfigured) {
      return jsonResponse(request, { message: 'OAuth signing is not configured on this Worker.' }, 503);
    }
    const sessionHeader = request.headers.get('x-vvc-session') || '';
    const session = await unsealJson(sessionHeader, env.SESSION_SECRET);
    if (!session?.oauthToken || !session?.oauthTokenSecret) {
      return jsonResponse(request, { message: 'Session expired or invalid. Reconnect Discogs in the popup.' }, 401);
    }
    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse(request, { message: 'Invalid JSON request body.' }, 400);
    }
    const reqPath = String(payload?.path || '');
    const reqMethod = String(payload?.method || 'GET').toUpperCase();
    if (!validateDiscogsProxyRequest(reqPath, reqMethod, session.username)) {
      return jsonResponse(request, { message: 'Requested Discogs endpoint is not permitted.' }, 403);
    }
    const targetUrl = new URL(reqPath, DISCOGS_API);
    if (payload?.params && typeof payload.params === 'object') {
      for (const [k, v] of Object.entries(payload.params)) {
        if (v !== undefined && v !== null && String(v).trim() !== '') {
          targetUrl.searchParams.set(k, String(v).trim());
        }
      }
    }
    const authorization = await buildOAuthHeader({
      method: reqMethod,
      url: targetUrl.href,
      consumerKey: env.DISCOGS_CONSUMER_KEY,
      consumerSecret: env.DISCOGS_CONSUMER_SECRET,
      token: session.oauthToken,
      tokenSecret: session.oauthTokenSecret,
    });
    return jsonResponse(request, { url: targetUrl.href, authorization });
  }

  // 7. Authenticated Per-User Discogs OAuth Proxy (retained as fallback)
  if (url.pathname === '/api/discogs' && method === 'POST') {
    if (!oauthConfigured) {
      return jsonResponse(request, { message: 'OAuth proxy is not configured on this server.' }, 503);
    }

    const sessionHeader = request.headers.get('x-vvc-session') || '';
    const session = await unsealJson(sessionHeader, env.SESSION_SECRET);
    if (!session?.oauthToken || !session?.oauthTokenSecret) {
      return jsonResponse(request, { message: 'Session expired or invalid. Reconnect Discogs in the popup.' }, 401);
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse(request, { message: 'Invalid JSON request body.' }, 400);
    }

    const reqPath = String(payload?.path || '');
    const reqMethod = String(payload?.method || 'GET').toUpperCase();
    if (!validateDiscogsProxyRequest(reqPath, reqMethod, session.username)) {
      return jsonResponse(request, { message: 'Requested Discogs endpoint is not permitted.' }, 403);
    }

    const targetUrl = new URL(reqPath, DISCOGS_API);
    if (payload?.params && typeof payload.params === 'object') {
      for (const [k, v] of Object.entries(payload.params)) {
        if (v !== undefined && v !== null && String(v).trim() !== '') {
          targetUrl.searchParams.set(k, String(v).trim());
        }
      }
    }

    const authHeader = await buildOAuthHeader({
      method: reqMethod,
      url: targetUrl.href,
      consumerKey: env.DISCOGS_CONSUMER_KEY,
      consumerSecret: env.DISCOGS_CONSUMER_SECRET,
      token: session.oauthToken,
      tokenSecret: session.oauthTokenSecret,
    });

    const upstreamHeaders = {
      Authorization: authHeader,
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    };
    let upstreamBody;
    if (payload?.body !== undefined && payload?.body !== null && reqMethod !== 'GET') {
      upstreamHeaders['Content-Type'] = 'application/json';
      upstreamBody = JSON.stringify(payload.body);
    }

    const upstream = await fetcher(targetUrl.href, {
      method: reqMethod,
      headers: upstreamHeaders,
      body: upstreamBody,
    });

    const forwardHeaders = {
      'Content-Type': upstream.headers.get('content-type') || 'application/json',
      'Cache-Control': 'no-store',
      ...corsHeaders(request),
    };
    for (const h of [
      'x-discogs-ratelimit',
      'x-discogs-ratelimit-used',
      'x-discogs-ratelimit-remaining',
      'retry-after',
    ]) {
      const val = upstream.headers.get(h);
      if (val !== null) forwardHeaders[h] = val;
    }

    const respText = await upstream.text();
    return new Response(respText, { status: upstream.status, headers: forwardHeaders });
  }

  return jsonResponse(request, { error: 'Not found' }, 404);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
