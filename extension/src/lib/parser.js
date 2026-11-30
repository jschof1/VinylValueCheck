// Pure YouTube title / metadata parser for Discogs vinyl lookup.
// Distilled from VinylValueCheck wantlist matcher and dj-library/lib/research.py.

const OFFICIAL_VIDEO_RE = /\s*[\(\[]\s*(?:official(?:\s+(?:music|audio|lyric|hd|hq|4k))?\s*(?:video|audio|visualizer|visualiser)?|audio|hd|hq|high\s+quality|re-?upload|vinyl\s+rip|vinyl\s+only|vinyl|full\s+(?:track|version|ep|album)|lyrics?|visuali[sz]er|4k|1080p|720p)\s*[\)\]]/gi;
const BRACKET_MIX_KEYWORDS_RE = /\b(?:mix|remix|rmx|version|ver|edit|dub|vocal|instrumental|inst|rework|refix|vip|bootleg|club|radio|extended|acoustic|live|demo|acappella|acapella|tool|beats|reprise)\b/i;

const NON_MUSIC_PATTERNS = [
  /\b(?:podcast|episode|ep\.?\s*#?\d+|interview|documentary|review|unboxing|tutorial|how\s+to|vlog|reaction|reacts\s+to|explained|breakdown|tier\s+list|news|highlights|press\s+conference|gameplay|walkthrough|trailer|teaser|full\s+movie|stand-?up|comedy|q&a|ama|livestream|live\s+stream|recap|debate)\b/i,
  /\b(?:boiler\s+room|hor\s+berlin|hör\s+berlin|lot\s+radio|nts\s+radio|rinse\s+fm|essential\s+mix|dj\s+set|live\s+set|full\s+set|vinyl\s+set|vinyl\s+mix|mixtape|b2b\s+.*set|radio\s+show|\d+\s*(?:hr|hour|min)s?\s+(?:mix|set|playlist))\b/i,
  /^\[(?:deleted|private)\s+video\]$/i,
  /^\?+$/,
];

const MUSIC_CHANNEL_HINTS_RE = /\b(?:topic|records|recordings|music|vinyl|wax|sound|audio|beats|tapes|discs|house|techno|garage|disco|soul|funk|jazz|dub|deep|underground|club|electronic|label|archive|digging|crates|soundsystem|official)\b/i;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'feat', 'ft', 'featuring', 'pres', 'presents',
  'vs', 'original', 'mix', 'vinyl', 'records', 'recordings', 'official', 'audio', 'video',
]);

/**
 * Extract a valid 11-char YouTube video ID from a URL or raw ID.
 */
