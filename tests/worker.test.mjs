import test from 'node:test';
import assert from 'node:assert/strict';

import { sealJson, unsealJson } from '../worker/src/crypto.mjs';
import { buildOAuthHeader } from '../worker/src/oauth.mjs';
import {
  handleRequest,
  isAllowedRedirectUri,
  sanitizeForSharedCache,
  validateDiscogsProxyRequest,
} from '../worker/src/worker.mjs';

const TEST_ENV = {
  DISCOGS_CONSUMER_KEY: 'test_consumer_key',
  DISCOGS_CONSUMER_SECRET: 'test_consumer_secret',
  SESSION_SECRET: 'super-secret-test-key-at-least-32-chars-long',
};

test('sealJson / unsealJson round-trips payload and rejects tampered tokens', async () => {
  const sealed = await sealJson({ username: 'jackschofield1', oauthToken: 'tok1' }, TEST_ENV.SESSION_SECRET);
  assert.ok(sealed.startsWith('vvc1.'));
  const opened = await unsealJson(sealed, TEST_ENV.SESSION_SECRET);
  assert.deepEqual(opened, { username: 'jackschofield1', oauthToken: 'tok1' });

  const tampered = `${sealed.slice(0, -4)}AAAA`;
  assert.equal(await unsealJson(tampered, TEST_ENV.SESSION_SECRET), null);
  assert.equal(await unsealJson(sealed, 'different-secret-key-at-least-32-chars'), null);
});

test('buildOAuthHeader produces RFC 5849 HMAC-SHA1 Authorization header', async () => {
  const header = await buildOAuthHeader({
    method: 'GET',
    url: 'https://api.discogs.com/database/search?q=Kerri+Chandler&type=release',
    consumerKey: 'ckey',
    consumerSecret: 'csec',
    token: 'utok',
    tokenSecret: 'usec',
    timestamp: '1700000000',
    nonce: 'fixednonce123',
  });
  assert.ok(header.startsWith('OAuth '));
  assert.ok(header.includes('oauth_consumer_key="ckey"'));
  assert.ok(header.includes('oauth_token="utok"'));
  assert.ok(header.includes('oauth_signature_method="HMAC-SHA1"'));
  assert.match(header, /oauth_signature="[A-Za-z0-9%+/=]+"/);
});

test('isAllowedRedirectUri strictly allows Chrome extension callbacks and rejects open redirects', () => {
  assert.equal(isAllowedRedirectUri('https://fjccgblompgbhddpncffklidanphbgpd.chromiumapp.org/discogs-callback'), true);
  assert.equal(isAllowedRedirectUri('https://evil.example.com/steal'), false);
  assert.equal(isAllowedRedirectUri('https://not-an-ext-id.chromiumapp.org/cb'), false);
  assert.equal(isAllowedRedirectUri('http://127.0.0.1:8787/cb', { ALLOW_LOCAL_REDIRECT: 'true' }), true);
  assert.equal(isAllowedRedirectUri('http://127.0.0.1:8787/cb', {}), false);
});

test('validateDiscogsProxyRequest allowlists read endpoints and scopes wantlist writes to session user', () => {
  assert.equal(validateDiscogsProxyRequest('/database/search', 'GET', 'jack'), true);
  assert.equal(validateDiscogsProxyRequest('/releases/4170', 'GET', 'jack'), true);
  assert.equal(validateDiscogsProxyRequest('/marketplace/stats/4170', 'GET', 'jack'), true);
  assert.equal(validateDiscogsProxyRequest('/marketplace/price_suggestions/4170', 'GET', 'jack'), true);
  assert.equal(validateDiscogsProxyRequest('/users/jack/wants/4170', 'PUT', 'jack'), true);
  assert.equal(validateDiscogsProxyRequest('/users/otheruser/wants/4170', 'PUT', 'jack'), false);
  assert.equal(validateDiscogsProxyRequest('/marketplace/orders', 'GET', 'jack'), false);
  assert.equal(validateDiscogsProxyRequest('/releases/4170', 'DELETE', 'jack'), false);
});

