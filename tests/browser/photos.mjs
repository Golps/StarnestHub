// Preflight the exact images used by the browser fixtures. Raw downloads go to
// a temporary cache, never to the application or release directory.
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {productPhotos} from '../../portal/product-photos.mjs';

const catalog = JSON.parse(await readFile(new URL('../../portal/device-catalog.json', import.meta.url)));
const picks = [
  ['Front entry', 'doorbell-wired-2', 'doorbell-wired-3', 'doorbell-battery', 'doorbell-hello'],
  ['Garden', 'camera-floodlight', 'camera-battery', 'cam-outdoor-2', 'cam-outdoor-1'],
  ['Studio', 'thermostat-learning-4', 'thermostat-learning-3', 'thermostat-2020', 'thermostat-e'],
];

export async function photos(directory) {
  const load = productPhotos(directory);
  const images = new Map();
  const devices = await Promise.all(picks.map(async ([name, ...choices]) => {
    for (const key of choices) {
      const {image, photo, models} = catalog.find(entry => entry.key === key);
      try {
        const svg = await load(photo);
        const path = '/devices/' + image;
        images.set(path, svg);
        console.error('Verified product photo:', key);
        return {name, image: path, model: models[0]};
      } catch (error) {
        console.error('Photo unavailable:', key, error.message);
      }
    }
    throw new Error('Cannot capture a real product photo for ' + name);
  }));
  for (const {key, image, photo} of catalog) {
    if (key.startsWith('doorbell-')) images.set('/devices/' + image, await load(photo));
  }
  return {images, devices};
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('Pass a temporary directory for the photo cache');
  if (process.argv[3] === '--catalog') {
    const load = productPhotos(process.argv[2]);
    const images = catalog.filter(entry => entry.photo);
    const rows = [];
    // Limit in-flight downloads and preserve the catalog's ordering.
    for (let i = 0; i < images.length; i += 4) {
      const group = await Promise.all(images.slice(i, i+4).map(async ({key, photo}) => {
        try {
          return [key, await load(photo)];
        } catch (error) {
          console.error('Photo unavailable:', key, error.message);
          return [key, null];
        }
      }));
      rows.push(...group);
    }
    process.stdout.write(JSON.stringify(rows));
  } else {
    await photos(process.argv[2]);
  }
}