export function extractVideoId(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (/^[\w-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed, 'https://www.youtube.com');
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return /^[\w-]{11}$/.test(id || '') ? id : null;
    }
    if (['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(host)) {
      if (url.pathname === '/watch') {
        const id = url.searchParams.get('v');
        return /^[\w-]{11}$/.test(id || '') ? id : null;
      }
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['shorts', 'embed', 'v', 'live'].includes(parts[0])) {
        return /^[\w-]{11}$/.test(parts[1] || '') ? parts[1] : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Extract direct Discogs release or master IDs from a YouTube video description.
 */
export function extractDiscogsLinks(text) {
  if (!text || typeof text !== 'string') {
    return { releaseIds: [], masterIds: [] };
  }
  const releaseIds = [];
  const masterIds = [];
  const seenR = new Set();
  const seenM = new Set();

  for (const m of text.matchAll(/discogs\.com\/(?:[^\s/]+\/)*release\/(\d+)/gi)) {
    if (!seenR.has(m[1])) {
      seenR.add(m[1]);
      releaseIds.push(m[1]);
    }
  }
  for (const m of text.matchAll(/discogs\.com\/(?:[^\s/]+\/)*master\/(\d+)/gi)) {
    if (!seenM.has(m[1])) {
      seenM.add(m[1]);
      masterIds.push(m[1]);
    }
  }
  return { releaseIds, masterIds };
}

/**
 * Parse a YouTube duration badge string ("6:42", "1:04:22") into seconds.
 */
export function parseDurationText(text) {
  if (!text || typeof text !== 'string') return null;
  const cleaned = text.trim();
  const match = cleaned.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Normalize text for fuzzy comparison (lowercase ASCII alphanumeric).
 */
export function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\(\s*(?:original|original mix|original version)\s*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Strip parenthetical/bracketed qualifiers to get the core base title.
 */
export function baseTitle(text) {
  return normalize(String(text || '').replace(/[\(\[][^\)\]]*[\)\]]/g, ' '));
}

/**
 * Meaningful tokens from text (length >= 2, excluding generic noise when alternatives exist).
 */
export function tokenize(text, { dropStopWords = false } = {}) {
  const tokens = normalize(text).split(' ').filter((t) => t.length >= 2);
  if (!dropStopWords) return tokens;
  const filtered = tokens.filter((t) => !STOP_WORDS.has(t));
  return filtered.length ? filtered : tokens;
}

/**
 * Symmetric token overlap score in [0, 1].
 */
export function termOverlap(left, right, options = {}) {
  const a = new Set(tokenize(left, options));
  const b = new Set(tokenize(right, options));
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) {
    if (b.has(t)) shared += 1;
  }
  return shared / Math.max(a.size, b.size);
}

/**
 * Directional containment score: fraction of `needle` tokens found in `haystack`.
 */
export function termCoverage(needle, haystack, options = {}) {
  const a = new Set(tokenize(needle, options));
  const b = new Set(tokenize(haystack, options));
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) {
    if (b.has(t)) shared += 1;
  }
  return shared / a.size;
}

/**
 * Extract likely record label catalog numbers from a YouTube title (e.g. [IRC014], [AHAB 09], CQTR004).
 */
export function extractCatalogCodes(title) {
  if (!title || typeof title !== 'string') return [];
  const codes = new Set();

  // Check bracketed phrases like [AHAB 09], [IRC-014], [Label - CAT001]
  for (const m of title.matchAll(/\[([^\]]{3,32})\]/g)) {
    const inside = m[1].trim();
    if (BRACKET_MIX_KEYWORDS_RE.test(inside)) continue;
    // Skip pure years or resolutions like [1998], [1080p], [HD]
    if (/^(?:19|20)\d{2}$/.test(inside) || /^\d{3,4}p$/i.test(inside) || /^4k$/i.test(inside)) continue;

    // If formatted like "Label - CAT001", extract the catalog part too
    const dashParts = inside.split(/\s+[-–—]\s+/);
    const tail = dashParts[dashParts.length - 1].trim();
    for (const candidate of [tail, inside]) {
      if (
        candidate.length >= 4 &&
        candidate.length <= 18 &&
        /^[A-Z0-9][A-Z0-9\s._-]*$/i.test(candidate) &&
        /[A-Z]{2,}/i.test(candidate) &&
        /\d{2,}/.test(candidate) &&
        !/^(?:19|20)\d{2}$/.test(candidate) &&
        !/\b(?:1080p|720p|480p|320kbps|kbps|rpm|bpm|mp3|wav|flac|ep\d*)\b/i.test(candidate)
      ) {
        codes.add(candidate);
      }
    }
  }

  // Standalone uppercase catalog code at end or after dash (e.g. "- CQTR004" or "WAX012")
  for (const m of title.matchAll(/(?:^|[\s\-–—(\[])([A-Z]{2,8}[- ]?\d{2,6}[A-Z]?)(?=$|[\s\])\-–—])/g)) {
    const val = m[1].trim();
    if (
      val.length >= 4 &&
      !/^(?:19|20)\d{2}$/.test(val) &&
      !/^(?:HD|HQ|LP|EP|CD|DJ|UK|US|NY|LA|FM|AM|TV)\d*$/i.test(val) &&
      !/^\d+P$/i.test(val)
    ) {
      codes.add(val);
    }
  }

  return [...codes];
}

