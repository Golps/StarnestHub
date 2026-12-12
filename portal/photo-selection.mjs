import {createHash, randomUUID} from 'node:crypto';
import {readFile, rename, unlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {accessorySummary, photoModels} from './accessories.mjs';
import {hasExistingAccount, sdmPlugin} from './device-access.mjs';

const families = {
  VIDEO_DOORBELL: ['Nest Doorbell', /^doorbell-/],
  THERMOSTAT: ['Nest Thermostat', /^thermostat-/],
  CAMERA: ['Nest Camera', /^(cam-|camera-|hub-max$)/],
};
const byCategory = {9:'THERMOSTAT', 17:'CAMERA', 18:'VIDEO_DOORBELL'};
const idPattern = /^[a-f0-9]{64}$/;
const isSdm = accessory => accessory?.plugin === sdmPlugin || accessory?.platform === sdmPlugin;

function describe(accessory) {
  const summary = {...accessorySummary(accessory), managedByGoogle:true};
  // The SDM plugin usually leaves the HAP model at Default-Model. A generic
  // wired doorbell label can refer to several generations on this connection.
  const wired = /^(?:(?:google )?nest )?doorbell \(wired\)$/i.test(summary.model.trim());
  if (!wired && photoModels.some(p => p.image === summary.image)) return {summary};
  const device = accessory.context?.device?.device;
  const type = device?.type;
  if (accessory.category === 3) return {summary:{...summary, image:'', model:'Fan'}};
  if (type === 'sdm.devices.types.DISPLAY') {
    const hub = photoModels.find(p => p.key === 'hub-max');
    return {summary:{...summary, image:hub?.image || '', model:'Nest Hub Max'}};
  }
  // Trust the plugin's broad device family, never guess the generation
  // from its name, stream protocol, or a user-editable room label.
  const family = byCategory[accessory.category] ??
    ({'sdm.devices.types.CAMERA':'CAMERA', 'sdm.devices.types.DOORBELL':'VIDEO_DOORBELL',
      'sdm.devices.types.THERMOSTAT':'THERMOSTAT'})[type];
  const [label, pattern] = families[family] || ['Nest accessory', /^(cam-|camera-|doorbell-|thermostat-|hub-max$)/];
  const options = photoModels.filter(p => pattern.test(p.key));
  const idSource = [accessory.UUID, device?.name].find(v => typeof v === 'string' && v.trim() && v.length <= 1024);
  const id = idSource && createHash('sha256').update('starnest-sdm-photo:' + idSource).digest('hex');
  return {summary:{...summary, image:'', model:label}, id, options};
}

export async function photoSelection({stateDir, api, fail}) {
  const file = join(stateDir, 'photo-selection.json');
  let saved = new Map();
  let chain = Promise.resolve();
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SyntaxError();
    saved = new Map(Object.entries(data).filter(([id,key]) =>
      idPattern.test(id) && photoModels.some(model => model.key === key)));
  } catch (error) {
    // Optional artwork must not prevent access to the portal. Leave the file
    // untouched unless the owner deliberately saves a new selection.
    if (error.code !== 'ENOENT') console.warn('Could not load saved product photo preferences.');
  }

  function list(cached, owner = false) {
    return cached.filter(isSdm).map(accessory => {
      const {summary,id,options} = describe(accessory);
      if (!id) return summary;
      const product = options.find(p => p.key === saved.get(id));
      if (product) Object.assign(summary, {image:product.image, model:product.model});
      if (owner) Object.assign(summary, {photoId:id, photoKey:product?.key || '', photoOptions:options});
      return summary;
    });
  }

  async function save(input, token) {
    const {photoId,photoKey} = input || {};
    if (typeof photoId !== 'string' || !idPattern.test(photoId) || typeof photoKey !== 'string' ||
        Object.keys(input).length !== 2 || (photoKey && !photoModels.some(p => p.key === photoKey))) {
      fail(400, 'Choose a product from the catalog.');
    }
    // Never use the browser's previous list as authorization to write.
    const [existing,sdm,cached] = await Promise.all([
      api('/config-editor/plugin/homebridge-nest-accfactory', 'GET', undefined, token),
      api('/config-editor/plugin/' + sdmPlugin, 'GET', undefined, token),
      api('/server/cached-accessories', 'GET', undefined, token)
    ]);
    if (!Array.isArray(existing) || hasExistingAccount(existing) || !Array.isArray(sdm) ||
        !sdm.some(c => c.refreshToken) || !Array.isArray(cached)) {
      fail(409, 'Refresh to check the current Google connection.');
    }
    const matches = cached.filter(isSdm).map(describe).filter(d => d.id === photoId);
    if (matches.length !== 1) fail(409, 'Refresh to check this accessory.');
    if (photoKey && !matches[0].options.some(p => p.key === photoKey)) {
      fail(400, 'Choose a matching product for this accessory.');
    }
    const next = new Map(saved);
    if (photoKey) next.set(photoId, photoKey);
    else next.delete(photoId);
    const temp = file + '.' + randomUUID();
    try {
      await writeFile(temp, JSON.stringify(Object.fromEntries(next)), {mode:0o600, flag:'wx', flush:true});
      await rename(temp, file);
      saved = next;
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
    return {ok:true};
  }

  return {list, save(input, token) {
    chain = chain.catch(() => {}).then(() => save(input, token));
    return chain;
  }};
}
