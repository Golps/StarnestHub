import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deviceImage, devicePhotos} from '../portal/accessories.mjs';
import {photoSelection} from '../portal/photo-selection.mjs';
import {sdmPlugin} from '../portal/device-access.mjs';

const accessory = (category, model='Default-Model') => ({
  plugin:sdmPlugin, UUID:'fixture-uuid-' + category, category, displayName:'Shared room',
  services:[{UUID:'0000003E-example',characteristics:[{UUID:'00000021-example',value:model}]}],
  context:{device:{device:{name:'private-resource-' + category}}, other:'private-context'}
});

async function environment(t) {
  const stateDir = await mkdtemp(join(tmpdir(), 'starnest-selection-'));
  t.after(() => rm(stateDir,{recursive:true,force:true}));
  const responses = {
    '/config-editor/plugin/homebridge-nest-accfactory':[],
    ['/config-editor/plugin/' + sdmPlugin]:[{refreshToken:'synthetic'}],
    '/server/cached-accessories':[accessory(9), accessory(18), accessory(17)]
  };
  const open = () => photoSelection({
    stateDir, fail(status,message){throw Object.assign(new Error(message), {status});},
    api:async (path,method,body,token) => {
      assert.equal(token,'test'); assert.equal(method,'GET'); assert.equal(body,undefined);
      assert(Object.hasOwn(responses,path));
      return responses[path];
    }
  });
  return {stateDir,open,responses,cached:responses['/server/cached-accessories'],store:await open()};
}

test('Exact model aliases use catalog photos and never require a choice',async t => {
  const {store} = await environment(t);
  for (const [model,image] of [
    ['Nest Cam (Indoor)','cam-indoor-1'],['Google Nest Cam (outdoor or indoor, battery)','camera-battery'],
    ['Nest Doorbell (legacy)','doorbell-hello'],['Nest Doorbell (wired, 3rd gen)','doorbell-wired-3']
  ]) {
    assert.equal(deviceImage(model),'/devices/'+image+'.svg');
    const [d] = store.list([accessory(image.includes('doorbell')?18:17,model)],true);
    assert.equal(d.image,deviceImage(model)); assert(!d.photoOptions);
  }
  const display = accessory(17);
  display.context.device.device.type = 'sdm.devices.types.DISPLAY';
  const [hub,fan,ambiguous] = store.list([display,accessory(3),accessory(18,'Doorbell (wired)')],true);
  assert.equal(hub.image,'/devices/hub-max.svg');
  assert(!hub.photoOptions && !fan.photoOptions && !fan.image);
  assert(!ambiguous.image && ambiguous.photoOptions.length > 1);
});

test('Only owner gets selection fields. Choices survive restart, rename and concurrent saves',async t => {
  const {stateDir,open,cached,store} = await environment(t);
  const owner = store.list(cached,true);
  const keys = ['thermostat-learning-4','doorbell-wired-2','cam-iq-indoor'];
  assert(!JSON.stringify(owner).match(/private-|fixture-uuid|Default-Model|googleusercontent/));
  for (const device of owner) {
    assert.match(device.photoId,/^[0-9a-f]{64}$/); assert.equal(device.image,'');
    assert.equal(device.photoKey,'');
    for (const option of device.photoOptions) {
      assert.match(option.image,/^\/devices\/[a-z0-9-]+\.svg$/);
      assert(devicePhotos.has(option.image.split('/').pop()));
      assert.deepEqual(Object.keys(option).sort(),['image','key','model']);
    }
  }
  await Promise.all(owner.map(({photoId},i)=>store.save({photoId,photoKey:keys[i]},'test')));
  const file = join(stateDir,'photo-selection.json');
  assert.equal((await stat(file)).mode & 0o777,0o600);
  assert(!/private-|fixture|Shared room/.test(await readFile(file,'utf8')));
  const reloaded = await open();
  cached[0].displayName = 'Renamed';
  const guest = reloaded.list(cached);
  assert(!/photoId|photoKey|photoOptions/.test(JSON.stringify(guest)));
  assert.deepEqual(guest.map(d=>d.image),keys.map(k=>'/devices/'+k+'.svg'));
  assert.deepEqual(reloaded.list(cached,true).map(d=>d.photoKey),keys);
  await reloaded.save({photoId:owner[0].photoId,photoKey:''},'test');
  assert.equal((await open()).list(cached,true)[0].image,'');
});

test('Reject stale, invalid, mismatched, duplicate, legacy and unconfigured choices',async t => {
  const {cached,responses,store} = await environment(t);
  const [thermostat] = store.list(cached,true);
  const input = {photoId:thermostat.photoId,photoKey:'thermostat-2020'};
  for (const bad of [null,{}, {...input,extra:true}, {...input,photoKey:'missing'}, {...input,photoKey:'doorbell-hello'}]) {
    await assert.rejects(store.save(bad,'test'),{status:400});
  }
  const stale = () => assert.rejects(store.save(input,'test'),{status:409});
  cached.push(cached[0]); await stale(); cached.pop();
  cached[0] = accessory(9,'Thermostat (2020)'); await stale();
  cached[0] = accessory(9);
  const existing = responses['/config-editor/plugin/homebridge-nest-accfactory'];
  existing.push({accounts:[{}]}); await stale(); existing.pop();
  responses['/config-editor/plugin/'+sdmPlugin] = []; await stale();
  const noId = {category:9,plugin:sdmPlugin};
  assert(!store.list([noId],true)[0].photoOptions);
  assert.equal(store.list(cached,true)[0].photoKey,'');
});

test('Damaged photo preferences do not block portal startup or overwrite the file on read',async t => {
  const {stateDir,open,cached} = await environment(t);
  const file = join(stateDir,'photo-selection.json');
  const warn = t.mock.method(console,'warn',()=>{});
  await writeFile(file,'{');
  assert.equal((await open()).list(cached,true)[0].photoKey,'');
  assert.equal(warn.mock.callCount(),1);
  assert.equal(await readFile(file,'utf8'),'{');
});
