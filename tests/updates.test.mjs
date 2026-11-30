import test from 'node:test';
import assert from 'node:assert/strict';

import { compareSemver, fetchLatestRelease, parseSemver } from '../extension/src/lib/updates.js';

test('parseSemver and compareSemver handle v-prefixed and plain semantic versions', () => {
  assert.deepEqual(parseSemver('v2.3.0'), [2, 3, 0]);
  assert.deepEqual(parseSemver('2.2.1'), [2, 2, 1]);
  assert.equal(compareSemver('2.3.0', '2.2.0'), 1);
  assert.equal(compareSemver('v2.3.0', '2.3.0'), 0);
  assert.equal(compareSemver('2.1.9', '2.3.0'), -1);
  assert.equal(compareSemver('3.0.0', '2.9.9'), 1);
  assert.equal(compareSemver('invalid', '2.3.0'), 0);
});

test('fetchLatestRelease detects newer GitHub release and extracts ZIP download URL', async () => {
  const res = await fetchLatestRelease('2.2.0', async () => ({
    ok: true,
    json: async () => ({
      tag_name: 'v2.3.0',
      html_url: 'https://github.com/jschof1/VinylValueCheck/releases/tag/v2.3.0',
      assets: [
        {
          name: 'vinyl-value-check-extension-v2.3.0.zip',
          browser_download_url: 'https://github.com/jschof1/VinylValueCheck/releases/download/v2.3.0/vinyl-value-check-extension-v2.3.0.zip',
        },
      ],
    }),
  }));

  assert.equal(res.ok, true);
  assert.equal(res.updateAvailable, true);
  assert.equal(res.latestVersion, '2.3.0');
  assert.ok(res.downloadUrl.endsWith('.zip'));

  const same = await fetchLatestRelease('2.3.0', async () => ({
    ok: true,
    json: async () => ({ tag_name: 'v2.3.0', html_url: 'https://example.com', assets: [] }),
  }));
  assert.equal(same.updateAvailable, false);
});
