// End-to-end Discogs track lookup & enrichment orchestrator.
// Pure ES module usable both in the MV3 service worker and in Node tests.

import { parseYouTubeTrack } from './parser.js';
import { rankSearchResults, verifyReleaseMatch } from './matcher.js';
import { parsePriceSuggestions, selectPrimaryPrice, isValidPrice } from './pricing.js';

function sanitizeImage(url) {
  if (!url || typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function summarizeCandidate(ranked) {
  const r = ranked.result;
  return {
    releaseId: String(r.id),
    title: r.title || '',
    year: r.year ? String(r.year) : '',
    country: r.country || '',
    label: Array.isArray(r.label) ? r.label[0] || '' : r.label || '',
    catno: r.catno || '',
    formats: Array.isArray(r.format) ? r.format.slice(0, 3) : [],
    thumb: sanitizeImage(r.thumb),
    coverImage: sanitizeImage(r.cover_image) || sanitizeImage(r.thumb),
    want: Number.isFinite(r.community?.want) ? r.community.want : null,
    have: Number.isFinite(r.community?.have) ? r.community.have : null,
    inWantlist: Boolean(r.user_data?.in_wantlist),
    inCollection: Boolean(r.user_data?.in_collection),
    uri: r.uri ? `https://www.discogs.com${r.uri.startsWith('/') ? '' : '/'}${r.uri}` : `https://www.discogs.com/release/${r.id}`,
    score: ranked.score,
    confidence: ranked.confidence,
    reasons: ranked.reasons || [],
  };
}

function releaseSummaryFromFull(release, fallback = {}) {
  const artistNames = (release.artists || [])
    .map((a) => String(a?.name || '').replace(/\s*\(\d+\)\*?$/, '').trim())
    .filter(Boolean);
  const fullTitle = artistNames.length
    ? `${artistNames.join(', ')} - ${release.title || ''}`
    : release.title || fallback.title || '';
  const primaryLabel = (release.labels || [])[0];
  const formats = (release.formats || []).flatMap((f) => [f.name, ...(f.descriptions || [])]).filter(Boolean).slice(0, 4);
  const img = (release.images || []).find((i) => i.type === 'primary') || (release.images || [])[0];

  return {
    releaseId: String(release.id),
    title: fullTitle,
    year: release.year ? String(release.year) : fallback.year || '',
    country: release.country || fallback.country || '',
    label: primaryLabel?.name || fallback.label || '',
    catno: primaryLabel?.catno || fallback.catno || '',
    formats: formats.length ? formats : fallback.formats || [],
    thumb: sanitizeImage(release.thumb) || sanitizeImage(img?.uri150) || fallback.thumb || null,
    coverImage: sanitizeImage(img?.uri) || sanitizeImage(release.thumb) || fallback.coverImage || null,
    want: Number.isFinite(release.community?.want) ? release.community.want : fallback.want ?? null,
    have: Number.isFinite(release.community?.have) ? release.community.have : fallback.have ?? null,
    inWantlist: fallback.inWantlist ?? false,
    inCollection: fallback.inCollection ?? false,
    uri: release.uri || fallback.uri || `https://www.discogs.com/release/${release.id}`,
  };
}

/**
 * Fetch pricing for a single Discogs release ID.
 * Minimizes API calls during feed scans while supporting full enrichment on popover open.
 */
export async function fetchReleasePricing(
  releaseId,
  {
    client,
    currency = 'GBP',
    priceMode = 'lowest',
    hasToken = false,
    detailed = false,
    existingLowest = null,
    existingSuggestions = null,
    existingNumForSale = null,
  } = {},
) {
  let lowestPrice = existingLowest;
  let numForSale = existingNumForSale;
  let suggestions = Array.isArray(existingSuggestions) ? existingSuggestions : null;
  let blockedFromSale = false;

  const wantStats = detailed || priceMode === 'lowest' || !hasToken;
  const wantSuggestions = hasToken && (detailed || priceMode === 'vgplus');

  if (wantStats && !lowestPrice) {
    try {
      const stats = await client.getMarketplaceStats(releaseId, currency);
      blockedFromSale = Boolean(stats?.blocked_from_sale);
      if (Number.isFinite(stats?.num_for_sale)) {
        numForSale = stats.num_for_sale;
      }
      if (stats?.lowest_price && isValidPrice(Number(stats.lowest_price.value))) {
        lowestPrice = {
          value: Math.round(Number(stats.lowest_price.value) * 100) / 100,
          currency: String(stats.lowest_price.currency || currency).toUpperCase(),
        };
      }
    } catch (err) {
      if (err?.status === 429 || err?.status === 401) throw err;
    }
  }

  // If user wants VG+ OR there are no copies currently for sale (and we have a PAT), fetch suggestions
  if ((wantSuggestions || (!lowestPrice && hasToken)) && !suggestions) {
    try {
      const rawSugg = await client.getPriceSuggestions(releaseId);
      suggestions = parsePriceSuggestions(rawSugg);
    } catch (err) {
      if (err?.status === 429 || err?.status === 401) throw err;
      suggestions = [];
    }
  }

  // If VG+ mode returned no suggestions, fall back to lowest marketplace stats
  if (!lowestPrice && (!suggestions || suggestions.length === 0) && !wantStats) {
    try {
      const stats = await client.getMarketplaceStats(releaseId, currency);
      blockedFromSale = Boolean(stats?.blocked_from_sale);
      if (Number.isFinite(stats?.num_for_sale)) numForSale = stats.num_for_sale;
      if (stats?.lowest_price && isValidPrice(Number(stats.lowest_price.value))) {
        lowestPrice = {
          value: Math.round(Number(stats.lowest_price.value) * 100) / 100,
          currency: String(stats.lowest_price.currency || currency).toUpperCase(),
        };
      }
    } catch (err) {
      if (err?.status === 429 || err?.status === 401) throw err;
    }
  }

  return {
    lowestPrice,
    numForSale,
    suggestions: suggestions || [],
    blockedFromSale,
  };
}

/**
 * Look up a YouTube video on Discogs and return its matched release + pricing.
 */
export async function lookupTrack(
  {
    videoId = null,
    title = '',
    channel = '',
    durationSeconds = null,
    descriptionReleaseIds = [],
    descriptionMasterIds = [],
    customQuery = '',
    detailed = false,
  },
  { client, currency = 'GBP', priceMode = 'lowest', hasToken = false } = {},
) {
  const parsed = parseYouTubeTrack(customQuery || title, channel);
  const now = Date.now();

  // 1. Direct Discogs link in video description (Watch page superpower: zero search ambiguity!)
  if (!customQuery && (descriptionReleaseIds?.length || descriptionMasterIds?.length)) {
    let targetReleaseId = descriptionReleaseIds?.[0] || null;
    if (!targetReleaseId && descriptionMasterIds?.length) {
      try {
        const master = await client.getMaster(descriptionMasterIds[0]);
        if (master?.main_release) targetReleaseId = String(master.main_release);
      } catch (err) {
        if (err?.status === 429 || err?.status === 401) throw err;
      }
    }

    if (targetReleaseId) {
      try {
        const release = await client.getRelease(targetReleaseId);
        const summary = releaseSummaryFromFull(release);
        const pricing = await fetchReleasePricing(targetReleaseId, {
          client,
          currency,
          priceMode,
          hasToken,
          detailed: true,
        });
        const primary = selectPrimaryPrice(pricing, priceMode);
        return {
          status: primary ? 'priced' : 'no_price',
          videoId,
          query: customQuery || parsed.cleanedTitle,
          parsed: { artist: parsed.artist, track: parsed.track, catalogCodes: parsed.catalogCodes },
          ...summary,
          ...pricing,
          primaryPrice: primary,
          confidence: 'description_link',
          matchedTrack: '',
          evidence: 'Linked directly in video description',
          candidates: [summary],
          enriched: true,
          currency,
          checkedAt: now,
        };
      } catch (err) {
        if (err?.status === 429 || err?.status === 401) throw err;
      }
    }
  }

  // 2. Search Discogs (try up to 3 queries if earlier ones miss; prioritize Vinyl format, fall back to all formats if empty)
  const queriesToTry = customQuery
    ? [{ q: customQuery.trim() }]
    : parsed.queries.slice(0, 3);

  if (!queriesToTry.length) {
    return {
      status: 'unmatched',
      videoId,
      query: title,
      reason: 'Could not extract a searchable track name from this title.',
      checkedAt: now,
    };
  }

  let rawResults = [];
  let usedQuery = '';

  for (const qObj of queriesToTry) {
    usedQuery = qObj.q || [qObj.artist, qObj.track, qObj.catno].filter(Boolean).join(' ');
    const res = await client.search({ ...qObj, format: 'Vinyl', perPage: 10 });
    if (res?.results?.length) {
      rawResults = rawResults.concat(res.results);
      const rankedSoFar = rankSearchResults(parsed, rawResults);
      if (rankedSoFar[0] && (rankedSoFar[0].confidence === 'high' || rankedSoFar[0].score >= 82)) {
        break;
      }
    }
  }

  // If Vinyl search returned nothing, try once without format=Vinyl (e.g. promo/white label missing format tag)
  if (rawResults.length === 0 && queriesToTry[0]) {
    const res = await client.search({ ...queriesToTry[0], format: '', perPage: 8 });
    if (res?.results?.length) {
      rawResults = res.results;
    }
  }

  const ranked = rankSearchResults(parsed, rawResults);
  if (!ranked.length) {
    return {
      status: 'unmatched',
      videoId,
      query: usedQuery,
      parsed: { artist: parsed.artist, track: parsed.track, catalogCodes: parsed.catalogCodes },
      reason: 'No vinyl releases found on Discogs.',
      checkedAt: now,
    };
  }

  let chosen = ranked[0];
  let verification = null;
  let fullRelease = null;

  // Decide whether we need `/releases/{id}` verification:
  // - Always verify when `detailed` (watch page / user click)
  // - Verify when top candidate is not already a clear `high` title/catno match (e.g. EP/compilation track)
  const needsVerify =
    detailed ||
    chosen.confidence === 'needs_tracklist' ||
    chosen.confidence === 'low' ||
    chosen.score < 76;

  if (needsVerify) {
    // Check top 2 candidates (at most 2 release fetches) to confirm tracklist or exact YouTube videoId
    const toInspect = ranked.slice(0, detailed ? 3 : 2);
    let bestVerified = null;

    for (const cand of toInspect) {
      try {
        const rel = await client.getRelease(cand.result.id);
        const check = verifyReleaseMatch(rel, { parsed, videoId, durationSeconds });
        if (check?.matched) {
          const combinedScore = check.score + (cand.isVinyl ? 8 : -8) + (cand.isUnofficial ? -10 : 0);
          if (!bestVerified || combinedScore > bestVerified.combinedScore) {
            bestVerified = { cand, rel, check, combinedScore };
          }
          if (check.confidence === 'exact_video' || check.score >= 92) break;
        }
      } catch (err) {
        if (err?.status === 429 || err?.status === 401) throw err;
      }
    }

    if (bestVerified) {
      chosen = bestVerified.cand;
      fullRelease = bestVerified.rel;
      verification = bestVerified.check;
    } else if (!customQuery && chosen.score < 56) {
      // Avoid showing false-positive prices on completely unrelated search hits
      return {
        status: 'unmatched',
        videoId,
        query: usedQuery,
        parsed: { artist: parsed.artist, track: parsed.track, catalogCodes: parsed.catalogCodes },
        candidates: ranked.slice(0, 5).map(summarizeCandidate),
        reason: 'Discogs results did not confidently match this track.',
        checkedAt: now,
      };
    }
  }

  const candidateSummaries = ranked.slice(0, 5).map(summarizeCandidate);
  const chosenSummary = fullRelease
    ? releaseSummaryFromFull(fullRelease, summarizeCandidate(chosen))
    : summarizeCandidate(chosen);

  const pricing = await fetchReleasePricing(chosenSummary.releaseId, {
    client,
    currency,
    priceMode,
    hasToken,
    detailed,
    existingNumForSale: Number.isFinite(fullRelease?.num_for_sale) ? fullRelease.num_for_sale : null,
  });

  const primary = selectPrimaryPrice(pricing, priceMode);

  return {
    status: primary ? 'priced' : 'no_price',
    videoId,
    query: usedQuery,
    parsed: { artist: parsed.artist, track: parsed.track, catalogCodes: parsed.catalogCodes },
    ...chosenSummary,
    ...pricing,
    primaryPrice: primary,
    confidence: verification?.confidence || chosen.confidence,
    matchedTrack: verification?.matchedTrack || '',
    evidence: verification?.evidence || (chosen.reasons || []).join(' + ') || 'Discogs vinyl search',
    candidates: candidateSummaries,
    enriched: Boolean(fullRelease && (detailed || pricing.suggestions.length > 0)),
    currency,
    checkedAt: now,
  };
}

/**
 * Enrich an existing cached result (or switch to a specific releaseId from candidates)
 * with full release metadata, marketplace lowest price, and condition price suggestions.
 */
export async function enrichReleaseRecord(
  releaseId,
  { existingRecord = null, client, currency = 'GBP', priceMode = 'lowest', hasToken = false } = {},
) {
  const rel = await client.getRelease(releaseId);
  const fallback =
    existingRecord?.candidates?.find((c) => String(c.releaseId) === String(releaseId)) ||
    (String(existingRecord?.releaseId) === String(releaseId) ? existingRecord : {});
  const summary = releaseSummaryFromFull(rel, fallback);

  const pricing = await fetchReleasePricing(releaseId, {
    client,
    currency,
    priceMode,
    hasToken,
    detailed: true,
    existingNumForSale: Number.isFinite(rel?.num_for_sale) ? rel.num_for_sale : null,
  });

  const primary = selectPrimaryPrice(pricing, priceMode);

  return {
    ...(existingRecord || {}),
    status: primary ? 'priced' : 'no_price',
    ...summary,
    ...pricing,
    primaryPrice: primary,
    enriched: true,
    currency,
    checkedAt: Date.now(),
  };
}