test('Worker OAuth flow (/auth/start -> /auth/callback -> /api/discogs proxy) works end-to-end', async () => {
  const extRedirect = 'https://fjccgblompgbhddpncffklidanphbgpd.chromiumapp.org/discogs-callback';
  const mockFetcher = async (url, init) => {
    if (url.includes('/oauth/request_token')) {
      assert.ok(init.headers.Authorization.includes('oauth_callback='));
      return new Response('oauth_token=req_tok_1&oauth_token_secret=req_sec_1&oauth_callback_confirmed=true', { status: 200 });
    }
    if (url.includes('/oauth/access_token')) {
      assert.ok(init.headers.Authorization.includes('oauth_verifier="ver_123"'));
      return new Response('oauth_token=user_tok_9&oauth_token_secret=user_sec_9', { status: 200 });
    }
    if (url.includes('/oauth/identity')) {
      assert.ok(init.headers.Authorization.includes('oauth_token="user_tok_9"'));
      return new Response(JSON.stringify({ id: 1, username: 'jackschofield1' }), { status: 200 });
    }
    if (url.includes('/marketplace/stats/4170')) {
      assert.ok(init.headers.Authorization.includes('oauth_token="user_tok_9"'));
      return new Response(JSON.stringify({ num_for_sale: 17, lowest_price: { value: 51.68, currency: 'GBP' } }), {
        status: 200,
        headers: { 'x-discogs-ratelimit': '60', 'x-discogs-ratelimit-remaining': '58' },
      });
    }
    return new Response('not found', { status: 404 });
  };

  // Step 1: /auth/start
  const startRes = await handleRequest(
    new Request(`https://worker.example.dev/auth/start?redirect_uri=${encodeURIComponent(extRedirect)}`),
    TEST_ENV,
    mockFetcher,
  );
  assert.equal(startRes.status, 302);
  assert.equal(startRes.headers.get('location'), 'https://www.discogs.com/oauth/authorize?oauth_token=req_tok_1');
  const setCookie = startRes.headers.get('set-cookie');
  assert.ok(setCookie && setCookie.includes('vvc_oauth_tmp='));
  const cookiePair = setCookie.split(';')[0];

  // Step 2: /auth/callback
  const cbRes = await handleRequest(
    new Request('https://worker.example.dev/auth/callback?oauth_token=req_tok_1&oauth_verifier=ver_123', {
      headers: { cookie: cookiePair },
    }),
    TEST_ENV,
    mockFetcher,
  );
  assert.equal(cbRes.status, 302);
  const finalLoc = new URL(cbRes.headers.get('location'));
  assert.equal(`${finalLoc.origin}${finalLoc.pathname}`, extRedirect);
  const hash = new URLSearchParams(finalLoc.hash.replace(/^#/, ''));
  assert.equal(hash.get('username'), 'jackschofield1');
  const sessionToken = hash.get('session');
  assert.ok(sessionToken && sessionToken.startsWith('vvc1.'));

  // Step 3: /api/discogs proxy call using sealed session token
  const proxyRes = await handleRequest(
    new Request('https://worker.example.dev/api/discogs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-VVC-Session': sessionToken },
      body: JSON.stringify({ path: '/marketplace/stats/4170', params: { curr_abbr: 'GBP' }, method: 'GET' }),
    }),
    TEST_ENV,
    mockFetcher,
  );
  assert.equal(proxyRes.status, 200);
  assert.equal(proxyRes.headers.get('x-discogs-ratelimit-remaining'), '58');
  const stats = await proxyRes.json();
  assert.equal(stats.lowest_price.value, 51.68);

  // Step 4: Shared cache write (sanitizes personal fields) & batch read
  const putRes = await handleRequest(
    new Request('https://worker.example.dev/api/cache/put', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-VVC-Session': sessionToken },
      body: JSON.stringify({
        videoId: '67fU9DmKxsQ',
        currency: 'GBP',
        record: {
          status: 'priced',
          videoId: '67fU9DmKxsQ',
          releaseId: '4170',
          title: 'Kerri Chandler - Atmosphere',
          lowestPrice: { value: 51.68, currency: 'GBP' },
          inWantlist: true,
          inCollection: true,
        },
      }),
    }),
    TEST_ENV,
    mockFetcher,
  );
  assert.equal(putRes.status, 200);

  const batchRes = await handleRequest(
    new Request('https://worker.example.dev/api/cache/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currency: 'GBP', videoIds: ['67fU9DmKxsQ', 'aaaaaaaaaaa'] }),
    }),
    TEST_ENV,
    mockFetcher,
  );
  assert.equal(batchRes.status, 200);
  const batchData = await batchRes.json();
  assert.equal(batchData.hits['67fU9DmKxsQ'].releaseId, '4170');
  assert.equal(batchData.hits['67fU9DmKxsQ'].inWantlist, undefined);
  assert.equal(batchData.hits['aaaaaaaaaaa'], undefined);
});

