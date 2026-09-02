#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const playlistUrl = process.argv[2]
const outputPath = process.argv[3] ?? 'playlist-prices.tsv'

if (!playlistUrl) {
  console.error('Usage: node scripts/price-playlist.mjs <youtube-playlist-url> [output.tsv]')
  process.exit(1)
}

function loadEnv(text) {
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (!match) continue
    const [, key, rawValue] = match
    const value = rawValue.replace(/^['"]|['"]$/g, '').trim()
    if (!process.env[key]) process.env[key] = value
  }
}

try {
  loadEnv(await readFile('.env', 'utf8'))
} catch {
  // Environment variables may already be set by the caller.
}

const apiKey = process.env.VITE_KEY?.trim()
const apiSecret = process.env.VITE_SECRET?.trim()

if (!apiKey || !apiSecret) {
  console.error('Missing VITE_KEY/VITE_SECRET. Add them to .env or export them before running.')
  process.exit(1)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function discogsUrl(pathAndQuery) {
  const url = new URL(pathAndQuery, 'https://api.discogs.com')
  url.searchParams.set('key', apiKey)
  url.searchParams.set('secret', apiSecret)
  return url
}

async function discogsGet(pathAndQuery) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(discogsUrl(pathAndQuery), {
      headers: { 'User-Agent': 'VinylValueCheck/1.0 +https://github.com/jschof1/VinylValueCheck' },
    })
    const remaining = Number(response.headers.get('x-discogs-ratelimit-remaining') ?? '60')
    if (response.status === 429 || remaining < 2) {
      await sleep(65_000)
      continue
    }
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.message ?? `Discogs HTTP ${response.status}`)
    }
    await sleep(1100)
    return data
  }
  throw new Error('Discogs rate limit did not clear')
}

function cleanTitle(title) {
  return title
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/\([^)]*(official audio|re-upload|vinyl|original|records?|recordings?|label|remaster|hd)[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

async function playlistItems() {
  const { stdout } = await execFileAsync('yt-dlp', [
    '--flat-playlist',
    '--print',
    '%(playlist_index)s\t%(title)s\t%(url)s',
    playlistUrl,
  ], { maxBuffer: 1024 * 1024 * 8 })

  return stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [index, title, url] = line.split('\t')
      return { index, title, url }
    })
}

async function priceItem(item) {
  if (/^\[(deleted|private) video\]$/i.test(item.title) || item.title === '???') {
    return { ...item, status: 'skipped', result: '', price: '', note: 'No usable video title' }
  }

  const search = await discogsGet(`/database/search?q=${encodeURIComponent(cleanTitle(item.title))}&type=release&per_page=5`)
  const hit = search.results?.find((result) => result.id) ?? null
  if (!hit) {
    return { ...item, status: 'not_found', result: '', price: '', note: 'No Discogs release result' }
  }

  const release = await discogsGet(`/releases/${hit.id}`)
  const price = release.lowest_price == null ? '' : String(release.lowest_price)
  return {
    ...item,
    status: price ? 'priced' : 'no_price',
    result: `${hit.id} ${hit.title ?? ''}`.trim(),
    price,
    note: price ? '' : 'Discogs has no current lowest_price',
  }
}

const rows = [['index', 'youtube_title', 'discogs_result', 'lowest_price_usd', 'status', 'note', 'youtube_url']]
for (const item of await playlistItems()) {
  const result = await priceItem(item).catch((error) => ({
    ...item,
    status: 'error',
    result: '',
    price: '',
    note: error instanceof Error ? error.message : 'Unknown error',
  }))
  rows.push([result.index, result.title, result.result, result.price, result.status, result.note, result.url])
  console.log(`${result.index}\t${result.title}\t${result.price || result.status}\t${result.result}`)
}

const tsv = rows.map((row) => row.map((cell) => String(cell).replace(/\t/g, ' ')).join('\t')).join('\n')
await writeFile(outputPath, `${tsv}\n`, 'utf8')
console.error(`Wrote ${outputPath}`)
