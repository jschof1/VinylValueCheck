// Discogs price normalization, currency formatting, and circular badge tier styling.

export const CURRENCY_SYMBOLS = {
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

// Approximate conversion rates to GBP solely for consistent color-tier banding across currencies.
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

export const CONDITION_ORDER = [
  { key: 'Mint (M)', short: 'M', label: 'Mint' },
  { key: 'Near Mint (NM or M-)', short: 'NM', label: 'Near Mint' },
  { key: 'Very Good Plus (VG+)', short: 'VG+', label: 'Very Good+' },
  { key: 'Very Good (VG)', short: 'VG', label: 'Very Good' },
  { key: 'Good Plus (G+)', short: 'G+', label: 'Good+' },
  { key: 'Good (G)', short: 'G', label: 'Good' },
  { key: 'Fair (F)', short: 'F', label: 'Fair' },
  { key: 'Poor (P)', short: 'P', label: 'Poor' },
];

export function currencySymbol(code) {
  const upper = String(code || 'GBP').toUpperCase();
  return CURRENCY_SYMBOLS[upper] ?? `${upper} `;
}

export function isValidPrice(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Format full detailed price for popovers (e.g. "£51.68", "¥2,400").
 */
export function formatDetailedPrice(value, currency = 'GBP') {
  if (!isValidPrice(value)) return '—';
  const upper = String(currency || 'GBP').toUpperCase();
  const sym = currencySymbol(upper);
  if (upper === 'JPY') {
    return `${sym}${Math.round(value).toLocaleString('en-GB')}`;
  }
  return `${sym}${value.toFixed(2)}`;
}

/**
 * Format compact price for the circular vinyl badge overlay (e.g. "£4.50", "£52", "£180", "£1.2k").
 */
export function formatCompactPrice(value, currency = 'GBP') {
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
  if (value >= 10) {
    return `${sym}${Math.round(value)}`;
  }
  if (value === 0) return `${sym}0`;
  // Under 10: show clean 1-2 decimals unless whole number
  return Number.isInteger(value) ? `${sym}${value}` : `${sym}${value.toFixed(2).replace(/0$/, '')}`;
}

/**
 * Classify a price into a visual crate-digging tier.
 */
export function getPriceTier(value, currency = 'GBP') {
  if (!isValidPrice(value)) return 'none';
  const upper = String(currency || 'GBP').toUpperCase();
  const gbp = value * (APPROX_TO_GBP[upper] ?? 0.8);
  if (gbp <= 15) return 'bargain';
  if (gbp <= 45) return 'mid';
  if (gbp <= 120) return 'pricey';
  return 'grail';
}

/**
 * Normalize Discogs `/marketplace/price_suggestions/{id}` response into a clean array.
 */
export function parsePriceSuggestions(raw) {
  if (!raw || typeof raw !== 'object') return [];
  const rows = [];
  for (const spec of CONDITION_ORDER) {
    const entry = raw[spec.key];
    if (!entry || !isValidPrice(Number(entry.value))) continue;
    rows.push({
      key: spec.key,
      short: spec.short,
      label: spec.label,
      value: Math.round(Number(entry.value) * 100) / 100,
      currency: String(entry.currency || 'GBP').toUpperCase(),
    });
  }
  return rows;
}

/**
 * Pick the primary price to render inside the circular badge given user preference
 * ('lowest' or 'vgplus'), gracefully falling back to whichever price is available.
 */
export function selectPrimaryPrice(record, priceMode = 'lowest') {
  const lowest =
    record?.lowestPrice && isValidPrice(record.lowestPrice.value)
      ? {
          value: record.lowestPrice.value,
          currency: record.lowestPrice.currency || 'GBP',
          kind: 'lowest',
          label: 'Lowest for sale',
        }
      : null;

  const vgPlusEntry = Array.isArray(record?.suggestions)
    ? record.suggestions.find((s) => s.short === 'VG+')
    : null;
  const vgPlus =
    vgPlusEntry && isValidPrice(vgPlusEntry.value)
      ? {
          value: vgPlusEntry.value,
          currency: vgPlusEntry.currency || 'GBP',
          kind: 'vgplus',
          label: 'VG+ suggested',
        }
      : null;

  if (priceMode === 'vgplus') {
    return vgPlus || lowest || null;
  }
  return lowest || vgPlus || null;
}