test('sanitizeForSharedCache strips personal fields from records and candidates', () => {
  const clean = sanitizeForSharedCache({
    status: 'priced',
    videoId: '67fU9DmKxsQ',
    releaseId: '4170',
    inWantlist: true,
    inCollection: true,
    candidates: [{ releaseId: '4170', title: 'Test', inWantlist: true, inCollection: true }],
  });
  assert.equal(clean.inWantlist, undefined);
  assert.equal(clean.candidates[0].inWantlist, undefined);
  assert.equal(clean.sharedCache, true);
});

test('Worker edge-signing endpoints sign OAuth 1.0a headers without outbound Discogs calls', async () => {
  const extCb = 'https://fjccgblompgbhddpncffklidanphbgpd.chromiumapp.org/discogs-callback';
  const r1 = await handleRequest(
    new Request('https://worker.example.dev/api/oauth/sign-request-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callbackUrl: extCb }),
    }),
    TEST_ENV,
  );
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.url, 'https://api.discogs.com/oauth/request_token');
  assert.ok(d1.authorization.startsWith('OAuth '));

  const rSeal = await handleRequest(
    new Request('https://worker.example.dev/api/oauth/seal-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oauthToken: 'utok', oauthTokenSecret: 'usec', username: 'jack' }),
    }),
    TEST_ENV,
  );
  assert.equal(rSeal.status, 200);
  const { session } = await rSeal.json();
  assert.ok(session.startsWith('vvc1.'));

  const rSign = await handleRequest(
    new Request('https://worker.example.dev/api/oauth/sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-VVC-Session': session },
      body: JSON.stringify({ path: '/marketplace/stats/4170', params: { curr_abbr: 'GBP' }, method: 'GET' }),
    }),
    TEST_ENV,
  );
  assert.equal(rSign.status, 200);
  const dSign = await rSign.json();
  assert.equal(dSign.url, 'https://api.discogs.com/marketplace/stats/4170?curr_abbr=GBP');
  assert.ok(dSign.authorization.includes('oauth_token="utok"'));
});

test('Shared KV cache persists matched tracks without expirationTtl and gives unmatched tracks a 7-day TTL', async () => {
  const puts = [];
  const kvEnv = {
    ...TEST_ENV,
    PRICE_CACHE: {
      get: async () => null,
      put: async (key, value, opts) => {
        puts.push({ key, value: JSON.parse(value), opts });
      },
    },
  };
  const session = await sealJson({ oauthToken: 't', oauthTokenSecret: 's', username: 'jack' }, TEST_ENV.SESSION_SECRET);

  const r1 = await handleRequest(
    new Request('https://worker.example.dev/api/cache/put', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-VVC-Session': session },
      body: JSON.stringify({
        videoId: '67fU9DmKxsQ',
        currency: 'GBP',
        record: { status: 'priced', videoId: '67fU9DmKxsQ', releaseId: '4170', lowestPrice: { value: 51.68, currency: 'GBP' } },
      }),
    }),
    kvEnv,
  );
  assert.equal(r1.status, 200);
  assert.equal(puts[0].opts, undefined);

  const r2 = await handleRequest(
    new Request('https://worker.example.dev/api/cache/put', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-VVC-Session': session },
      body: JSON.stringify({
        videoId: 'bbbbbbbbbbb',
        currency: 'GBP',
        record: { status: 'unmatched', videoId: 'bbbbbbbbbbb' },
      }),
    }),
    kvEnv,
  );
  assert.equal(r2.status, 200);
  assert.equal(puts[1].opts?.expirationTtl, 7 * 24 * 60 * 60);
});
