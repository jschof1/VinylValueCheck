#!/usr/bin/env node
// Generates gitignored extension/local-config.json from local secret store / .env
// so loading the unpacked Chrome extension works immediately without committing secrets.

import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const envPath = resolve(root, '.env');
const outPath = resolve(root, 'extension/local-config.json');

function parseEnv(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
  }
  return out;
}

let env = {};
try {
  env = parseEnv(await readFile(envPath, 'utf8'));
} catch {
  // .env is optional
}

let token = process.env.DISCOGS_PERSONAL_ACCESS_TOKEN || process.env.DISCOGS_USER_TOKEN || env.DISCOGS_USER_TOKEN || '';
if (!token) {
  try {
    token = execFileSync('secret', ['DISCOGS_PERSONAL_ACCESS_TOKEN'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // secret CLI unavailable
  }
}

const key = process.env.VITE_KEY || env.VITE_KEY || '';
const secret = process.env.VITE_SECRET || env.VITE_SECRET || '';
let username = process.env.DISCOGS_USERNAME || env.DISCOGS_USERNAME || '';

if (token && !username) {
  try {
    const res = await fetch('https://api.discogs.com/oauth/identity', {
      headers: {
        Authorization: `Discogs token=${token}`,
        'User-Agent': 'VinylValueCheckExtension/2.0 (+https://github.com/jschof1/VinylValueCheck)',
      },
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.username) username = data.username;
    }
  } catch {
    // Optional username auto-detection
  }
}

if (!token && !(key && secret)) {
  console.error('No Discogs token or key/secret found. Enter credentials directly in the Chrome extension popup.');
  process.exit(1);
}

const payload = {
  workerUrl: 'https://vinyl-value-check-api.jackschofield1.workers.dev',
  token,
  key,
  secret,
  username,
  currency: 'GBP',
};

await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
console.log(
  `Wrote gitignored extension/local-config.json (auth: ${token ? 'PAT' : 'key/secret'}${username ? `, user: @${username}` : ''}, currency: GBP)`,
);
