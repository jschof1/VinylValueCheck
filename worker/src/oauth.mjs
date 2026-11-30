// Pure Web Crypto OAuth 1.0a (RFC 5849) signer for Discogs API.
// Zero dependencies — works identically in Cloudflare Workers and Node 22+.

export function percentEncode(value) {
  return encodeURIComponent(String(value ?? '')).replace(/[!'()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function generateNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacSha1Base64(keyStr, dataStr) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(keyStr),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(dataStr));
  const bytes = new Uint8Array(sig);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Build a signed OAuth 1.0a Authorization header (HMAC-SHA1) for a Discogs API request.
 */
export async function buildOAuthHeader({
  method = 'GET',
  url,
  consumerKey,
  consumerSecret,
  token = '',
  tokenSecret = '',
  callback = '',
  verifier = '',
  timestamp = String(Math.floor(Date.now() / 1000)),
  nonce = generateNonce(),
}) {
  const parsed = new URL(url);
  const baseUrl = `${parsed.origin}${parsed.pathname}`;

  const oauthParams = {
    oauth_consumer_key: consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(timestamp),
    oauth_version: '1.0',
  };
  if (token) oauthParams.oauth_token = token;
  if (callback) oauthParams.oauth_callback = callback;
  if (verifier) oauthParams.oauth_verifier = verifier;

  // Combine URL query parameters and OAuth parameters for signature base string
  const allPairs = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    allPairs.push([percentEncode(k), percentEncode(v)]);
  }
  for (const [k, v] of Object.entries(oauthParams)) {
    allPairs.push([percentEncode(k), percentEncode(v)]);
  }

  allPairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  const paramString = allPairs.map(([k, v]) => `${k}=${v}`).join('&');
  const baseString = `${String(method).toUpperCase()}&${percentEncode(baseUrl)}&${percentEncode(paramString)}`;
  const signingKey = `${percentEncode(consumerSecret)}&${percentEncode(tokenSecret)}`;

  const signature = await hmacSha1Base64(signingKey, baseString);
  oauthParams.oauth_signature = signature;

  const headerParts = Object.entries(oauthParams)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${percentEncode(k)}="${percentEncode(v)}"`);

  return `OAuth ${headerParts.join(', ')}`;
}
