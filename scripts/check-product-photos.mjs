import { productPhotos } from '../portal/product-photos.mjs';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const catalog = JSON.parse(await readFile(new URL('../portal/device-catalog.json', import.meta.url)));
const cache = await mkdtemp(join(tmpdir(), 'starnest-photos-'));
const load = productPhotos(cache);
let verified = 0;
try {
  for (const item of catalog) {
    if (['home-away','weather'].includes(item.key)) continue;
    try {
      assert(item.photo, 'Missing product photo');
      const svg = await load(item.photo);
      assert(svg.includes('data:image/'));
      console.log('Photo verified', item.key);
      verified++;
    } catch (err) {
      console.error('Photo unavailable', item.key, err.message);
      process.exitCode = 1;
    }
  }
  console.log('Verified physical product photos', verified);
} finally {
  await rm(cache, {recursive:true, force:true});
}
