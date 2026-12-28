import assert from 'node:assert/strict';
import {mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deviceInventory} from '../portal/devices.mjs';
const dir=await mkdtemp(join(tmpdir(),'starnest-devices-'));let config={platform:'NestAccfactory',accounts:[{type:'google',cookie:'SYNTHETIC-SENSITIVE'}],options:{ffmpegPath:'example'},devices:[{serialNumber:'EXAMPLE001',humiditySensor:true}]},restartCount=0,postCount=0,failRestart=false;
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const api=async(path,method,body)=>{if(path.includes('/config-editor/plugin/')){if(method==='POST'){postCount++;config=structuredClone(body[0]);}return [structuredClone(config)];}if(path==='/server/restart'){if(failRestart)throw Error('Unavailable');restartCount++;return {};}};
const accessory={UUID:'SYNTHETIC-UUID',plugin:'homebridge-nest-accfactory',displayName:'Example camera',category:17,services:[{UUID:'0000003E-0000',characteristics:[{UUID:'00000030-0000',value:'EXAMPLE001'},{UUID:'00000021-0000',value:'Cam (2nd gen, battery)'}]}]};
try{
 let inventory=await deviceInventory({stateDir:dir,api,fail});let rows=await inventory.list([accessory],[config]);assert.equal(rows.length,1);assert.equal(rows[0].homekitEnabled,true);assert(!JSON.stringify(rows).includes('EXAMPLE001'));assert(!JSON.stringify(rows).includes('SYNTHETIC-SENSITIVE'));
 const current=async()=>{
   const [{homekitEnabled,controls}]=await inventory.list([],[config]);
   return {homekitEnabled,controls};
 };
 const id=rows[0].id;assert.match(id,/^[a-f0-9]{64}$/);
 assert.equal(rows[0].controls.motion,false);await inventory.apply([{id,previous:await current(),enabled:false,options:{motion:true}}],'test-token');assert.equal(config.devices[0].starnestExposeMotion,true);assert.equal(config.devices[0].exclude,true);assert.equal(config.devices[0].humiditySensor,true);assert.equal(config.accounts[0].cookie,'SYNTHETIC-SENSITIVE');assert.equal(restartCount,1);
 inventory=await deviceInventory({stateDir:dir,api,fail});rows=await inventory.list([],[config]);assert.equal(rows.length,1);assert.equal(rows[0].id,id);assert.equal(rows[0].homekitEnabled,false);
 await inventory.apply([{id,previous:await current(),enabled:true}],'test-token');assert.equal(config.devices[0].exclude,false);
 await assert.rejects(inventory.apply([{id,enabled:true,options:{light:true}}],'token'),e=>e.status===400);
 await assert.rejects(inventory.apply([{id:'unknown',enabled:false}],'token'),e=>e.status===400);
 await assert.rejects(inventory.apply([{id,enabled:'false'}],'token'),e=>e.status===400);
 await assert.rejects(inventory.apply([{id,enabled:false},{id,enabled:true}],'token'),e=>e.status===400);

 // A tab from before the update has no previous choices. Never guess its intent.
 const oldPosts=postCount, oldRestarts=restartCount;
 await assert.rejects(inventory.apply([{id,enabled:false}],'token'),{status:409});
 assert.equal(postCount,oldPosts);
 assert.equal(restartCount,oldRestarts);

 // The effective default matters too. A stale second row cancels the entire batch.
 const extra=structuredClone(accessory);
 extra.UUID='SYNTHETIC-SECOND';
 extra.services[0].characteristics[0].value='EXAMPLE002';
 const [,other]=await inventory.list([extra],[config]);
 const previous=await current();
 config.options.exclude=true;
 const untouched=structuredClone(config);
 await assert.rejects(inventory.apply([
   {id,enabled:false,previous},
   {id:other.id,enabled:true,options:{motion:true},previous:{homekitEnabled:other.homekitEnabled,controls:other.controls}},
 ],'token'),{status:409});
 assert.deepEqual(config,untouched);
 assert.equal(postCount,oldPosts);
 assert.equal(restartCount,oldRestarts);
 delete config.options.exclude;

 // A cached selection remains valid even if the raw configuration changes format.
 const modern=structuredClone(config);
 const legacy={EXAMPLE001:{exclude:true,starnestExposeMotion:true},
   EXAMPLE002:{exclude:true,customOption:{keep:'fixture'}}};
 for(const devices of [legacy,'unsupported',false,42]){
   config={...modern,devices};
   const before=JSON.stringify(config), posts=postCount, restarts=restartCount;
   await assert.rejects(inventory.apply([{id,enabled:true}],'test-token'),
     error=>error.status===409&&/device/i.test(error.message));
   assert.equal(JSON.stringify(config),before);
   assert.equal(postCount,posts);
   assert.equal(restartCount,restarts);
 }
 // The overview still loads, with the choices an older format holds.
 rows=await inventory.list([],[{...modern,devices:legacy}]);
 assert.equal(rows[0].homekitEnabled,false);
 assert.equal(rows[0].controls.motion,true);
 for(const devices of [null,'unsupported',42])
   assert.equal((await inventory.list([],[{...modern,devices}]))[0].homekitEnabled,true);
 const placeholders=[null,{serialNumber:'',note:'retain placeholder'},false];
 config={...modern,devices:[...placeholders,...modern.devices]};
 rows=await inventory.list([],[config]);
 assert.equal(rows[0].id,id);
 await inventory.apply([{id,previous:await current(),enabled:false}],'test-token');
 assert.deepEqual(config.devices.slice(0,3),placeholders);
 assert.equal(config.devices[3].exclude,true);
 assert.equal(config.devices[3].humiditySensor,true);

 // An unconfigured platform can still create its first device row.
 config=structuredClone(modern);
 for(const devices of [undefined,null]){
   config={...config,devices};
   await inventory.apply([{id,previous:await current(),enabled:true}],'test-token');
   assert.deepEqual(config.devices,[{serialNumber:'EXAMPLE001',exclude:false}]);
 }
 config=modern;
 failRestart=true;const result=await inventory.apply([{id,previous:await current(),enabled:false}],'token');assert.equal(result.ok,true);assert.equal(result.restarting,false);assert.equal(config.devices[0].exclude,true);
 assert.equal((await stat(join(dir,'devices.json'))).mode&0o777,0o600);
 await writeFile(join(dir,'devices.json'),JSON.stringify([{id:'a'.repeat(64),serial:'EXAMPLEHOME',name:'Example presence',model:'Home/Away · Virtual accessory',image:'/devices/presence.svg',capabilities:{}}]));
 inventory=await deviceInventory({stateDir:dir,api,fail});rows=await inventory.list([],[config]);assert.equal(rows[0].model,'Home/Away · Presence sensor');
 console.log('Device selection tests passed: exclusion/re-enable after cache removal and restart, stable opaque IDs, private fields withheld, unrelated config preserved, invalid requests rejected, saved/restart-failed state, protected inventory.');
}finally{await rm(dir,{recursive:true,force:true});}
