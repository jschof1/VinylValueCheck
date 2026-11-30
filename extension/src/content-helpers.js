// Shared lightweight helpers for the YouTube content script (isolated content-script world).
(() => {
  const CURRENCY_SYMBOLS = {
    GBP: '£',
    USD: '$',
    EUR: '€',
    JPY: '¥',
    CAD: 'C$',
    AUD: 'A$',
    CHF: 'CHF ',
    SEK: 'kr',
    BRL: 'R$',
    MXN: 'MX$',
    NZD: 'NZ$',
    ZAR: 'R',
  };

  const APPROX_TO_GBP = {
    GBP: 1,
    USD: 0.79,
    EUR: 0.85,
    CAD: 0.57,
    AUD: 0.51,
    CHF: 0.89,
    JPY: 0.0052,
    SEK: 0.075,
    NZD: 0.47,
    BRL: 0.14,
    MXN: 0.04,
    ZAR: 0.044,
  };

  const NON_MUSIC_PATTERNS = [
    /\b(?:podcast|episode|ep\.?\s*#?\d+|interview|documentary|review|unboxing|tutorial|how\s+to|vlog|reaction|reacts\s+to|explained|breakdown|tier\s+list|news|highlights|press\s+conference|gameplay|walkthrough|trailer|teaser|full\s+movie|stand-?up|comedy|q&a|ama|livestream|live\s+stream|recap|debate)\b/i,
    /\b(?:boiler\s+room|hor\s+berlin|hör\s+berlin|lot\s+radio|nts\s+radio|rinse\s+fm|essential\s+mix|dj\s+set|live\s+set|full\s+set|vinyl\s+set|vinyl\s+mix|mixtape|b2b\s+.*set|radio\s+show|\d+\s*(?:hr|hour|min)s?\s+(?:mix|set|playlist))\b/i,
    /^\[(?:deleted|private)\s+video\]$/i,
    /^\?+$/,
  ];

  const MUSIC_CHANNEL_HINTS_RE = /\b(?:topic|records|recordings|music|vinyl|wax|sound|audio|beats|tapes|discs|house|techno|garage|disco|soul|funk|jazz|dub|deep|underground|club|electronic|label|archive|digging|crates|soundsystem|official)\b/i;

  function isValidPrice(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  }

  function currencySymbol(code) {
    const upper = String(code || 'GBP').toUpperCase();
    return CURRENCY_SYMBOLS[upper] ?? `${upper} `;
  }

  function formatDetailedPrice(value, currency = 'GBP') {
    if (!isValidPrice(value)) return '—';
    const upper = String(currency || 'GBP').toUpperCase();
    const sym = currencySymbol(upper);
    if (upper === 'JPY') return `${sym}${Math.round(value).toLocaleString('en-GB')}`;
    return `${sym}${value.toFixed(2)}`;
  }

  function formatCompactPrice(value, currency = 'GBP') {
    if (!isValidPrice(value)) return '—';
    const upper = String(currency || 'GBP').toUpperCase();
    const sym = currencySymbol(upper).trim();
    if (upper === 'JPY') {
      if (value >= 10000) return `${sym}${Math.round(value / 1000)}k`;
      return `${sym}${Math.round(value)}`;
    }
    if (value >= 1000) {
      const k = value / 1000;
      const formatted = k >= 10 ? Math.round(k) : Number(k.toFixed(1));
      return `${sym}${formatted}k`;
    }
    if (value >= 10) return `${sym}${Math.round(value)}`;
    if (value === 0) return `${sym}0`;
    return Number.isInteger(value) ? `${sym}${value}` : `${sym}${value.toFixed(2).replace(/0$/, '')}`;
  }

  function getPriceTier(value, currency = 'GBP') {
    if (!isValidPrice(value)) return 'none';
    const upper = String(currency || 'GBP').toUpperCase();
    const gbp = value * (APPROX_TO_GBP[upper] ?? 0.8);
    if (gbp <= 15) return 'bargain';
    if (gbp <= 45) return 'mid';
    if (gbp <= 120) return 'pricey';
    return 'grail';
  }

  function extractVideoId(href) {
    if (!href || typeof href !== 'string') return null;
    const trimmed = href.trim();
    if (/^[\w-]{11}$/.test(trimmed)) return trimmed;
    try {
      const url = new URL(trimmed, location.origin);
      if (url.pathname === '/watch') {
        const id = url.searchParams.get('v');
        return /^[\w-]{11}$/.test(id || '') ? id : null;
      }
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['shorts', 'embed', 'v', 'live'].includes(parts[0])) {
        return /^[\w-]{11}$/.test(parts[1] || '') ? parts[1] : null;
      }
      if (url.hostname === 'youtu.be' && parts[0]) {
        return /^[\w-]{11}$/.test(parts[0]) ? parts[0] : null;
      }
    } catch {
      return null;
    }
    return null;
  }

  function parseDurationText(text) {
    if (!text || typeof text !== 'string') return null;
    const match = text.trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    return (match[1] ? Number(match[1]) : 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }

  function extractDiscogsLinks(text) {
    if (!text || typeof text !== 'string') return { releaseIds: [], masterIds: [] };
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

  function isLikelyMusic({ title, channel = '', durationSeconds = null, hasDiscogsLink = false, pageType = 'feed' }) {
    if (hasDiscogsLink) return true;
    if (!title || title.trim().length < 3) return false;
    const trimmed = title.trim();
    if (NON_MUSIC_PATTERNS.some((re) => re.test(trimmed))) return false;
    const isEpOrLp = /\b(?:e\.?p\.?|l\.?p\.?|full\s+album|12"|vinyl)\b/i.test(trimmed);
    const maxDuration = isEpOrLp ? 75 * 60 : 22 * 60;
    if (Number.isFinite(durationSeconds) && durationSeconds > 0) {
      if (durationSeconds > maxDuration || durationSeconds < 45) return false;
    }
    if (/\s[-–—]\s*Topic$/i.test(channel)) return true;
    if (/\[[A-Z0-9\s._-]*[A-Z]{2,}[A-Z0-9\s._-]*\d{2,}[A-Z0-9\s._-]*\]/i.test(trimmed)) return true;
    if (pageType === 'playlist') return true;
    if (/\s+by\s+/i.test(trimmed)) return true;
    const sepRe = /(?:\s+(?:-+|–|—)\s*|\s*(?:-+|–|—)\s+|\s+(?:::|~|\/\/)\s+)/;
    if (sepRe.test(trimmed)) {
      const [left, ...rest] = trimmed.split(sepRe);
      const right = rest.join(' ');
      if (left.split(/\s+/).length <= 7 && right.split(/\s+/).length <= 14) return true;
    }
    if (MUSIC_CHANNEL_HINTS_RE.test(channel) && (!durationSeconds || (durationSeconds >= 90 && durationSeconds <= 15 * 60))) {
      return true;
    }
    return false;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function confidenceLabel(conf) {
    switch (conf) {
      case 'exact_video': return 'Exact Video Match';
      case 'description_link': return 'Description Link';
      case 'high': return 'High Match';
      case 'medium': return 'Good Match';
      case 'needs_tracklist':
      case 'low': return 'Possible Match';
      default: return 'Discogs Match';
    }
  }

  window.__VVC_HELPERS__ = {
    isValidPrice,
    currencySymbol,
    formatDetailedPrice,
    formatCompactPrice,
    getPriceTier,
    extractVideoId,
    parseDurationText,
    extractDiscogsLinks,
    isLikelyMusic,
    escapeHtml,
    confidenceLabel,
  };
})();