/**
 * Extract a 4-digit release year if present in the title (e.g., (1998), [1994], / 1996).
 */
export function extractYear(title) {
  if (!title || typeof title !== 'string') return null;
  const match = title.match(/(?:[\(\[\/,\-–—]\s*|\b)((?:19[5-9]\d|20[0-2]\d))(?:\s*[\)\]]|\b)/);
  return match ? Number(match[1]) : null;
}

/**
 * Clean YouTube upload noise while keeping meaningful remix/mix qualifiers.
 */
export function cleanTitle(rawTitle) {
  if (!rawTitle || typeof rawTitle !== 'string') return '';
  let t = rawTitle
    .replace(/[“”]/g, '"')
    .replace(/[’]/g, "'")
    .replace(/^\s*(?:premiere|exclusive|free\s+download|out\s+now|new\s+release)\s*[:|\-–—]\s*/i, '')
    .replace(/\s+\|\s+.*$/g, '')
    .replace(/\s+-\s+powered\s+by\s+.+$/gi, '')
    .replace(/\s*\/\s*(?:sound\s+from\s+vinyl|from\s+vinyl|vinyl\s+rip|vinyl\s+only|original\s+vinyl|hq|hd|full\s+track|(?:19|20)\d{2}\b).*$/gi, '')
    .replace(/\{[^}]*(?:pitched|speed|slowed|reverb|vinyl|hq|hd)[^}]*\}/gi, ' ')
    .replace(/\s*\[[A-Za-z0-9_-]{11}\]\s*$/, '')
    .replace(OFFICIAL_VIDEO_RE, ' ');

  // Remove bracketed clutter UNLESS it names a mix/remix/version/edit/dub
  t = t.replace(/\[([^\]]+)\]/g, (full, inside) => {
    return BRACKET_MIX_KEYWORDS_RE.test(inside) ? ` (${inside.trim()})` : ' ';
  });

  // Remove trailing year in parens or bare trailing year
  t = t
    .replace(/\s*\((?:19|20)\d{2}\)\s*$/g, '')
    .replace(/\s*\([^)]*(?:records?|recordings?|music|label|reissue|remaster(?:ed)?|vinyl\s+rip|hq|hd|1080p|720p|4k)[^)]*\)/gi, ' ')
    .replace(/\b(?:official\s+(?:music\s+)?video|official\s+audio|remastered|lyrics?\s+video)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return t;
}

/**
 * Strip track position prefix like "A1. ", "B2 - ", "01) ", "A - ".
 */
export function stripTrackPosition(text) {
  return String(text || '')
    .replace(/^\d{2,3}\.\d{1,2}\s*--\s*/, '')
    .replace(/^(?:[A-Da-d]\d{1,2}|\d{1,2})[.)]\s+/, '')
    .replace(/^[A-Da-d]\d?\s+[-–—]\s+/, '')
    .trim();
}

/**
 * Clean a YouTube channel name (e.g. "Kerri Chandler - Topic" -> "Kerri Chandler").
 */
export function parseTopicChannel(channel) {
  if (!channel || typeof channel !== 'string') return { isTopic: false, artist: '' };
  const trimmed = channel.trim();
  const topicMatch = trimmed.match(/^(.+?)\s*[-–—]\s*Topic$/i);
  if (topicMatch) {
    return { isTopic: true, artist: topicMatch[1].trim() };
  }
  return { isTopic: false, artist: '' };
}

/**
 * Parse a YouTube video title + optional channel into structured artist/track readings and search queries.
 */
