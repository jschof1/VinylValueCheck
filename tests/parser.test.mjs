import test from 'node:test';
import assert from 'node:assert/strict';

import {
  cleanTitle,
  extractCatalogCodes,
  extractDiscogsLinks,
  extractVideoId,
  isLikelyMusicTrack,
  parseDurationText,
  parseYouTubeTrack,
} from '../extension/src/lib/parser.js';

test('extractVideoId parses watch, short, embed, and youtu.be URLs', () => {
  assert.equal(extractVideoId('https://www.youtube.com/watch?v=67fU9DmKxsQ&t=12s'), '67fU9DmKxsQ');
  assert.equal(extractVideoId('https://youtu.be/67fU9DmKxsQ'), '67fU9DmKxsQ');
  assert.equal(extractVideoId('/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoId('https://www.youtube.com/shorts/abcdefghijk'), 'abcdefghijk');
  assert.equal(extractVideoId('https://example.com/not-youtube'), null);
});

test('extractDiscogsLinks finds release and master IDs from video descriptions', () => {
  const desc = `
    Genre: Electronic
    https://www.discogs.com/release/4170-Kerri-Chandler-Atmosphere-The-Lost-Dubs
    https://www.discogs.com/Kerri-Chandler-Atmosphere/master/675118
    Duplicate: https://discogs.com/release/4170
  `;
  const links = extractDiscogsLinks(desc);
  assert.deepEqual(links.releaseIds, ['4170']);
  assert.deepEqual(links.masterIds, ['675118']);
});

test('parseDurationText parses mm:ss and hh:mm:ss', () => {
  assert.equal(parseDurationText('7:31'), 451);
  assert.equal(parseDurationText('1:02:05'), 3725);
  assert.equal(parseDurationText('LIVE'), null);
});

test('extractCatalogCodes detects bracketed and dash-delimited catalog codes without false positives', () => {
  assert.ok(extractCatalogCodes('Microman - Total Spirit [Ahab - AHAB 09]').includes('AHAB 09'));
  assert.ok(extractCatalogCodes('A1. Alejo - Base One - CQTR004').includes('CQTR004'));
  assert.deepEqual(extractCatalogCodes('Daft Punk - Around The World [1997] [1080p]'), []);
});

test('cleanTitle strips upload noise while preserving mix names', () => {
  assert.equal(
    cleanTitle('PREMIERE: Kerri Chandler - Atmosphere (Kerri\'s Foundation Dub) [Official Audio] [1998]'),
    "Kerri Chandler - Atmosphere (Kerri's Foundation Dub)",
  );
  assert.equal(
    cleanTitle('Artist - Track [Extended Dub Mix] | Underground Channel'),
    'Artist - Track (Extended Dub Mix)',
  );
  assert.equal(
    cleanTitle('Kerri Chandler - Atmosphere / sound from vinyl 1993'),
    'Kerri Chandler - Atmosphere',
  );
});

test('parseYouTubeTrack splits noisy vinyl upload titles cleanly', () => {
  const parsed = parseYouTubeTrack('A1. Alejo - Base One - CQTR004', 'Vinyl Channel');
  assert.equal(parsed.artist, 'Alejo');
  assert.equal(parsed.track, 'Base One');
  assert.ok(parsed.catalogCodes.includes('CQTR004'));
  assert.ok(parsed.queries.some((q) => q.catno === 'CQTR004'));

  const topic = parseYouTubeTrack('Atmosphere (Foundation Dub)', 'Kerri Chandler - Topic');
  assert.equal(topic.isTopicChannel, true);
  assert.equal(topic.artist, 'Kerri Chandler');
  assert.equal(topic.track, 'Atmosphere (Foundation Dub)');

  const looseDash = parseYouTubeTrack('Kerri Chandler -Atmosphere ( LOST DUBS)');
  assert.equal(looseDash.artist, 'Kerri Chandler');
  assert.equal(looseDash.track, 'Atmosphere ( LOST DUBS)');

  const byPattern = parseYouTubeTrack('October (Love Song) by Chris & Cosey (1983)');
  assert.equal(byPattern.artist, 'Chris & Cosey');
  assert.equal(byPattern.track, 'October (Love Song)');
});

test('isLikelyMusicTrack separates vinyl tracks from podcasts, vlogs, and hour-long DJ sets', () => {
  assert.equal(
    isLikelyMusicTrack({ title: 'Kerri Chandler - Atmosphere (Lost Dub)', durationSeconds: 451 }),
    true,
  );
  assert.equal(
    isLikelyMusicTrack({ title: 'Kerri Chandler -Atmosphere ( LOST DUBS)', durationSeconds: 484 }),
    true,
  );
  assert.equal(
    isLikelyMusicTrack({ title: 'Kerri Chandler — Atmosphere E.P. Vol. 1', durationSeconds: 1550 }),
    true,
  );
  assert.equal(
    isLikelyMusicTrack({ title: 'Stardust - Music Sounds Better With You', channel: 'Stardust - Topic', durationSeconds: 404 }),
    true,
  );
  assert.equal(
    isLikelyMusicTrack({ title: 'Boiler Room London - 1 Hour Vinyl DJ Set', durationSeconds: 3600 }),
    false,
  );
  assert.equal(
    isLikelyMusicTrack({ title: 'iPhone 17 Pro Unboxing & Full Review', durationSeconds: 780 }),
    false,
  );
  assert.equal(
    isLikelyMusicTrack({ title: 'Untitled Track Clip', hasDiscogsLink: true, durationSeconds: 200 }),
    true,
  );
});
