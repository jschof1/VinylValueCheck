#!/usr/bin/env node
// Packages extension/ into a clean, secret-free ZIP in dist/,
// strictly excluding local-config.json, .DS_Store, and any hidden files.
// Pass `--store` to emit the Chrome Web Store upload ZIP (omits `alarms`
// because Chrome Web Store manages updates automatically).

import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const isStoreBuild = process.argv.includes('--store');
const root = resolve(new URL('..', import.meta.url).pathname);
const extDir = resolve(root, 'extension');
const distDir = resolve(root, 'dist');
const manifest = JSON.parse(await readFile(resolve(extDir, 'manifest.json'), 'utf8'));
const version = manifest.version || '2.3.2';
const zipName = isStoreBuild
  ? `vinyl-value-check-chrome-web-store-v${version}.zip`
  : `vinyl-value-check-extension-v${version}.zip`;
const outZip = resolve(distDir, zipName);

await mkdir(distDir, { recursive: true });
await rm(outZip, { force: true });

let packDir = extDir;
let tempDir = null;

try {
  if (isStoreBuild) {
    tempDir = await mkdtemp(resolve(tmpdir(), 'vvc-cws-pack-'));
    await cp(extDir, tempDir, {
      recursive: true,
      filter: (src) => !src.endsWith('/local-config.json') && !src.endsWith('/.DS_Store'),
    });
    const storeManifest = {
      ...manifest,
      permissions: (manifest.permissions || []).filter((p) => p !== 'alarms'),
    };
    await writeFile(
      resolve(tempDir, 'manifest.json'),
      `${JSON.stringify(storeManifest, null, 2)}\n`,
      'utf8',
    );
    packDir = tempDir;
  }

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
    { cwd: packDir, stdio: 'inherit' },
  );

  const listing = execFileSync('unzip', ['-l', outZip], { encoding: 'utf8' });
  if (listing.includes('local-config.json')) {
    await rm(outZip, { force: true });
    throw new Error('Refusing to ship ZIP containing local-config.json');
  }

  console.log(`Packed clean ${isStoreBuild ? 'Chrome Web Store' : 'Chrome extension'} archive: ${outZip}`);
} finally {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
}
