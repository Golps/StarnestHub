import assert from 'node:assert/strict';
import {mock,test} from 'node:test';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtemp, readFile, writeFile, mkdir, readdir, rm} from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {MediaEngine,defaults,mtxConfig} from '../runtime/media-engine.mjs';

const id='a'.repeat(64), second='b'.repeat(64);
test('only explicitly exported cameras receive a read permission',()=>{
  const network=mock.method(os,'networkInterfaces',()=>({fixture:[{family:'IPv4',internal:false,cidr:'192.0.2.10/24'}]}));
  syncBuiltinESMExports();
  try {
    const settings={...defaults,recordingEnabled:true,rtspEnabled:true,cameras:[
      {id,record:true,rtsp:false},{id:second,record:false,rtsp:true}
    ]};
    const config=()=>mtxConfig({settings,cameras:[{id},{id:second}],bufferRoot:'/fixture',credentials:{username:'fixture',password:'synthetic'}});
    assert.equal(config().paths[id].record,true);
    assert.deepEqual(config().authInternalUsers[1].permissions,[{action:'read',path:second}]);
    settings.cameras[1].rtsp=false;
    assert.equal(config().authInternalUsers.length,1);
    assert.equal(config().rtspEncryption,'no');
    settings.cameras[0].rtsp=true;
    assert.deepEqual(config().authInternalUsers[1].permissions,[{action:'read',path:id}]);
  } finally {network.mock.restore();syncBuiltinESMExports();}
});

async function fixture(t){
  const root=await mkdtemp(join(os.tmpdir(),'starnest-test-'));
  const options={stateDir:join(root,'state'),runDir:join(root,'run'),recordingsDir:join(root,'clips'),test:true};
  t.after(()=>rm(root,{recursive:true,force:true}));
  return async ()=>{
    const engine=await new MediaEngine(options).init();
    clearInterval(engine.timer);
    t.after(()=>engine.close());
    return engine;
  };
}

test('competing writes cannot change the accepted settings after restart',async t=>{
  const start=await fixture(t), engine=await start();
  await assert.rejects(engine.configure(null));
  const [a,b]=await Promise.allSettled([15,20].map(maxStorageGB=>engine.configure({...defaults,maxStorageGB})));
  assert.equal(a.status,'fulfilled');
  assert.equal(b.reason.status,409);
  assert.equal(engine.settings.maxStorageGB,15);
  await engine.close();
  assert.equal((await start()).settings.maxStorageGB,15);
});

test('an interrupted index write is replayed exactly once',async t=>{
  const start=await fixture(t), engine=await start();
  const job={id:'c'.repeat(32),cameraId:id,mode:'continuous',categories:[],startAt:0,parts:[{file:'part.mp4',at:0,end:1000}]};
  await mkdir(join(engine.pendingRoot,job.id));
  engine.jobs.set(job.id,job);
  engine.ffmpegRun=async args=>writeFile(args.at(-1),'synthetic');
  const blocked=join(engine.recordingsDir,job.id+'.json.tmp');
  await mkdir(blocked);
  await engine.finalize(job);
  assert.equal(engine.clips.size,0);
  await engine.close();
  await rm(blocked,{recursive:true});
  const recovered=await start();
  assert.equal(recovered.clips.size,1);
  assert.equal(recovered.clips.get(job.id).storageBytes,27);
  assert.deepEqual(await readdir(recovered.pendingRoot),[]);
  for(const suffix of ['.mp4','.jpg','.preview.mp4'])assert.equal(await readFile(join(engine.recordingsDir,job.id+suffix),'utf8'),'synthetic');
  await recovered.close();
  assert.equal((await start()).clips.size,1);
});

async function clip(engine,name,startedAt=0,write=true){
  const row={id:name.repeat(32),cameraId:id,name:'Example',startedAt,endedAt:startedAt+1000,categories:[],mode:'continuous',bytes:9};
  if(write)await writeFile(join(engine.recordingsDir,row.id+'.mp4'),'synthetic');
  for(const suffix of ['.json','.jpg','.preview.mp4'])await writeFile(join(engine.recordingsDir,row.id+suffix),JSON.stringify(row));
  engine.clips.set(row.id,row);
  return row;
}

test('a missing video never stops the cleanup of older clips',async t=>{
  const start=await fixture(t), engine=await start();
  const gone=await clip(engine,'1',0,false), old=await clip(engine,'2',1000), recent=await clip(engine,'3',Date.now());
  engine.settings.retentionDays=1;
  await engine.tick();
  assert.equal(engine.error.includes('encountered an error'),false);
  assert.deepEqual([...engine.clips.keys()],[recent.id]);
  const files=await readdir(engine.recordingsDir);
  assert(!files.some(name=>name.startsWith(gone.id)||name.startsWith(old.id)));
});

test('a deletion that lost power is finished at the next start',async t=>{
  const start=await fixture(t), engine=await start();
  await clip(engine,'4',0,false);const kept=await clip(engine,'5');
  await engine.close();
  const next=await start();
  assert.deepEqual([...next.clips.keys()],[kept.id]);
  assert.equal(next.error,'');
  assert.equal((await readdir(next.recordingsDir)).filter(name=>name.startsWith('4')).length,0);
});

test('a problem disappears once it is over and leaves the others visible',async t=>{
  const start=await fixture(t), engine=await start();
  const prune=engine.prune;
  engine.prune=async()=>{throw Error('synthetic');};
  await engine.tick();
  assert.match(engine.error,/encountered an error/);
  engine.prune=prune;
  await engine.tick();
  assert.doesNotMatch(engine.error,/encountered an error/);
  engine.problems.set('recovery','recovery');engine.problems.set('engine','engine');
  engine.child={kill(){}};engine.childStarted=Date.now();engine.restartMTX=async()=>{};
  await engine.tick();
  assert(engine.problems.has('engine'));
  engine.childStarted-=11000;
  await engine.tick();
  assert(!engine.problems.has('engine')&&engine.problems.has('recovery'));
});
