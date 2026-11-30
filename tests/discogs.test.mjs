import test from 'node:test';
import assert from 'node:assert/strict';

import { DiscogsClient, buildAuthHeader } from '../extension/src/lib/discogs.js';
import { lookupTrack, enrichReleaseRecord } from '../extension/src/lib/lookup.js';

function makeJsonResponse(body, { status = 200, headers = {} } = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => h.get(name.toLowerCase()) ?? null },
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

test('buildAuthHeader prioritizes oauth over token and key/secret', () => {
  assert.deepEqual(
    buildAuthHeader({ oauthSession: 'vvc1.x.y', workerUrl: 'https://api.example.workers.dev/', token: 'abc' }),
    {
      header: null,
      mode: 'oauth',
      oauthSession: 'vvc1.x.y',
      workerUrl: 'https://api.example.workers.dev',
    },
  );
  assert.deepEqual(buildAuthHeader({ token: 'abc', key: 'k', secret: 's' }), {
    header: 'Discogs token=abc',
    mode: 'token',
  });
  assert.deepEqual(buildAuthHeader({ key: 'k', secret: 's' }), {
    header: 'Discogs key=k, secret=s',
    mode: 'key_secret',
  });
  assert.deepEqual(buildAuthHeader({}), { header: null, mode: 'none' });
});

test('DiscogsClient edge-signs OAuth requests on Worker, calls Discogs directly, and switches to cruise control on large queues', async () => {
  const calls = [];
  const sleeps = [];
  let queueDepth = 2;
  let now = 1_000_000;

  const client = new DiscogsClient({
    getCredentials: async () => ({
      oauthSession: 'vvc1.sealed.session',
      workerUrl: 'https://vvc.example.workers.dev',
    }),
    getQueueDepth: () => queueDepth,
    nowFn: () => now,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    fetcher: async (url, init) => {
      calls.push({ url, init });
      if (url === 'https://vvc.example.workers.dev/api/oauth/sign') {
        return makeJsonResponse({
          url: 'https://api.discogs.com/marketplace/stats/100?curr_abbr=GBP',
          authorization: 'OAuth oauth_token="utok", oauth_signature="sig123"',
        });
      }
      return makeJsonResponse(
        { num_for_sale: 9, lowest_price: { value: 24.5, currency: 'GBP' } },
        { headers: { 'x-discogs-ratelimit': '60', 'x-discogs-ratelimit-remaining': '50' } },
      );
    },
  });

  // Small queue -> burst pacing
  await client.getMarketplaceStats('100', 'GBP');
  assert.equal(calls[0].url, 'https://vvc.example.workers.dev/api/oauth/sign');
  assert.equal(calls[0].init.headers['X-VVC-Session'], 'vvc1.sealed.session');
  assert.equal(calls[1].url, 'https://api.discogs.com/marketplace/stats/100?curr_abbr=GBP');
  assert.equal(calls[1].init.headers.Authorization, 'OAuth oauth_token="utok", oauth_signature="sig123"');
  assert.equal(client.getRateLimitState().pacingMode, 'burst');

  // Giant playlist queue (>10) -> cruise-control pacing (~1180ms)
  queueDepth = 45;
  await client.getMarketplaceStats('101', 'GBP');
  assert.equal(client.getRateLimitState().pacingMode, 'cruise');
  assert.ok(sleeps.some((ms) => ms >= 1100));
});

test('DiscogsClient retries once on 429 using Retry-After header', async () => {
  let calls = 0;
  let sleptMs = 0;
  const client = new DiscogsClient({
    getCredentials: async () => ({ token: 'tok123' }),
    sleepFn: async (ms) => { sleptMs += ms; },
    fetcher: async () => {
      calls += 1;
      if (calls === 1) {
        return makeJsonResponse({ message: 'Too Many Requests' }, {
          status: 429,
          headers: { 'retry-after': '7', 'x-discogs-ratelimit-remaining': '0' },
        });
      }
      return makeJsonResponse({ results: [{ id: 4170 }] }, {
        status: 200,
        headers: { 'x-discogs-ratelimit': '60', 'x-discogs-ratelimit-remaining': '59' },
      });
    },
  });

  const data = await client.search({ q: 'Kerri Chandler Atmosphere' });
  assert.equal(calls, 2);
  assert.ok(sleptMs >= 7000);
  assert.equal(data.results[0].id, 4170);
});

