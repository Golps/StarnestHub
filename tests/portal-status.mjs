import assert from 'node:assert/strict';
import {bridgeState,accessorySummary} from '../portal/accessories.mjs';
assert.equal(bridgeState('ok'),'up');
assert.equal(bridgeState('up'),'up');
assert.equal(bridgeState('pending'),'pending');
assert.equal(bridgeState('down'),'down');
assert.equal(bridgeState('unexpected'),'unknown');
assert.equal(bridgeState(undefined),'unknown');
const accessory=model=>({displayName:'Example camera',services:[{UUID:'0000003e-0000-1000-8000-0026BB765291',characteristics:[{UUID:'00000021-0000-1000-8000-0026BB765291',value:model},{UUID:'00000030-0000-1000-8000-0026BB765291',value:'PRIVATE-SERIAL'}]}],context:{cookie:'PRIVATE-COOKIE'}});
for(const [model,image] of [['Cam (2nd gen, battery)','camera-battery.svg'],['Doorbell (2nd gen, wired)','doorbell-wired-2.svg'],['Cam with Floodlight (1st gen, wired)','camera-floodlight.svg'],['Home/Away','home-away.png'],['Unrecognized model','accessory.svg']]){
 const summary=accessorySummary(accessory(model));assert.equal(summary.image,'/devices/'+image);assert(!JSON.stringify(summary).includes('PRIVATE-'));
}
assert.equal(accessorySummary(accessory('Home/Away')).model,'Home/Away · Presence sensor');
assert.equal(accessorySummary(accessory('Nest Home/Away')).model,'Home/Away · Presence sensor');
assert.equal(accessorySummary({name:'Example'}).name,'Example');
assert.equal(accessorySummary({}).image,'/devices/accessory.svg');
console.log('Passed: healthy/current/unknown bridge states, exact product-model mapping, virtual/fallback images, and private-field exclusion.');
const {readFileSync,existsSync}=await import('node:fs');
const catalog=JSON.parse(readFileSync(new URL('../portal/device-catalog.json',import.meta.url),'utf8'));
const aliases=new Set();for(const entry of catalog){assert.equal(existsSync(new URL('../portal/public/devices/'+entry.image,import.meta.url)),!entry.photo);for(const model of entry.models){const key=model.toLowerCase();assert(!aliases.has(key));aliases.add(key);assert.equal(accessorySummary(accessory(model)).image,'/devices/'+entry.image);}}
console.log(`Catalog coverage passed: ${catalog.length} dedicated images and ${aliases.size} model aliases.`);
