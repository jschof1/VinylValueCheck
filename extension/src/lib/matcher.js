// Discogs candidate scoring and release/tracklist verification.
// Combines logic from dj-library/lib/research.py and VinylValueCheck wantlist matcher.

import {
  baseTitle,
  extractVideoId,
  normalize,
  parseDurationText,
  termCoverage,
  termOverlap,
  tokenize,
} from './parser.js';

function normalizeCatno(text) {
  return normalize(text).replace(/\s+/g, '');
}

function splitDiscogsTitle(fullTitle) {
  const str = String(fullTitle || '');
  const idx = str.indexOf(' - ');
  if (idx < 0) return { artist: '', title: str.trim() };
  return {
    artist: str.slice(0, idx).replace(/\s*\(\d+\)\*?/g, '').trim(),
    title: str.slice(idx + 3).trim(),
  };
}

function isUnofficialFormat(formats) {
  const flat = Array.isArray(formats)
    ? formats
        .map((f) => (typeof f === 'string' ? f : [f?.name, ...(f?.descriptions || []), f?.text].filter(Boolean).join(' ')))
        .join(' ')
    : String(formats || '');
  return /\b(?:unofficial|bootleg|counterfeit|promo\s+cdr)\b/i.test(flat);
}

function isVinylFormat(formats) {
  const flat = Array.isArray(formats)
    ? formats
        .map((f) => (typeof f === 'string' ? f : [f?.name, ...(f?.descriptions || [])].filter(Boolean).join(' ')))
        .join(' ')
    : String(formats || '');
  return /\b(?:vinyl|12"|7"|10"|lp|lathe\s+cut|flexi-disc|acetate)\b/i.test(flat);
}

/**
 * Check if any catalog code extracted from the YouTube title matches a candidate's catno/labels.
 */
export function matchesCatalogCode(catalogCodes, candidateCatnos) {
  if (!catalogCodes?.length || !candidateCatnos?.length) return false;
  const wanted = new Set(catalogCodes.map(normalizeCatno).filter((c) => c.length >= 4));
  if (!wanted.size) return false;
  for (const raw of candidateCatnos) {
    const norm = normalizeCatno(raw);
    if (norm.length < 4) continue;
    if (wanted.has(norm)) return true;
    for (const w of wanted) {
      if (norm.includes(w) || w.includes(norm)) return true;
    }
  }
  return false;
}

/**
 * Score a Discogs `/database/search` result against a parsed YouTube track.
 * Returns { score, confidence, reasons, catnoMatch, isVinyl, isUnofficial }.
 */
export function scoreSearchResult(parsed, result) {
  if (!result?.id || !result?.title) {
    return { score: 0, confidence: 'none', reasons: [], catnoMatch: false, isVinyl: false, isUnofficial: false };
  }

  const reasons = [];
  const { artist: resArtist, title: resTitle } = splitDiscogsTitle(result.title);
  const fullResultText = `${resArtist} ${resTitle}`;

  const catnos = [
    result.catno,
    ...(Array.isArray(result.label) ? result.label : []),
  ].filter(Boolean);
  const catnoMatch = matchesCatalogCode(parsed.catalogCodes, catnos);

  const isVinyl = isVinylFormat(result.format || result.formats);
  const isUnofficial = isUnofficialFormat(result.format || result.formats);

  let bestTextScore = 0;
  let bestArtistScore = 0;
  let bestTrackScore = 0;

  for (const reading of parsed.readings || []) {
    const aCov = reading.artist
      ? Math.max(
          termCoverage(reading.artist, resArtist, { dropStopWords: true }),
          termCoverage(reading.artist, fullResultText, { dropStopWords: true }) * 0.92,
        )
      : 0;
    const tCov = reading.track
      ? Math.max(
          termCoverage(reading.track, resTitle, { dropStopWords: true }),
          termCoverage(baseTitle(reading.track), baseTitle(resTitle), { dropStopWords: true }),
          termCoverage(reading.track, fullResultText, { dropStopWords: true }) * 0.9,
        )
      : 0;
    const fullOverlap = termOverlap(
      `${reading.artist} ${reading.track}`.trim(),
      fullResultText,
      { dropStopWords: true },
    );

    const normVideo = normalize(`${reading.artist} ${reading.track}`);
    const normRes = normalize(fullResultText);
    const exactSubstring =
      normVideo.length >= 6 && (normRes.includes(normVideo) || normVideo.includes(normRes)) ? 1 : 0;

    const combined = reading.artist
      ? aCov * 0.48 + tCov * 0.42 + Math.max(fullOverlap, exactSubstring) * 0.1
      : Math.max(tCov * 0.85, fullOverlap, exactSubstring * 0.95);

    if (combined > bestTextScore) {
      bestTextScore = combined;
      bestArtistScore = aCov;
      bestTrackScore = tCov;
    }
  }

  let score = bestTextScore * 100;

  if (catnoMatch) {
    score += 38;
    reasons.push('catalog match');
  }
  if (bestArtistScore >= 0.8) reasons.push('artist match');
  if (bestTrackScore >= 0.75) reasons.push('title match');

  if (parsed.year && result.year && Number(result.year) === parsed.year) {
    score += 6;
    reasons.push('year match');
  }

  if (isVinyl) {
    score += 10;
  } else {
    score -= 14;
  }

  if (isUnofficial) {
    score -= 12;
  }

  // Slight tie-breaker toward established pressings with community activity
  const communityCount = (result.community?.have || 0) + (result.community?.want || 0);
  if (communityCount > 0) {
    score += Math.min(6, Math.log10(communityCount + 1) * 2);
  }

  // Determine confidence band from search metadata alone
  let confidence = 'low';
  if (catnoMatch && (bestArtistScore >= 0.5 || bestTrackScore >= 0.5 || bestTextScore >= 0.5)) {
    confidence = 'high';
  } else if (parsed.artist && bestArtistScore >= 0.8 && bestTrackScore >= 0.75) {
    confidence = 'high';
  } else if (parsed.artist && bestArtistScore >= 0.65 && bestTrackScore >= 0.5) {
    confidence = 'medium';
  } else if (!parsed.artist && bestTextScore >= 0.82) {
    confidence = 'medium';
  } else if (bestArtistScore >= 0.75 && bestTrackScore < 0.5) {
    // Artist matches strongly, track might be on an EP / album / B-side!
    confidence = 'needs_tracklist';
  }

  return {
    score: Math.round(score * 10) / 10,
    confidence,
    bestArtistScore,
    bestTrackScore,
    catnoMatch,
    isVinyl,
    isUnofficial,
    reasons,
  };
}

/**
 * Rank Discogs search results and pick the best candidates.
 */
export function rankSearchResults(parsed, results = []) {
  const deduped = [];
  const seen = new Set();
  for (const r of results) {
    if (!r?.id || seen.has(r.id)) continue;
    seen.add(r.id);
    const evalResult = scoreSearchResult(parsed, r);
    deduped.push({ result: r, ...evalResult });
  }
  deduped.sort((a, b) => b.score - a.score);
  return deduped;
}

/**
 * Collect normalized artist names for a release + specific track entry.
 */
function collectArtistNames(release, track) {
  const names = new Set();
  const list = [
    ...(track?.artists || []),
    ...(release?.artists || []),
    ...((track?.extraartists || []).filter((e) => /^feat/i.test(e.role || ''))),
  ];
  for (const entry of list) {
    for (const raw of [entry?.name, entry?.anv]) {
      if (!raw) continue;
      const cleaned = String(raw).replace(/\s*\(\d+\)\*?$/, '');
      const n = normalize(cleaned);
      if (n) names.add(n);
    }
  }
  if (release?.artists_sort) {
    const n = normalize(String(release.artists_sort).replace(/\s*\(\d+\)\*?$/, ''));
    if (n) names.add(n);
  }
  return names;
}

function artistMatchesSet(wantedArtist, nameSet) {
  if (!wantedArtist) return false;
  const full = normalize(wantedArtist);
  if (!full) return false;
  if (nameSet.has(full)) return true;

  // Check if any name in set shares high token coverage
  for (const name of nameSet) {
    if (name.includes(full) || full.includes(name)) return true;
    if (termOverlap(full, name, { dropStopWords: true }) >= 0.65) return true;
    if (termCoverage(full, name, { dropStopWords: true }) >= 0.8) return true;
  }

  // Handle multi-artist strings ("Artist A & Artist B")
  const members = wantedArtist
    .split(/\s*(?:,|&|\band\b|\bfeat\.?\b|\bft\.?\b|\bvs\.?\b|\/|\+)\s*/i)
    .map(normalize)
    .filter((m) => m.length >= 2);
  if (members.length > 1) {
    const matchedMembers = members.filter((m) =>
      [...nameSet].some((n) => n === m || n.includes(m) || m.includes(n)),
    );
    if (matchedMembers.length >= Math.ceil(members.length * 0.5)) return true;
  }
  return false;
}

/**
 * Verify a full Discogs `/releases/{id}` object against the YouTube video.
 * Checks:
 *  1) Exact YouTube videoId in `release.videos` (highest certainty!)
 *  2) Tracklist match (artist + track title + optional ±12s duration check)
 *  3) Release title / catalog number fallback
 */
export function verifyReleaseMatch(release, { parsed, videoId = null, durationSeconds = null }) {
  if (!release?.id) return null;

  // 1. Exact YouTube video link embedded on Discogs release!
  if (videoId && Array.isArray(release.videos)) {
    const linked = release.videos.find((v) => extractVideoId(v?.uri) === videoId);
    if (linked) {
      return {
        matched: true,
        confidence: 'exact_video',
        score: 100,
        matchedTrack: linked.title || release.title || '',
        evidence: 'Exact YouTube video linked on Discogs release',
      };
    }
  }

  const releaseCatnos = (release.labels || []).flatMap((l) => [l?.catno, l?.name]).filter(Boolean);
  const catnoMatch = matchesCatalogCode(parsed?.catalogCodes, releaseCatnos);

  let best = null;
  const tracklist = Array.isArray(release.tracklist) ? release.tracklist : [];

  for (const reading of parsed?.readings || []) {
    const wantFull = normalize(reading.track);
    const wantBase = baseTitle(reading.track);
    if (!wantBase) continue;

    for (const track of tracklist) {
      if (track.type_ && track.type_ !== 'track') continue;
      const trackTitle = track.title || '';
      const gotFull = normalize(trackTitle);
      const gotBase = baseTitle(trackTitle);
      if (!gotBase) continue;

      const exactTitle = gotFull === wantFull;
      const baseTitleMatch = gotBase === wantBase;
      const partialTitle =
        !exactTitle &&
        !baseTitleMatch &&
        (termCoverage(wantBase, gotBase, { dropStopWords: true }) >= 0.8 ||
          (wantFull.length >= 5 && gotFull.includes(wantFull)) ||
          (gotFull.length >= 5 && wantFull.includes(gotFull)));

      if (!exactTitle && !baseTitleMatch && !partialTitle) continue;

      const names = collectArtistNames(release, track);
      const artistOk = reading.artist ? artistMatchesSet(reading.artist, names) : false;

      const trackDur = parseDurationText(track.duration || '');
      const durOk =
        trackDur !== null &&
        Number.isFinite(durationSeconds) &&
        durationSeconds > 0 &&
        Math.abs(trackDur - durationSeconds) <= 12;

      let score = 0;
      let confidence = 'low';

      if (artistOk && exactTitle && durOk) {
        score = 96;
        confidence = 'high';
      } else if (artistOk && (exactTitle || baseTitleMatch)) {
        score = durOk ? 92 : 84;
        confidence = durOk || exactTitle ? 'high' : 'medium';
      } else if (artistOk && partialTitle) {
        score = durOk ? 80 : 72;
        confidence = 'medium';
      } else if (!reading.artist && (exactTitle || baseTitleMatch) && (catnoMatch || durOk)) {
        score = 82;
        confidence = 'high';
      } else if (catnoMatch && (exactTitle || baseTitleMatch || partialTitle)) {
        score = 86;
        confidence = 'high';
      } else if (exactTitle || baseTitleMatch) {
        score = 52;
        confidence = 'low';
      } else {
        score = 40;
        confidence = 'low';
      }

      if (catnoMatch) score = Math.min(98, score + 8);

      const pos = track.position ? `${track.position} ` : '';
      const durTag = track.duration ? ` (${track.duration})` : '';
      const matchedTrack = `${pos}${trackTitle}${durTag}`.trim();

      if (!best || score > best.score) {
        best = {
          matched: score >= 50,
          confidence,
          score,
          matchedTrack,
          evidence: [
            artistOk ? 'artist' : null,
            exactTitle ? 'exact track' : baseTitleMatch ? 'track' : 'partial track',
            durOk ? 'duration' : null,
            catnoMatch ? 'catno' : null,
          ]
            .filter(Boolean)
            .join(' + '),
        };
      }
    }
  }

  if (best && best.matched) return best;

  // Fallback: release-level title + artist or catalog match (e.g. single whose tracklist has slight spelling diff)
  const releaseArtists = collectArtistNames(release, null);
  for (const reading of parsed?.readings || []) {
    const artistOk = reading.artist ? artistMatchesSet(reading.artist, releaseArtists) : false;
    const titleCov = termCoverage(reading.track, release.title || '', { dropStopWords: true });
    const titleTokens = tokenize(reading.track, { dropStopWords: true });
    if (catnoMatch && (artistOk || titleCov >= 0.5)) {
      return {
        matched: true,
        confidence: 'high',
        score: 85,
        matchedTrack: release.title || '',
        evidence: 'catalog + release title',
      };
    }
    if (artistOk && titleCov >= 0.7 && titleTokens.length >= 1) {
      return {
        matched: true,
        confidence: 'medium',
        score: 74,
        matchedTrack: release.title || '',
        evidence: 'artist + release title',
      };
    }
  }

  return best || { matched: false, confidence: 'none', score: 0, matchedTrack: '', evidence: 'no tracklist match' };
}
