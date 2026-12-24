import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {defaults,MediaEngine,mtxConfig,segmentTime,selectedCategories} from '../runtime/media-engine.mjs';
import {validateSettings,byteRange} from '../runtime/media-common.mjs';
const id='a'.repeat(64),other='b'.repeat(64);
assert.equal(defaults.autoOverwrite,true);assert.equal(defaults.rtspEnabled,false);assert.equal(defaults.recordingEnabled,false);
assert.equal(segmentTime('1793050000-123456.mp4'),1793050000123.456);assert.ok(Number.isNaN(segmentTime('../../camera.mp4')));
assert.deepEqual(selectedCategories(['person'],['motion','vehicle','person']),['person']);assert.deepEqual(selectedCategories(['animal'],['animal-dog']),['animal']);
assert.deepEqual(byteRange('bytes=5-9',20),{start:5,end:9,status:206});assert.deepEqual(byteRange('bytes=-5',20),{start:15,end:19,status:206});assert.equal(byteRange('bytes=100-',20),null);assert.equal(byteRange('bytes=0-1,4-5',20),null);
const settings={...defaults,cameras:[{id,rtsp:true,record:true,mode:'events',categories:['person']}]};
assert.throws(()=>validateSettings({...settings,autoOverwrite:'yes'}));assert.throws(()=>validateSettings({...settings,cameras:[{...settings.cameras[0],categories:[]}]}));assert.throws(()=>validateSettings({...settings,cameras:[{...settings.cameras[0],id:'../path'}]}));
const config=mtxConfig({settings:{...settings,rtspEnabled:true,recordingEnabled:true},cameras:[{id}],credentials:{username:'synthetic',password:'synthetic-only'},bufferRoot:'/run/example/buffer',port:18554,nodeBinary:'node',demandScript:'/opt/example/demand.mjs'});
assert.equal(config.rtspAddress,'127.0.0.1:18554');assert.equal(config.rtspEncryption,'optional');assert.equal(config.rtspsAddress,'0.0.0.0:8322');
const privateConfig=mtxConfig({settings,cameras:[{id}],credentials:{username:'example',password:'example'},port:18554});assert.equal(privateConfig.rtspEncryption,'no');assert.equal(privateConfig.rtspAddress,'127.0.0.1:18554');
assert.equal(config.paths[id].record,true);assert.deepEqual(config.authInternalUsers[0].permissions,[{action:'publish'}]);assert.deepEqual(config.rtspTransports,['tcp']);assert.equal(config.api,false);assert.equal(config.moq,false);assert.equal(config.paths[id].recordDeleteAfter,'30s');
const fakeMount=await mkdtemp(join(tmpdir(),'starnest-fake-mount-'));process.env.STARNEST_RECORDINGS_ENCRYPTED='1';try{await assert.rejects(new MediaEngine({recordingsDir:fakeMount}).init(),/not mounted/);}finally{delete process.env.STARNEST_RECORDINGS_ENCRYPTED;await rm(fakeMount,{recursive:true,force:true});}
const guardDir=await mkdtemp(join(tmpdir(),'starnest-encryption-guard-'));const guard=await new MediaEngine({stateDir:join(guardDir,'state'),recordingsDir:join(guardDir,'clips'),runDir:join(guardDir,'run')}).init();clearInterval(guard.timer);try{await assert.rejects(guard.configure({...defaults,recordingEnabled:true}),/encrypted recording storage/);}finally{await guard.close();await rm(guardDir,{recursive:true,force:true});}
const dir=await mkdtemp(join(tmpdir(),'starnest-media-unit-'));const engine=await new MediaEngine({stateDir:join(dir,'state'),recordingsDir:join(dir,'clips'),runDir:join(dir,'run'),test:true}).init();clearInterval(engine.timer);
try {
 assert.equal((await engine.status()).storage.encryptedAtRest,false);process.env.STARNEST_RECORDINGS_ENCRYPTED='1';assert.equal((await engine.status()).storage.encryptedAtRest,true);delete process.env.STARNEST_RECORDINGS_ENCRYPTED;
 engine.register(id,{name:'Example camera',model:'Example',online:true,status:'idle'});
 engine.settings={...settings,recordingEnabled:true,autoOverwrite:false,maxStorageGB:1};
 const now=Date.now();await engine.events(id,[{id:'1'.repeat(64),start:now-1000,end:now,categories:['vehicle']}]);assert.equal(engine.jobs.size,0);
 await engine.events(id,[{id:'2'.repeat(64),start:now-1000,end:now,categories:['person','motion']}]);assert.equal(engine.jobs.size,1);const job=[...engine.jobs.values()][0];assert.deepEqual(job.categories,['person']);
 await engine.events(id,[{id:'2'.repeat(64),start:now-1000,end:now,categories:['person','motion']}]);assert.equal(engine.jobs.size,1);
 await engine.discard(job);
 for(const [key,bytes,age] of [['1',600000000,10000],['2',500000000,1000]]){
  const row={id:key.repeat(32),cameraId:id,name:'Example',startedAt:now-age,endedAt:now-age+100,categories:['person'],mode:'events',bytes};engine.clips.set(row.id,row);await writeFile(join(engine.recordingsDir,row.id+'.mp4'),'synthetic');await writeFile(join(engine.recordingsDir,row.id+'.json'),JSON.stringify(row));
 }
 await engine.prune();assert.equal(engine.clips.size,2,'Overwrite off must preserve existing clips');
 engine.settings.autoOverwrite=true;await engine.prune();assert.equal(engine.clips.size,1);assert.ok(engine.clips.has('2'.repeat(32)),'Oldest clip must be overwritten first');
 assert.equal(engine.list({category:['vehicle','person']}).clips.length,1);assert.equal(engine.list({category:['vehicle','animal']}).clips.length,0);assert.throws(()=>engine.list({category:['person','invalid']}));assert.equal(engine.list({category:'vehicle'}).clips.length,0);assert.equal(engine.list({category:'person'}).clips.length,1);assert.equal(engine.list({camera:other}).clips.length,0);
 {const {startedAt}=engine.list().clips[0],shown=filter=>engine.list(filter).clips.length;assert.equal(shown({from:startedAt,until:startedAt+1}),1);assert.equal(shown({from:startedAt+1}),0);assert.equal(shown({until:startedAt}),0);assert.throws(()=>shown({from:NaN}),/day filter/);}
 await assert.rejects(engine.openClip('../private'));await assert.rejects(engine.configure({...settings,cameras:[{...settings.cameras[0],id:other}]}));
}finally{await engine.close();await rm(dir,{recursive:true,force:true});}
console.log('Recording defaults, category gating, event deduplication, overwrite-off preservation, oldest-first retention, filters and byte ranges passed.');
