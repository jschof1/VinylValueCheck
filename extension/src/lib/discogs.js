// Rate-limited Discogs API client supporting:
//  1) Per-user Discogs OAuth via the Cloudflare Worker proxy (recommended for public release)
//  2) Direct Personal Access Token (PAT)
//  3) Direct Consumer Key & Secret fallback
// Includes two-gear adaptive pacing: fast burst for browsing + steady cruise control for giant playlists.

const API_BASE = 'https://api.discogs.com';
const USER_AGENT = 'VinylValueCheckExtension/2.1 (+https://github.com/jschof1/VinylValueCheck)';

export class DiscogsApiError extends Error {
  constructor(status, message, { retryAfter = null, code = 'API_ERROR' } = {}) {
    super(message);
    this.name = 'DiscogsApiError';
    this.status = status;
    this.retryAfter = retryAfter;
    this.code = code;
  }
}

export function normalizeWorkerUrl(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname))) {
      return `${u.origin}${u.pathname === '/' ? '' : u.pathname}`;
    }
  } catch {
    return '';
  }
  return '';
}

export function buildAuthHeader(credentials = {}) {
  const oauthSession = String(credentials.oauthSession || '').trim();
  const workerUrl = normalizeWorkerUrl(credentials.workerUrl);
  if (oauthSession && workerUrl) {
    return { header: null, mode: 'oauth', oauthSession, workerUrl };
  }

  const token = String(credentials.token || '').trim();
  if (token) return { header: `Discogs token=${token}`, mode: 'token' };

  const key = String(credentials.key || '').trim();
  const secret = String(credentials.secret || '').trim();
  if (key && secret) return { header: `Discogs key=${key}, secret=${secret}`, mode: 'key_secret' };

  return { header: null, mode: 'none' };
}

export function hasUserAuth(authMode) {
  return authMode === 'oauth' || authMode === 'token';
}

export class DiscogsClient {
  constructor({
    getCredentials,
    getQueueDepth = () => 0,
    fetcher = null,
    nowFn = () => Date.now(),
    sleepFn = null,
    onRateUpdate = null,
  } = {}) {
    this.getCredentials = getCredentials;
    this.getQueueDepth = getQueueDepth;
    this.fetcher = fetcher || ((...args) => globalThis.fetch(...args));
    this.nowFn = nowFn;
    this.sleepFn = sleepFn || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.onRateUpdate = onRateUpdate;

    this.windowTimestamps = [];
    this.inFlight = new Map();
    this.lastRequestAt = 0;
    this.pausedUntil = 0;
    this.pacingMode = 'burst';
    this.rateLimit = {
      limit: 60,
      remaining: 60,
      used: 0,
      pausedUntil: 0,
      pacingMode: 'burst',
      updatedAt: 0,
    };
  }

  getRateLimitState() {
    const now = this.nowFn();
    this._pruneWindow(now);
    return {
      ...this.rateLimit,
      pacingMode: this.pacingMode,
      windowUsed: this.windowTimestamps.length,
      pausedMs: Math.max(0, this.pausedUntil - now),
    };
  }

  _pruneWindow(now) {
    const cutoff = now - 60_000;
    while (this.windowTimestamps.length > 0 && this.windowTimestamps[0] <= cutoff) {
      this.windowTimestamps.shift();
    }
  }

  _emitRateUpdate() {
    if (typeof this.onRateUpdate === 'function') {
      try {
        this.onRateUpdate(this.getRateLimitState());
      } catch {
        // Ignore listener errors.
      }
    }
  }

  /**
   * Compute adaptive inter-request delay:
   * - Browse burst mode (small queue & plenty of quota): 300ms for snappy UX
   * - Playlist cruise-control mode (queue > 10 or remaining <= 24): ~1180ms (~50 req/min)
   *   so giant playlists stream smoothly forever without hitting 429 cooldown walls.
   */
  _computeSpacingMs(authMode) {
    const depth = Number(this.getQueueDepth?.() || 0);
    if (authMode === 'none') {
      this.pacingMode = 'cruise';
      return 2600;
    }
    if (this.rateLimit.remaining <= 6) {
      this.pacingMode = 'cautious';
      return 2400;
    }
    if (depth > 10 || this.rateLimit.remaining <= 24) {
      this.pacingMode = 'cruise';
      return 1180;
    }
    this.pacingMode = 'burst';
    return 300;
  }

