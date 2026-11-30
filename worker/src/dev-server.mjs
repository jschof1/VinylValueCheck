#!/usr/bin/env node
// Local Node 22 dev server for the Vinyl Value Check OAuth & Shared Cache Worker.
// Runs the exact same Web Fetch handler as Cloudflare Workers with zero npm dependencies.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { handleRequest } from './worker.mjs';

const root = resolve(new URL('../..', import.meta.url).pathname);

function parseEnv(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
  }
  return out;
}

const envFile = {};
for (const candidate of [resolve(root, 'worker/.env'), resolve(root, '.env')]) {
  try {
    Object.assign(envFile, parseEnv(await readFile(candidate, 'utf8')));
  } catch {
    // optional
  }
}

const env = {
  DISCOGS_CONSUMER_KEY: process.env.DISCOGS_CONSUMER_KEY || envFile.DISCOGS_CONSUMER_KEY || envFile.VITE_KEY || '',
  DISCOGS_CONSUMER_SECRET: process.env.DISCOGS_CONSUMER_SECRET || envFile.DISCOGS_CONSUMER_SECRET || envFile.VITE_SECRET || '',
  SESSION_SECRET: process.env.SESSION_SECRET || envFile.SESSION_SECRET || 'dev-only-local-session-secret-change-in-prod',
  ALLOW_LOCAL_REDIRECT: process.env.ALLOW_LOCAL_REDIRECT || 'true',
};

const port = Number(process.env.PORT || 8787);

const server = http.createServer(async (req, res) => {
  try {
    const url = `http://${req.headers.host || `127.0.0.1:${port}`}${req.url || '/'}`;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length && !['GET', 'HEAD'].includes(req.method) ? Buffer.concat(chunks) : undefined;

    const webReq = new Request(url, {
      method: req.method,
      headers: req.headers,
      body,
    });
    const webRes = await handleRequest(webReq, env);

    res.statusCode = webRes.status;
    webRes.headers.forEach((value, key) => res.setHeader(key, value));
    const buf = Buffer.from(await webRes.arrayBuffer());
    res.end(buf);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: err?.message || 'Internal Server Error' }));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Vinyl Value Check OAuth Worker listening on http://127.0.0.1:${port}`);
});
