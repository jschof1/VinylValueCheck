#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const args = new Set(process.argv.slice(2))
const apply = args.has('--apply')
const tokenStdin = args.has('--token-stdin')
const inputReport = process.argv.find((arg) => arg.startsWith('--input-report='))?.split('=').slice(1).join('=')
const refineReport = args.has('--refine-report')
const trustReport = args.has('--trust-report')
const retryNotFound = args.has('--retry-not-found')
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='))
const limit = limitArg ? Number(limitArg.split('=')[1]) : Infinity
const outputPath = process.argv.find((arg) => arg.startsWith('--output='))?.split('=').slice(1).join('=') ?? 'liked-youtube-discogs-wantlist.tsv'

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

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

const discogsToken = tokenStdin ? (await readStdin()).trim() : process.env.DISCOGS_USER_TOKEN?.trim()
const discogsUsername = process.env.DISCOGS_USERNAME?.trim()

if (!discogsToken && apply) {
  console.error('Missing DISCOGS_USER_TOKEN. Create one at https://www.discogs.com/settings/developers and add it to .env.')
  process.exit(1)
}

if (apply && !discogsUsername) {
  console.error('Missing DISCOGS_USERNAME. Add it to .env before running with --apply.')
  process.exit(1)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function discogsUrl(pathAndQuery) {
  return new URL(pathAndQuery, 'https://api.discogs.com')
}

async function discogsRequest(pathAndQuery, options = {}) {
  const authHeaders = discogsToken ? { Authorization: `Discogs token=${discogsToken}` } : {}
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(discogsUrl(pathAndQuery), {
      ...options,
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        'User-Agent': 'VinylValueCheck/1.0 +https://github.com/jschof1/VinylValueCheck',
        ...options.headers,
      },
    })

    const remaining = Number(response.headers.get('x-discogs-ratelimit-remaining') ?? '60')
    if (response.status === 429 || remaining < 2) {
      await sleep(65_000)
      continue
    }

    const text = await response.text()
    const data = text ? JSON.parse(text) : {}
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
    .replace(/^\s*(premiere|exclusive|free download)\s*:\s*/i, ' ')
    .replace(/\s+\|\s+.*$/g, ' ')
    .replace(/\s+-\s+powered by .+$/gi, ' ')
    .replace(/\s*\/\s*\d{4}\s*\|.*$/g, ' ')
    .replace(/\{[^}]*pitched[^}]*\}/gi, ' ')
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/\([^)]*(official|audio|video|re-upload|vinyl|original|records?|recordings?|label|remaster|hd|hq|mix)[^)]*\)/gi, ' ')
    .replace(/\b(official|audio|video|remastered|remaster|lyrics?)\b/gi, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function normalize(text) {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function terms(text) {
  return normalize(text).split(' ').filter((term) => term.length > 2)
}

function termOverlap(left, right) {
  const leftTerms = new Set(terms(left))
  const rightTerms = new Set(terms(right))
  if (!leftTerms.size || !rightTerms.size) return 0
  const shared = [...leftTerms].filter((term) => rightTerms.has(term)).length
  return shared / Math.max(leftTerms.size, rightTerms.size)
}

function parseArtistTitle(title) {
  const cleaned = cleanTitle(title)
    .replace(/^[A-Z]{1,2}\d?\.\s+/i, '')
    .replace(/^[A-Z]{1,2}\s+-\s+/i, '')
    .replace(/\s+\|\s+.*$/g, '')
    .replace(/\s+-\s+\d{4}\b.*$/g, '')
    .replace(/\s+\b(uk garage|house|techno|vinyl)\b.*$/gi, '')
    .trim()

  const separator = cleaned.match(/\s+(?:-|–|—|~|::)\s+/)
  if (!separator) return null

  const artist = cleaned.slice(0, separator.index).trim()
  const track = cleaned.slice(separator.index + separator[0].length).trim()
  if (!artist || !track) return null
  if (terms(artist).length < 1 || terms(track).length < 1) return null

  return { artist, track }
}

function searchQueries(title) {
  const queries = new Set()
  const cleaned = cleanTitle(title)
  const withoutPosition = cleaned
    .replace(/^[A-Z]{1,2}\d?\.\s+/i, '')
    .replace(/^[A-Z]{1,2}\s+-\s+/i, '')
    .replace(/^[A-Z]{1,2}\d?\s+-\s+/i, '')
    .trim()
  const parsed = parseArtistTitle(title)

  if (withoutPosition) queries.add(withoutPosition)
  if (cleaned) queries.add(cleaned)

  for (const code of catalogCodes(title)) {
    queries.add(code)
    if (parsed) queries.add(`${parsed.artist} ${parsed.track} ${code}`)
  }

  if (parsed) queries.add(`${parsed.artist} ${parsed.track}`)

  return [...queries].filter(Boolean)
}

function catalogCodes(title) {
  const codes = []
  for (const match of title.matchAll(/\[([^\]]{3,24})\]/g)) {
    const value = match[1].trim()
    if (/[a-z]/i.test(value) && /\d/.test(value)) codes.push(value)
  }
  for (const match of title.matchAll(/\b[A-Z]{2,}[A-Z0-9-]*\s?\d{2,}[A-Z0-9-]*\b/g)) {
    const value = match[0].trim()
    if (/[a-z]/i.test(value) && /\d/.test(value)) codes.push(value)
  }
  return codes
}

function normalizeCatalog(text) {
  return normalize(text).replace(/\s+/g, '')
}

function catalogVariants(text) {
  const normalized = normalizeCatalog(text)
  return new Set([
    normalized,
    normalized.replace(/[^a-z0-9]/g, ''),
  ].filter(Boolean))
}

function releaseCatalogCodes(release) {
  return (release.labels ?? [])
    .flatMap((label) => [label.catno, label.name])
    .filter(Boolean)
}

function releaseArtistText(release) {
  return [
    release.title,
    ...(release.artists ?? []).map((artist) => artist.name),
    ...(release.artists_sort ? [release.artists_sort] : []),
  ].filter(Boolean).join(' ')
}

function trackArtistText(track) {
  return [
    track.title,
    ...(track.artists ?? []).map((artist) => artist.name),
    ...(track.extraartists ?? []).map((artist) => artist.name),
  ].filter(Boolean).join(' ')
}

function matchesCatalog(videoTitle, release) {
  const wanted = catalogCodes(videoTitle).map(catalogVariants).filter((codeSet) => [...codeSet].some((code) => code.length >= 4))
  if (!wanted.length) return false
  const actual = releaseCatalogCodes(release).flatMap((code) => [...catalogVariants(code)])
  return wanted.some((codeSet) => actual.some((candidate) => codeSet.has(candidate)))
}

function isTracklistMatch(videoTitle, release) {
  const parsed = parseArtistTitle(videoTitle)
  if (!parsed) return false

  const artistText = releaseArtistText(release)
  const releaseArtistScore = termOverlap(parsed.artist, artistText)
  const releaseTitleScore = termOverlap(parsed.track, release.title ?? '')
  const trackArtistScore = Math.max(0, ...(release.tracklist ?? []).map((track) => termOverlap(parsed.artist, trackArtistText(track))))
  const trackScore = Math.max(0, ...(release.tracklist ?? []).map((track) => termOverlap(parsed.track, trackArtistText(track))))
  const trackTermCount = terms(parsed.track).length

  if (trackTermCount === 1 && normalize(parsed.track).length < 5) return false
  return Math.max(releaseArtistScore, trackArtistScore) >= 0.5 && Math.max(releaseTitleScore, trackScore) >= 0.55
}

function isCatalogTracklistMatch(videoTitle, release) {
  const parsed = parseArtistTitle(videoTitle)
  if (!parsed) return false

  const trackArtistScore = Math.max(0, ...(release.tracklist ?? []).map((track) => termOverlap(parsed.artist, trackArtistText(track))))
  const trackScore = Math.max(0, ...(release.tracklist ?? []).map((track) => termOverlap(parsed.track, trackArtistText(track))))
  return trackArtistScore >= 0.5 && trackScore >= 0.5
}

function isRefinedAutoAddable(item, release) {
  if (!item.releaseId || !release?.id) return false
  if (/^\[(deleted|private) video\]$/i.test(item.title) || item.title === '???') return false
  if (matchesCatalog(item.title, release) && (isTracklistMatch(item.title, release) || isCatalogTracklistMatch(item.title, release) || termOverlap(item.title, release.title ?? '') >= 0.75)) return true
  return isTracklistMatch(item.title, release)
}

function scoreMatch(videoTitle, resultTitle) {
  const video = normalize(cleanTitle(videoTitle))
  const result = normalize(resultTitle)
  if (!video || !result) return 0
  if (result.includes(video) || video.includes(result)) return 1

  return termOverlap(videoTitle, resultTitle)
}

function isAutoAddable(videoTitle, resultTitle, confidence) {
  const parsed = parseArtistTitle(videoTitle)
  if (!parsed || confidence < 0.72) return false
  if (/^unknown( artist)?$/i.test(parsed.artist) && /^unknown|untitled$/i.test(parsed.track)) return false

  const artistScore = termOverlap(parsed.artist, resultTitle)
  const trackScore = termOverlap(parsed.track, resultTitle)
  const trackTermCount = terms(parsed.track).length

  if (trackTermCount === 1 && normalize(parsed.track).length < 5) return false
  return artistScore >= 0.66 && trackScore >= 0.5
}

function parseTsvLine(line) {
  const [index, title, releaseId, releaseTitle, confidence, status, note, url] = line.split('\t')
  return { index, title, releaseId, releaseTitle, confidence: Number(confidence), status, note, url }
}

async function reportItems() {
  const lines = (await readFile(inputReport, 'utf8')).trim().split('\n').slice(1)
  return lines.filter(Boolean).slice(0, limit).map(parseTsvLine)
}

async function likedVideos() {
  const { stdout } = await execFileAsync('yt-dlp', [
    '--cookies-from-browser',
    process.env.YTDLP_BROWSER ?? 'chrome',
    '--flat-playlist',
    '--print',
    '%(playlist_index)s\t%(title)s\t%(url)s',
    'https://www.youtube.com/playlist?list=LL',
  ], { maxBuffer: 1024 * 1024 * 64 })

  return stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .slice(0, limit)
    .map((line) => {
      const [index, title, url] = line.split('\t')
      return { index, title, url }
    })
}

async function findRelease(item) {
  if (/^\[(deleted|private) video\]$/i.test(item.title) || item.title === '???') {
    return { ...item, status: 'skipped', releaseId: '', releaseTitle: '', confidence: 0, note: 'No usable video title' }
  }

  const searchResults = []
  const seenIds = new Set()
  for (const rawQuery of searchQueries(item.title)) {
    const query = encodeURIComponent(rawQuery)
    const search = await discogsRequest(`/database/search?q=${query}&type=release&format=Vinyl&per_page=25`)
    for (const result of search.results ?? []) {
      if (!result.id || seenIds.has(result.id)) continue
      seenIds.add(result.id)
      searchResults.push(result)
    }
    if (searchResults.length >= 25) break
  }

  const candidates = searchResults
    .filter((result) => result.id && result.title)
    .map((result) => ({ ...result, confidence: scoreMatch(item.title, result.title) }))
    .sort((a, b) => b.confidence - a.confidence)

  const hit = candidates[0]
  if (!hit) {
    return { ...item, status: 'not_found', releaseId: '', releaseTitle: '', confidence: 0, note: 'No Discogs vinyl release result' }
  }

  const confident = isAutoAddable(item.title, hit.title, hit.confidence)
  return {
    ...item,
    status: confident ? 'matched' : 'needs_review',
    releaseId: hit.id,
    releaseTitle: hit.title,
    confidence: hit.confidence,
    note: confident ? '' : 'Low-confidence or weak artist/title match; not auto-added',
  }
}

async function addWant(releaseId, youtubeTitle) {
  const body = JSON.stringify({
    notes: `Imported from YouTube liked video: ${youtubeTitle}`.slice(0, 255),
  })
  await discogsRequest(`/users/${encodeURIComponent(discogsUsername)}/wants/${releaseId}`, {
    method: 'PUT',
    body,
  })
}

const releaseCache = new Map()
async function releaseDetails(releaseId) {
  if (!releaseId) return null
  if (!releaseCache.has(releaseId)) {
    releaseCache.set(releaseId, discogsRequest(`/releases/${releaseId}`).catch((error) => ({ error })))
  }
  const release = await releaseCache.get(releaseId)
  if (release?.error) throw release.error
  return release
}

const rows = [['index', 'youtube_title', 'discogs_release_id', 'discogs_release_title', 'confidence', 'status', 'note', 'youtube_url']]
let added = 0
const addedReleaseIds = new Set()

for (const item of inputReport ? await reportItems() : await likedVideos()) {
  const result = inputReport && refineReport
    ? await (async () => {
        if (!item.releaseId || !['matched', 'needs_review'].includes(item.status)) return item
        try {
          const release = await releaseDetails(item.releaseId)
          const refined = isRefinedAutoAddable(item, release)
          return {
            ...item,
            status: refined ? 'matched' : 'needs_review',
            note: refined ? 'Matched against Discogs release details' : item.note || 'Could not verify against release details',
          }
        } catch (error) {
          return {
            ...item,
            status: 'error',
            note: error instanceof Error ? error.message : 'Unknown error',
          }
        }
      })()
    : inputReport && retryNotFound
    ? item.status === 'not_found'
      ? await findRelease(item).catch((error) => ({
          ...item,
          status: 'error',
          releaseId: '',
          releaseTitle: '',
          confidence: 0,
          note: error instanceof Error ? error.message : 'Unknown error',
        }))
      : item
    : inputReport && trustReport
    ? item
    : inputReport
    ? {
        ...item,
        status: isAutoAddable(item.title, item.releaseTitle, item.confidence) ? 'matched' : item.status === 'matched' ? 'needs_review' : item.status,
        note: isAutoAddable(item.title, item.releaseTitle, item.confidence) ? '' : item.note || 'Low-confidence or weak artist/title match; not auto-added',
      }
    : await findRelease(item).catch((error) => ({
        ...item,
        status: 'error',
        releaseId: '',
        releaseTitle: '',
        confidence: 0,
        note: error instanceof Error ? error.message : 'Unknown error',
      }))

  if (apply && result.status === 'matched' && !addedReleaseIds.has(String(result.releaseId))) {
    try {
      await addWant(result.releaseId, result.title)
      addedReleaseIds.add(String(result.releaseId))
      result.status = 'added'
      added += 1
    } catch (error) {
      result.status = 'error'
      result.note = error instanceof Error ? error.message : 'Unknown error'
    }
  }

  rows.push([
    result.index,
    result.title,
    result.releaseId,
    result.releaseTitle,
    result.confidence.toFixed(2),
    result.status,
    result.note,
    result.url,
  ])
  console.log(`${result.index}\t${result.title}\t${result.status}\t${result.releaseId} ${result.releaseTitle}`)
}

const tsv = rows.map((row) => row.map((cell) => String(cell).replace(/\t/g, ' ')).join('\t')).join('\n')
await writeFile(outputPath, `${tsv}\n`, 'utf8')
console.error(`${apply ? `Added ${added} releases. ` : 'Dry run only. '}Wrote ${outputPath}`)