export function parseYouTubeTrack(rawTitle, channel = '') {
  const title = String(rawTitle || '').trim();
  const catalogCodes = extractCatalogCodes(title);
  const year = extractYear(title);
  const cleaned = cleanTitle(title);
  const withoutPos = stripTrackPosition(cleaned);
  const topic = parseTopicChannel(channel);

  const readings = [];
  const seenReadings = new Set();
  const addReading = (artist, track) => {
    const a = String(artist || '').replace(/\s+/g, ' ').trim();
    const tr = String(track || '').replace(/\s+/g, ' ').trim();
    if (!tr || normalize(tr).length < 2) return;
    const key = `${normalize(a)}||${normalize(tr)}`;
    if (seenReadings.has(key)) return;
    seenReadings.add(key);
    readings.push({ artist: a, track: tr });
  };

  // Strip trailing year or bare genre tags after a dash
  const splitBase = withoutPos
    .replace(/\s+[-–—]\s+(?:19|20)\d{2}\b.*$/, '')
    .replace(/\s+[-–—]\s+(?:uk\s+garage|deep\s+house|tech\s+house|house|techno|vinyl|electro|disco|breaks|ambient|jungle|dnb|drum\s+and\s+bass)\s*$/i, '')
    .trim();

  // Try splitting on standard separators: " - ", " -", "- ", " – ", " — ", " :: ", " ~ ", " // "
  const parts = splitBase
    .split(/(?:\s+(?:-+|–|—)\s*|\s*(?:-+|–|—)\s+|\s+(?:::|~|\/\/)\s+)/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length >= 2) {
    let tail = parts.slice(1);
    // Drop trailing catalog code segment if present (e.g. "Alejo - Base One - CQTR004")
    if (tail.length > 1 && /^[A-Z]{1,10}[- ]?\d{2,8}[A-Z]?$/i.test(tail[tail.length - 1])) {
      tail = tail.slice(0, -1);
    }
    // Drop trailing year segment
    if (tail.length > 1 && /^(?:19|20)\d{2}$/.test(tail[tail.length - 1])) {
      tail = tail.slice(0, -1);
    }
    const artist = parts[0];
    const track = tail.join(' - ');
    addReading(artist, track);

    // Sometimes uploaders put "Label - Artist - Track"
    if (tail.length >= 2) {
      addReading(tail[0], tail.slice(1).join(' - '));
    }

    // Sometimes track title has quotes like Artist "Track" or vice versa
    if (topic.isTopic && topic.artist) {
      addReading(topic.artist, track);
    }
  } else {
    // Check quoted track pattern: Artist "Track Name" or Artist 'Track Name'
    const quoted = splitBase.match(/^([^"']+?)\s+["']([^"']{2,})["'](.*)$/);
    // Check "Track Name by Artist" pattern (e.g. "October (Love Song) by Chris & Cosey")
    const byMatch = !quoted && splitBase.match(/^(.{2,}?)\s+by\s+(.{2,})$/i);
    if (quoted) {
      addReading(quoted[1], `${quoted[2]}${quoted[3] || ''}`);
    } else if (byMatch && byMatch[2].split(/\s+/).length <= 6) {
      addReading(byMatch[2], byMatch[1]);
    } else if (topic.isTopic && topic.artist) {
      addReading(topic.artist, splitBase);
    } else {
      // Fallback: check colon separator "Artist: Track"
      const colonParts = splitBase.split(/\s*:\s+/);
      if (colonParts.length === 2 && colonParts[0].length <= 45) {
        addReading(colonParts[0], colonParts[1]);
      } else {
        addReading('', splitBase);
      }
    }
  }

  // Also keep full cleaned string as a fallback reading if different
  if (withoutPos && readings.length === 0) {
    addReading(topic.artist || '', withoutPos);
  }

  const primary = readings[0] || { artist: topic.artist || '', track: withoutPos || title };

  // Build ordered Discogs search queries (most specific & clean first)
  const queries = [];
  const seenQueries = new Set();
  const addQuery = (q, params = {}) => {
    const cleanQ = String(q || '').replace(/\s+/g, ' ').trim();
    const key = JSON.stringify({ q: cleanQ.toLowerCase(), ...params });
    if (seenQueries.has(key)) return;
    if (!cleanQ && !params.catno && !params.artist && !params.track) return;
    seenQueries.add(key);
    queries.push({ q: cleanQ, ...params });
  };

  // 1. Primary artist + clean track (without long parentheticals if artist exists)
  if (primary.artist && primary.track) {
    const shortTrack = primary.track
      .replace(/\s*\([^)]*\)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const beforeSlash = shortTrack.includes(' / ') ? shortTrack.split(' / ')[0].trim() : '';
    // If we have a catalog code, try exact catno first, then immediately fall back to clean artist + track
    if (catalogCodes.length > 0) {
      addQuery('', { catno: catalogCodes[0] });
    }
    addQuery(`${primary.artist} ${beforeSlash || shortTrack || primary.track}`);
    if (beforeSlash && normalize(beforeSlash) !== normalize(shortTrack)) {
      addQuery(`${primary.artist} ${shortTrack}`);
    }
    if (shortTrack && normalize(shortTrack) !== normalize(primary.track)) {
      addQuery(`${primary.artist} ${primary.track}`);
    }
    addQuery('', { artist: primary.artist, track: beforeSlash || shortTrack || primary.track });
  } else {
    if (catalogCodes.length > 0) {
      addQuery('', { catno: catalogCodes[0] });
    }
    if (withoutPos) addQuery(withoutPos);
  }

  // Secondary reading (e.g. "Label - Artist - Track")
  if (readings.length > 1) {
    const sec = readings[1];
    if (sec.artist && sec.track) {
      addQuery(`${sec.artist} ${sec.track}`);
    }
  }

  return {
    rawTitle: title,
    channel: String(channel || '').trim(),
    cleanedTitle: withoutPos || cleaned || title,
    artist: primary.artist,
    track: primary.track,
    readings,
    catalogCodes,
    year,
    isTopicChannel: topic.isTopic,
    queries,
  };
}

/**
 * Heuristic to decide whether a YouTube video looks like an individual music track
 * suitable for automatic Discogs pricing (avoids burning API quota on podcasts/vlogs/sets).
 */
export function isLikelyMusicTrack({ title, channel = '', durationSeconds = null, hasDiscogsLink = false, pageType = 'feed' }) {
  if (hasDiscogsLink) return true;
  if (!title || typeof title !== 'string') return false;
  const trimmed = title.trim();
  if (trimmed.length < 3) return false;

  // Reject obvious non-music videos & long DJ sets/mixes
  if (NON_MUSIC_PATTERNS.some((re) => re.test(trimmed))) return false;

  // Allow full EP/LP vinyl uploads (up to 75 min) when title explicitly signals an EP/LP/Album, otherwise cap at 22 min
  const isEpOrLp = /\b(?:e\.?p\.?|l\.?p\.?|full\s+album|12"|vinyl)\b/i.test(trimmed);
  const maxDuration = isEpOrLp ? 75 * 60 : 22 * 60;
  if (Number.isFinite(durationSeconds) && durationSeconds > 0) {
    if (durationSeconds > maxDuration || durationSeconds < 45) return false;
  }

  const parsed = parseYouTubeTrack(trimmed, channel);

  // Strong positive signals
  if (parsed.isTopicChannel) return true;
  if (parsed.catalogCodes.length > 0) return true;
  if (pageType === 'playlist' && (parsed.artist || trimmed.includes('-'))) return true;

  // Has clear "Artist - Track" structure with sensible lengths
  if (parsed.artist && parsed.track) {
    const artistWords = parsed.artist.split(/\s+/).length;
    const trackWords = parsed.track.split(/\s+/).length;
    if (artistWords <= 7 && trackWords <= 12) return true;
  }

  // Channel name strongly suggests music/vinyl AND duration is track-length
  if (MUSIC_CHANNEL_HINTS_RE.test(channel) && (!durationSeconds || (durationSeconds >= 90 && durationSeconds <= 15 * 60))) {
    return true;
  }

  // Mix/remix keyword in title
  if (BRACKET_MIX_KEYWORDS_RE.test(trimmed) && /\s[-–—]\s/.test(trimmed)) {
    return true;
  }

  return false;
}