test('lookupTrack uses fast 2-call path (search + marketplace stats) for high-confidence feed cards', async () => {
  const requestedUrls = [];
  const client = new DiscogsClient({
    getCredentials: async () => ({ token: 'tok123' }),
    sleepFn: async () => {},
    fetcher: async (url) => {
      requestedUrls.push(url);
      if (url.includes('/database/search')) {
        return makeJsonResponse({
          results: [
            {
              id: 4170,
              title: 'Kerri Chandler - Atmosphere (The Lost Dubs)',
              format: ['Vinyl', '12"'],
              year: '1998',
              country: 'US',
              label: ['Ibadan'],
              catno: 'irc014',
              uri: '/release/4170-Kerri-Chandler-Atmosphere',
              community: { have: 1328, want: 3512 },
              user_data: { in_wantlist: true },
            },
          ],
        });
      }
      if (url.includes('/marketplace/stats/4170')) {
        return makeJsonResponse({
          num_for_sale: 17,
          lowest_price: { value: 51.68, currency: 'GBP' },
          blocked_from_sale: false,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const res = await lookupTrack(
    { videoId: '67fU9DmKxsQ', title: 'Kerri Chandler - Atmosphere [IRC014]' },
    { client, currency: 'GBP', priceMode: 'lowest', hasToken: true },
  );

  assert.equal(requestedUrls.length, 2);
  assert.equal(res.status, 'priced');
  assert.equal(res.releaseId, '4170');
  assert.equal(res.primaryPrice.value, 51.68);
  assert.equal(res.primaryPrice.currency, 'GBP');
  assert.equal(res.numForSale, 17);
  assert.equal(res.inWantlist, true);
});

test('lookupTrack uses direct description release link without searching', async () => {
  const requestedUrls = [];
  const client = new DiscogsClient({
    getCredentials: async () => ({ token: 'tok123' }),
    sleepFn: async () => {},
    fetcher: async (url) => {
      requestedUrls.push(url);
      if (url.includes('/releases/4170')) {
        return makeJsonResponse({
          id: 4170,
          title: 'Atmosphere (The Lost Dubs)',
          artists: [{ name: 'Kerri Chandler' }],
          year: 1998,
          country: 'US',
          labels: [{ name: 'Ibadan', catno: 'irc014' }],
          formats: [{ name: 'Vinyl', descriptions: ['12"'] }],
          community: { have: 1328, want: 3512 },
          uri: 'https://www.discogs.com/release/4170',
        });
      }
      if (url.includes('/marketplace/stats/4170')) {
        return makeJsonResponse({
          num_for_sale: 17,
          lowest_price: { value: 51.68, currency: 'GBP' },
        });
      }
      if (url.includes('/marketplace/price_suggestions/4170')) {
        return makeJsonResponse({
          'Very Good Plus (VG+)': { value: 86.22, currency: 'GBP' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const res = await lookupTrack(
    {
      videoId: '67fU9DmKxsQ',
      title: 'Some Ambiguous Title',
      descriptionReleaseIds: ['4170'],
    },
    { client, currency: 'GBP', priceMode: 'vgplus', hasToken: true },
  );

  assert.equal(requestedUrls.some((u) => u.includes('/database/search')), false);
  assert.equal(res.confidence, 'description_link');
  assert.equal(res.primaryPrice.value, 86.22);
  assert.equal(res.lowestPrice.value, 51.68);
});

test('enrichReleaseRecord loads full details, lowest price, and condition suggestions', async () => {
  const client = new DiscogsClient({
    getCredentials: async () => ({ token: 'tok123' }),
    sleepFn: async () => {},
    fetcher: async (url) => {
      if (url.includes('/releases/4170')) {
        return makeJsonResponse({
          id: 4170,
          title: 'Atmosphere',
          artists: [{ name: 'Kerri Chandler' }],
          year: 1998,
          labels: [{ name: 'Ibadan', catno: 'irc014' }],
        });
      }
      if (url.includes('/marketplace/stats/4170')) {
        return makeJsonResponse({ num_for_sale: 12, lowest_price: { value: 49.5, currency: 'GBP' } });
      }
      if (url.includes('/marketplace/price_suggestions/4170')) {
        return makeJsonResponse({
          'Near Mint (NM or M-)': { value: 110, currency: 'GBP' },
          'Very Good Plus (VG+)': { value: 84, currency: 'GBP' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const enriched = await enrichReleaseRecord('4170', {
    client,
    currency: 'GBP',
    priceMode: 'lowest',
    hasToken: true,
  });

  assert.equal(enriched.enriched, true);
  assert.equal(enriched.lowestPrice.value, 49.5);
  assert.equal(enriched.suggestions.length, 2);
});