  async _pace(authMode) {
    const maxPerMin = authMode === 'none' ? 20 : 52;
    let now = this.nowFn();

    if (this.pausedUntil > now) {
      const waitMs = this.pausedUntil - now;
      if (waitMs > 120_000) {
        throw new DiscogsApiError(429, 'Discogs rate limit active', {
          retryAfter: Math.ceil(waitMs / 1000),
          code: 'RATE_LIMITED',
        });
      }
      this._emitRateUpdate();
      await this.sleepFn(waitMs);
      now = this.nowFn();
    }

    this._pruneWindow(now);

    if (this.windowTimestamps.length >= maxPerMin) {
      const oldest = this.windowTimestamps[0];
      const waitMs = Math.max(300, oldest + 60_600 - now);
      this.pausedUntil = Math.max(this.pausedUntil, now + waitMs);
      this.rateLimit.pausedUntil = this.pausedUntil;
      this._emitRateUpdate();
      await this.sleepFn(waitMs);
      now = this.nowFn();
      this._pruneWindow(now);
    }

    const minSpacing = this._computeSpacingMs(authMode);
    const elapsed = now - this.lastRequestAt;
    if (elapsed < minSpacing) {
      await this.sleepFn(minSpacing - elapsed);
      now = this.nowFn();
    }

    this.lastRequestAt = now;
    this.windowTimestamps.push(now);
  }

