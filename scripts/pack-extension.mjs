#!/usr/bin/env node
// Packages extension/ into a clean, Chrome Web Store-ready ZIP in dist/,
// strictly excluding local-config.json, .DS_Store, and any hidden files.

import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const extDir = resolve(root, 'extension');
const distDir = resolve(root, 'dist');
const manifest = JSON.parse(await readFile(resolve(extDir, 'manifest.json'), 'utf8'));
const version = manifest.version || '2.1.0';
const zipName = `vinyl-value-check-extension-v${version}.zip`;
const outZip = resolve(distDir, zipName);

await mkdir(distDir, { recursive: true });
await rm(outZip, { force: true });

execFileSync(
  'zip',
  [
    '-r',
    outZip,
    '.',
    '-x',
    'local-config.json',
    '*/local-config.json',
    '*.DS_Store',
    '*/.DS_Store',
    '__MACOSX/*',
  ],
  { cwd: extDir, stdio: 'inherit' },
);

const listing = execFileSync('unzip', ['-l', outZip], { encoding: 'utf8' });
if (listing.includes('local-config.json')) {
  await rm(outZip, { force: true });
  throw new Error('Refusing to ship ZIP containing local-config.json');
}

console.log(`Packed clean Chrome extension archive: ${outZip}`);
