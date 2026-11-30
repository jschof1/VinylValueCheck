// Pure semver comparison and GitHub Releases update checker for unpacked/GitHub installs.
// Chrome Web Store installs receive silent automatic updates from Chrome directly.

export const RELEASES_API_URL = 'https://api.github.com/repos/jschof1/VinylValueCheck/releases/latest';
export const RELEASES_PAGE_URL = 'https://github.com/jschof1/VinylValueCheck/releases/latest';

export function parseSemver(version) {
  const clean = String(version || '').trim().replace(/^v/i, '');
  const parts = clean.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

/**
 * Returns 1 if latest > current, -1 if latest < current, 0 if equal or invalid.
 */
export function compareSemver(latest, current) {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  if (!a || !b) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] > b[i]) return 1;
    if (a[i] < b[i]) return -1;
  }
  return 0;
}

export async function fetchLatestRelease(currentVersion, fetcher = (...args) => globalThis.fetch(...args)) {
  try {
    const res = await fetcher(RELEASES_API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return { ok: false, updateAvailable: false, currentVersion };
    const data = await res.json();
    const latestTag = String(data?.tag_name || '').trim();
    const latestVersion = latestTag.replace(/^v/i, '');
    const zipAsset = (data?.assets || []).find((a) => String(a?.name || '').endsWith('.zip'));
    const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
    return {
      ok: true,
      updateAvailable,
      currentVersion,
      latestVersion,
      releaseUrl: data?.html_url || RELEASES_PAGE_URL,
      downloadUrl: zipAsset?.browser_download_url || data?.html_url || RELEASES_PAGE_URL,
      checkedAt: Date.now(),
    };
  } catch {
    return { ok: false, updateAvailable: false, currentVersion };
  }
}