  async request(path, { params = null, method = 'GET', body = null, requireToken = false } = {}) {
    const credentials = (await this.getCredentials?.()) || {};
    const auth = buildAuthHeader(credentials);

    if (requireToken && !hasUserAuth(auth.mode)) {
      throw new DiscogsApiError(401, 'Connect your Discogs account (or add a Personal Access Token) for this feature.', {
        code: 'TOKEN_REQUIRED',
      });
    }

    const cleanParams = {};
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && String(v).trim() !== '') {
          cleanParams[k] = String(v).trim();
        }
      }
    }

    const url = new URL(path, API_BASE);
    for (const [k, v] of Object.entries(cleanParams)) {
      url.searchParams.set(k, v);
    }

    const dedupeKey = method === 'GET' ? `${auth.mode}:${url.href}` : null;
    if (dedupeKey && this.inFlight.has(dedupeKey)) {
      return this.inFlight.get(dedupeKey);
    }

    const exec = this._execute({ path, cleanParams, directUrl: url.href, method, body, auth });
    if (dedupeKey) {
      this.inFlight.set(dedupeKey, exec);
    }
    try {
      return await exec;
    } finally {
      if (dedupeKey) this.inFlight.delete(dedupeKey);
    }
  }

  async _execute({ path, cleanParams, directUrl, method, body, auth }) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await this._pace(auth.mode);

      let response;
      try {
        const doFetch = this.fetcher;
        let authHeader = auth.header;
        let targetUrl = directUrl;

        if (auth.mode === 'oauth') {
          // Edge-sign on Cloudflare Worker (~1ms, keeps Consumer Secret off client),
          // then call api.discogs.com directly from the user's own browser IP (zero shared-IP 429s!).
          const signResp = await doFetch(`${auth.workerUrl}/api/oauth/sign`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-VVC-Session': auth.oauthSession,
            },
            body: JSON.stringify({
              path,
              params: cleanParams,
              method,
            }),
          });
          if (!signResp.ok) {
            const signErr = await signResp.json().catch(() => ({}));
            throw new DiscogsApiError(
              signResp.status,
              signErr.message || signErr.error || `OAuth signing failed (${signResp.status})`,
              { code: signResp.status === 401 ? 'UNAUTHORIZED' : 'SIGN_ERROR' },
            );
          }
          const signed = await signResp.json();
          authHeader = signed.authorization;
          targetUrl = signed.url || directUrl;
        }

        const headers = {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        };
        if (authHeader) headers.Authorization = authHeader;
        if (body !== null && body !== undefined) headers['Content-Type'] = 'application/json';

        response = await doFetch(targetUrl, {
          method,
          headers,
          body: body !== null && body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        if (err instanceof DiscogsApiError) throw err;
        throw new DiscogsApiError(0, `Network error contacting Discogs: ${err?.message || err}`, {
          code: 'NETWORK_ERROR',
        });
      }

      const now = this.nowFn();
      const limit = Number(response.headers?.get?.('x-discogs-ratelimit'));
      const remaining = Number(response.headers?.get?.('x-discogs-ratelimit-remaining'));
      const used = Number(response.headers?.get?.('x-discogs-ratelimit-used'));
      if (Number.isFinite(limit) && limit > 0) this.rateLimit.limit = limit;
      if (Number.isFinite(remaining) && remaining >= 0) this.rateLimit.remaining = remaining;
      if (Number.isFinite(used) && used >= 0) this.rateLimit.used = used;
      this.rateLimit.updatedAt = now;

      if (response.status === 429) {
        const retrySec = Math.max(5, Math.min(90, Number(response.headers?.get?.('retry-after')) || 60));
        this.pausedUntil = Math.max(this.pausedUntil, now + retrySec * 1000);
        this.rateLimit.pausedUntil = this.pausedUntil;
        this.rateLimit.remaining = 0;
        this._emitRateUpdate();
        if (attempt < 2 && retrySec <= 70) {
          await this.sleepFn(retrySec * 1000);
          continue;
        }
        throw new DiscogsApiError(429, `Discogs breather: resuming in ${retrySec}s.`, {
          retryAfter: retrySec,
          code: 'RATE_LIMITED',
        });
      }

      if (Number.isFinite(remaining) && remaining <= 2) {
        this.pausedUntil = Math.max(this.pausedUntil, now + (remaining === 0 ? 60_000 : 12_000));
        this.rateLimit.pausedUntil = this.pausedUntil;
      } else {
        this.rateLimit.pausedUntil = 0;
      }
      this._emitRateUpdate();

      if (response.status === 204) {
        return {};
      }

      const text = await response.text().catch(() => '');
      let data = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { raw: text };
        }
      }

      if (response.status === 401) {
        throw new DiscogsApiError(
          401,
          data.message || 'Discogs session expired or invalid. Reconnect Discogs in the popup.',
          { code: 'UNAUTHORIZED' },
        );
      }

      if (response.status === 404) {
        throw new DiscogsApiError(404, data.message || 'Not found on Discogs.', {
          code: 'NOT_FOUND',
        });
      }

      if (!response.ok) {
        throw new DiscogsApiError(response.status, data.message || `Discogs HTTP ${response.status}`, {
          code: 'HTTP_ERROR',
        });
      }

      return data;
    }

    throw new DiscogsApiError(429, 'Discogs rate limit did not clear.', { code: 'RATE_LIMITED' });
  }

  async search({ q = '', artist = '', track = '', catno = '', format = 'Vinyl', perPage = 10 } = {}) {
    const params = {
      type: 'release',
      per_page: String(perPage),
    };
    if (q) params.q = q;
    if (artist) params.artist = artist;
    if (track) params.track = track;
    if (catno) params.catno = catno;
    if (format) params.format = format;
    return this.request('/database/search', { params });
  }

  async getRelease(releaseId) {
    return this.request(`/releases/${encodeURIComponent(String(releaseId))}`);
  }

  async getMaster(masterId) {
    return this.request(`/masters/${encodeURIComponent(String(masterId))}`);
  }

  async getMarketplaceStats(releaseId, currency = 'GBP') {
    return this.request(`/marketplace/stats/${encodeURIComponent(String(releaseId))}`, {
      params: { curr_abbr: String(currency || 'GBP').toUpperCase() },
    });
  }

  async getPriceSuggestions(releaseId) {
    return this.request(`/marketplace/price_suggestions/${encodeURIComponent(String(releaseId))}`, {
      requireToken: true,
    });
  }

  async getIdentity() {
    return this.request('/oauth/identity', { requireToken: true });
  }

  async addToWantlist(username, releaseId, notes = '') {
    return this.request(
      `/users/${encodeURIComponent(username)}/wants/${encodeURIComponent(String(releaseId))}`,
      {
        method: 'PUT',
        body: notes ? { notes: String(notes).slice(0, 255) } : {},
        requireToken: true,
      },
    );
  }

  async removeFromWantlist(username, releaseId) {
    return this.request(
      `/users/${encodeURIComponent(username)}/wants/${encodeURIComponent(String(releaseId))}`,
      {
        method: 'DELETE',
        requireToken: true,
      },
    );
  }
}
