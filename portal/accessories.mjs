import {readFileSync} from 'node:fs';
const catalog = JSON.parse(readFileSync(new URL('./device-catalog.json', import.meta.url), 'utf8'));
const modelKey = value =>
  value
    .trim()
    .replace(/^(?:google\s+)?nest\s+/i, '')
    .toLowerCase();
const modelImages = new Map(catalog.flatMap(entry => entry.models.map(model => [modelKey(model), entry.image])));
export const devicePhotos = new Map(catalog.filter(entry => entry.photo).map(entry => [entry.image, entry.photo]));
// Public labels and local, checksum-verified photo routes only.
export const photoModels = catalog
  .filter(entry => entry.photo)
  .map(({key, models, image}) => ({
    key,
    model: models[0],
    image: '/devices/' + image,
  }));
export const deviceImage = model => '/devices/' + (modelImages.get(modelKey(String(model))) || 'accessory.svg');
const infoService = '0000003E-',
  modelCharacteristic = '00000021-';
export function bridgeState(value) {
  const state = typeof value === 'string' ? value.toLowerCase() : '';
  if (state === 'ok' || state === 'up') return 'up';
  if (state === 'pending' || state === 'starting') return 'pending';
  if (state === 'down') return 'down';
  return 'unknown';
}

export function accessorySummary(accessory) {
  const info = accessory.services?.find(s =>
    String(s.UUID || '')
      .toUpperCase()
      .startsWith(infoService),
  );
  const raw = info?.characteristics?.find(c =>
    String(c.UUID || '')
      .toUpperCase()
      .startsWith(modelCharacteristic),
  )?.value;
  const model = typeof raw === 'string' ? raw.slice(0, 160) : '';
  const image = modelImages.get(modelKey(model)) || 'accessory.svg';
  return {
    name: accessory.displayName || accessory.name || 'Nest accessory',
    model: image === 'home-away.png' ? 'Home/Away · Presence sensor' : model || 'Nest accessory',
    image: '/devices/' + image,
  };
}
