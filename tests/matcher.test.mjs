import test from 'node:test';
import assert from 'node:assert/strict';

import { parseYouTubeTrack } from '../extension/src/lib/parser.js';
import { rankSearchResults, verifyReleaseMatch } from '../extension/src/lib/matcher.js';

test('rankSearchResults boosts catalog match and official vinyl over unofficial/CD', () => {
  const parsed = parseYouTubeTrack('Kerri Chandler - Atmosphere [IRC014] (1998)');
  const results = [
    {
      id: 999,
      title: 'Kerri Chandler - Atmosphere',
      format: ['CD', 'Compilation'],
      year: '2005',
      catno: 'COMP01',
      community: { have: 50, want: 10 },
    },
    {
      id: 4170,
      title: 'Kerri Chandler - Atmosphere (The Lost Dubs)',
      format: ['Vinyl', '12"'],
      year: '1998',
      catno: 'irc014',
      label: ['Ibadan'],
      community: { have: 1328, want: 3512 },
    },
    {
      id: 4171,
      title: 'Kerri Chandler - Atmosphere (Bootleg)',
      format: ['Vinyl', '12"', 'Unofficial Release'],
      year: '1998',
      catno: 'BOOT1',
      community: { have: 20, want: 5 },
    },
  ];

  const ranked = rankSearchResults(parsed, results);
  assert.equal(ranked[0].result.id, 4170);
  assert.equal(ranked[0].catnoMatch, true);
  assert.equal(ranked[0].confidence, 'high');
});

test('verifyReleaseMatch returns exact_video when YouTube videoId appears in release.videos', () => {
  const parsed = parseYouTubeTrack('Kerri Chandler - Atmosphere');
  const release = {
    id: 4170,
    title: 'Atmosphere (The Lost Dubs)',
    artists: [{ name: 'Kerri Chandler' }],
    videos: [
      { uri: 'https://www.youtube.com/watch?v=67fU9DmKxsQ', title: "Kerri Chandler - Atmosphere (Kerri's Foundation Dub)" },
    ],
    tracklist: [],
  };

  const check = verifyReleaseMatch(release, { parsed, videoId: '67fU9DmKxsQ', durationSeconds: 451 });
  assert.equal(check.matched, true);
  assert.equal(check.confidence, 'exact_video');
  assert.equal(check.score, 100);
});

test('verifyReleaseMatch confirms tracklist + artist + duration match on an EP', () => {
  const parsed = parseYouTubeTrack('B2. Moodymann - Shades of Jae');
  const release = {
    id: 12345,
    title: 'Mahogany Brown',
    artists: [{ name: 'Moodymann' }],
    tracklist: [
      { position: 'A1', title: 'Intro', duration: '1:20', type_: 'track' },
      { position: 'B2', title: 'Shades Of Jae', duration: '6:50', type_: 'track' },
    ],
    labels: [{ name: 'Peacefrog Records', catno: 'PFG009' }],
  };

  const check = verifyReleaseMatch(release, { parsed, durationSeconds: 412 });
  assert.equal(check.matched, true);
  assert.equal(check.confidence, 'high');
  assert.ok(check.matchedTrack.includes('Shades Of Jae'));
});

test('verifyReleaseMatch rejects completely unrelated releases', () => {
  const parsed = parseYouTubeTrack('Daft Punk - Da Funk');
  const release = {
    id: 249504,
    title: 'Never Gonna Give You Up',
    artists: [{ name: 'Rick Astley' }],
    tracklist: [{ position: 'A', title: 'Never Gonna Give You Up', duration: '3:32', type_: 'track' }],
  };

  const check = verifyReleaseMatch(release, { parsed, durationSeconds: 328 });
  assert.equal(check.matched, false);
});
