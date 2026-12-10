import assert from 'node:assert/strict';
import {mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deviceInventory} from '../portal/devices.mjs';
const dir=await mkdtemp(join(tmpdir(),'starnest-devices-'));let config={platform:'NestAccfactory',accounts:[{type:'google',cookie:'SYNTHETIC-SENSITIVE'}],options:{ffmpegPath:'example'},devices:[{serialNumber:'EXAMPLE001',humiditySensor:true}]},restartCount=0,failRestart=false;
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const api=async(path,method,body)=>{if(path.includes('/config-editor/plugin/')){if(method==='POST')config=structuredClone(body[0]);return [structuredClone(config)];}if(path==='/server/restart'){if(failRestart)throw Error('Unavailable');restartCount++;return {};}};
const accessory={UUID:'SYNTHETIC-UUID',plugin:'homebridge-nest-accfactory',displayName:'Example camera',category:17,services:[{UUID:'0000003E-0000',characteristics:[{UUID:'00000030-0000',value:'EXAMPLE001'},{UUID:'00000021-0000',value:'Cam (2nd gen, battery)'}]}]};
try{
 let inventory=await deviceInventory({stateDir:dir,api,fail});let rows=await inventory.list([accessory],[config]);assert.equal(rows.length,1);assert.equal(rows[0].homekitEnabled,true);assert(!JSON.stringify(rows).includes('EXAMPLE001'));assert(!JSON.stringify(rows).includes('SYNTHETIC-SENSITIVE'));
 const id=rows[0].id;assert.match(id,/^[a-f0-9]{64}$/);
 assert.equal(rows[0].controls.motion,false);await inventory.apply([{id,enabled:false,options:{motion:true}}],'test-token');assert.equal(config.devices[0].starnestExposeMotion,true);assert.equal(config.devices[0].exclude,true);assert.equal(config.devices[0].humiditySensor,true);assert.equal(config.accounts[0].cookie,'SYNTHETIC-SENSITIVE');assert.equal(restartCount,1);
 inventory=await deviceInventory({stateDir:dir,api,fail});rows=await inventory.list([],[config]);assert.equal(rows.length,1);assert.equal(rows[0].id,id);assert.equal(rows[0].homekitEnabled,false);
 await inventory.apply([{id,enabled:true}],'test-token');assert.equal(config.devices[0].exclude,false);
 await assert.rejects(inventory.apply([{id,enabled:true,options:{light:true}}],'token'),e=>e.status===400);
 await assert.rejects(inventory.apply([{id:'unknown',enabled:false}],'token'),e=>e.status===400);
 await assert.rejects(inventory.apply([{id,enabled:'false'}],'token'),e=>e.status===400);
 await assert.rejects(inventory.apply([{id,enabled:false},{id,enabled:true}],'token'),e=>e.status===400);
 failRestart=true;const result=await inventory.apply([{id,enabled:false}],'token');assert.equal(result.ok,true);assert.equal(result.restarting,false);assert.equal(config.devices[0].exclude,true);
 assert.equal((await stat(join(dir,'devices.json'))).mode&0o777,0o600);
 await writeFile(join(dir,'devices.json'),JSON.stringify([{id:'a'.repeat(64),serial:'EXAMPLEHOME',name:'Example presence',model:'Home/Away · Virtual accessory',image:'/devices/presence.svg',capabilities:{}}]));
 inventory=await deviceInventory({stateDir:dir,api,fail});rows=await inventory.list([],[config]);assert.equal(rows[0].model,'Home/Away · Presence sensor');
 console.log('Device selection tests passed: exclusion/re-enable after cache removal and restart, stable opaque IDs, private fields withheld, unrelated config preserved, invalid requests rejected, saved/restart-failed state, protected inventory.');
}finally{await rm(dir,{recursive:true,force:true});}
