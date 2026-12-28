import assert from 'node:assert/strict';
import {mock,test} from 'node:test';
import {syncBuiltinESMExports} from 'node:module';
import fs, {cp, mkdtemp, readFile, writeFile, mkdir, readdir, rm} from 'node:fs/promises';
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
  return async (recordingsDir=options.recordingsDir)=>{
    const engine=await new MediaEngine({...options,recordingsDir}).init();
    clearInterval(engine.timer);
    t.after(()=>engine.close());
    return engine;
  };
}

function diskSpace(t,available=()=>10_000_000_000){
  const disk=mock.method(fs,'statfs',async()=>({bsize:1,bavail:available()}));
  syncBuiltinESMExports();
  t.after(()=>{disk.mock.restore();syncBuiltinESMExports();});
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

test('a failed marker write preserves the completed video for manual recovery',async t=>{
  const start=await fixture(t), engine=await start();
  const job={id:'e'.repeat(32),cameraId:id,mode:'continuous',categories:[],startAt:0,parts:[{file:'part.mp4',at:0,end:1000}]};
  const dir=join(engine.pendingRoot,job.id);
  await mkdir(dir);
  await mkdir(join(dir,'ready.json.tmp'));
  engine.jobs.set(job.id,job);
  engine.ffmpegRun=async args=>writeFile(args.at(-1),'synthetic');
  await engine.finalize(job);
  await engine.close();
  const next=await start();
  assert.equal(next.clips.size,0);
  assert.ok(next.problems.has('recovery'));
  assert.equal(await readFile(join(dir,'output.mp4'),'utf8'),'synthetic');
});

test('restart during thumbnail generation recovers the completed video without a partial thumbnail',async t=>{
  const start=await fixture(t), engine=await start();
  const job={id:'d'.repeat(32),cameraId:id,mode:'continuous',categories:[],startAt:0,parts:[{file:'part.mp4',at:0,end:1000}]};
  await mkdir(join(engine.pendingRoot,job.id));
  engine.jobs.set(job.id,job);
  // Take the exact on-disk state during the second FFmpeg command, before it exits.
  const interrupted=join(engine.runDir,'interrupted');
  engine.ffmpegRun=async args=>{
    await writeFile(args.at(-1),'synthetic');
    if(args.includes('-frames:v'))await cp(engine.recordingsDir,interrupted,{recursive:true});
  };
  await engine.finalize(job);
  await engine.close();
  const recovered=await start(interrupted);
  assert.equal(recovered.clips.size,1);
  assert.equal(recovered.clipBytes(),9);
  assert.equal(await readFile(join(interrupted,job.id+'.mp4'),'utf8'),'synthetic');
  assert.deepEqual((await readdir(interrupted)).sort(),['.pending',job.id+'.json',job.id+'.mp4']);
  assert.deepEqual(await readdir(recovered.pendingRoot),[]);
});

async function clip(engine,name,startedAt=0,write=true){
  const row={id:name.repeat(32),cameraId:id,name:'Example',startedAt,endedAt:startedAt+1000,categories:[],mode:'continuous',bytes:9};
  if(write)await writeFile(join(engine.recordingsDir,row.id+'.mp4'),'synthetic');
  for(const suffix of ['.json','.jpg','.preview.mp4'])await writeFile(join(engine.recordingsDir,row.id+suffix),JSON.stringify(row));
  engine.clips.set(row.id,row);
  return row;
}

async function pendingClip(engine,row){
  const dir=join(engine.pendingRoot,row.id);
  await mkdir(dir);
  await writeFile(join(dir,'output.mp4'),'different');
  await writeFile(join(dir,'ready.json'),JSON.stringify(row));
  return dir;
}

test('damaged clip sizes or times cannot evict recordings or erase the original files',async t=>{
  diskSpace(t);
  const start=await fixture(t), engine=await start();
  const valid=await clip(engine,'1',12.345);
  const bad=[{bytes:undefined},{bytes:220_000_000_000},{startedAt:'1000'},{endedAt:null},{endedAt:999}];
  for(const [i,changes] of bad.entries()){
    const row=await clip(engine,String(i+2),1000);
    await writeFile(join(engine.recordingsDir,row.id+'.json'),JSON.stringify({...row,...changes}));
  }
  const before=await readdir(engine.recordingsDir);
  await engine.close();
  const next=await start();
  await next.prune();
  assert.deepEqual([...next.clips.keys()],[valid.id]);
  assert.ok(next.problems.has('recovery'));
  assert.deepEqual((await readdir(next.recordingsDir)).sort(),before.sort());
  for(const file of before.filter(file=>file.endsWith('.mp4')&&!file.endsWith('.preview.mp4')))
    assert.equal(await readFile(join(next.recordingsDir,file),'utf8'),'synthetic');
});

test('published and pending storage estimates cannot force eviction on restart',async t=>{
  diskSpace(t);
  const start=await fixture(t), engine=await start();
  const old=await clip(engine,'1'), published=await clip(engine,'2',1000);
  const suspect={...published,storageBytes:220_000_000_000,previewAvailable:true};
  await writeFile(join(engine.recordingsDir,published.id+'.json'),JSON.stringify(suspect));
  const pending={...suspect,id:'3'.repeat(32),startedAt:2000,endedAt:3000};
  const dir=await pendingClip(engine,pending);
  for(const base of [join(engine.recordingsDir,published.id),join(dir,'output')]){
    await writeFile(base+'.jpg','still');
    await writeFile(base+'.preview.mp4','preview');
  }
  await engine.close();
  const recovered=await start();
  await recovered.prune();
  assert.equal(recovered.clips.size,3);
  assert.ok(recovered.clips.has(old.id));
  for(const row of [published,pending])assert.equal(recovered.clips.get(row.id).storageBytes,9+5+7);
  assert.deepEqual(await readdir(recovered.pendingRoot),[]);
});

test('invalid recovery markers leave their video untouched for manual recovery',async t=>{
  const start=await fixture(t), engine=await start();
  const old=await clip(engine,'1');
  const size=await pendingClip(engine,{...old,id:'2'.repeat(32),bytes:9000});
  const times=await pendingClip(engine,{...old,id:'3'.repeat(32),endedAt:-1});
  await engine.close();
  const next=await start();
  assert.deepEqual([...next.clips.keys()],[old.id]);
  assert.ok(next.problems.has('recovery'));
  for(const dir of [size,times])assert.equal(await readFile(join(dir,'output.mp4'),'utf8'),'different');
});

test('a pending video never replaces a published one or gets discarded on an ID collision',async t=>{
  const start=await fixture(t), engine=await start();
  const indexed=await clip(engine,'1'), orphan=await clip(engine,'2');
  await rm(join(engine.recordingsDir,orphan.id+'.json'));
  for(const row of [indexed,orphan])await pendingClip(engine,row);
  await engine.close();
  const next=await start();
  assert.deepEqual([...next.clips.keys()],[indexed.id]);
  assert.ok(next.problems.has('recovery'));
  for(const row of [indexed,orphan]){
    assert.equal(await readFile(join(next.recordingsDir,row.id+'.mp4'),'utf8'),'synthetic');
    assert.equal(await readFile(join(next.pendingRoot,row.id,'output.mp4'),'utf8'),'different');
    assert.deepEqual(JSON.parse(await readFile(join(next.pendingRoot,row.id,'ready.json'),'utf8')),row);
  }
});

test('invalid storage totals stop deletion even when the age limit has passed',async t=>{
  let available=10_000_000_000;
  diskSpace(t,()=>available);
  const start=await fixture(t), engine=await start();
  const old=await clip(engine,'1');
  engine.settings.retentionDays=1;
  engine.jobs.set('bad',{bytes:NaN});
  await assert.rejects(engine.prune(),/accounting/);
  engine.jobs.clear();
  available=NaN;
  await assert.rejects(engine.prune(),/accounting/);
  assert.ok(engine.clips.has(old.id));
  assert.equal(await readFile(join(engine.recordingsDir,old.id+'.mp4'),'utf8'),'synthetic');
});

test('deletion keeps the index until optional media has been removed',async t=>{
  const start=await fixture(t), engine=await start();
  const gone=await clip(engine,'6'), base=join(engine.recordingsDir,gone.id);
  // A directory in place of the poster interrupts unlink after the main video.
  await rm(base+'.jpg');
  await mkdir(base+'.jpg');
  await assert.rejects(engine.removeClip(gone.id));
  await assert.rejects(readFile(base+'.mp4'),{code:'ENOENT'});
  assert.deepEqual(JSON.parse(await readFile(base+'.json','utf8')),gone);
  await engine.close();
  await rm(base+'.jpg',{recursive:true});
  const next=await start();
  assert.deepEqual(await readdir(next.recordingsDir),['.pending']);
});

test('an owner deletion during automatic cleanup frees space without sacrificing a third clip',async t=>{
  const start=await fixture(t), engine=await start();
  for(let n=1;n<=4;n++)await clip(engine,String(n),n*1000);
  const reserve=5_000_000_000+256*1024**2;
  // Each removal frees nine bytes. Fifteen bytes below the reserve requires two removals.
  diskSpace(t,()=>reserve-15+9*(4-engine.clips.size));
  const remove=engine.deleteFiles.bind(engine);
  engine.deleteFiles=async key=>{
    if(key==='1'.repeat(32))await engine.removeClip('2'.repeat(32));
    await remove(key);
  };
  await engine.prune();
  await engine.prune();
  assert.deepEqual([...engine.clips.keys()],['3'.repeat(32),'4'.repeat(32)]);
});

for(const stage of ['disk measurement','vault check','owner unlink']){
  test('cleanup gives priority to an owner deletion during '+stage,async t=>{
    const start=await fixture(t), engine=await start();
    const first=await clip(engine,'1'), second=await clip(engine,'2',1000);
    const reserve=5_000_000_000+256*1024**2;
    const inside=Promise.withResolvers(), resume=Promise.withResolvers();
    const pause=async()=>{inside.resolve();await resume.promise;};
    const free=()=>reserve-5+(2-engine.clips.size)*9; // Removing either clip is sufficient.
    const disk=mock.method(fs,'statfs',async()=>{
      const bavail=free();
      if(stage==='disk measurement')await pause();
      return {bsize:1,bavail};
    });
    syncBuiltinESMExports();
    t.after(()=>{disk.mock.restore();syncBuiltinESMExports();});
    if(stage==='vault check'){
      let checks=0;
      engine.ensureVault=async()=>{if(++checks===2)await pause();};
    }
    const remove=engine.deleteFiles.bind(engine);
    if(stage==='owner unlink')engine.deleteFiles=async id=>{
      if(id===second.id)await pause();
      await remove(id);
    };
    const ownerFirst=stage==='owner unlink';
    const pending=ownerFirst?engine.removeClip(second.id):engine.prune();
    try{
      await inside.promise;
      if(ownerFirst)await engine.prune();
      else await engine.removeClip(second.id);
    }finally{resume.resolve();await pending;}
    await engine.prune();
    assert.deepEqual([...engine.clips.keys()],[first.id]);
    assert.equal(await readFile(join(engine.recordingsDir,first.id+'.mp4'),'utf8'),'synthetic');
  });
}

test('saving overwrite off during the final vault check cancels pending eviction',async t=>{
  const start=await fixture(t), engine=await start();
  const first=await clip(engine,'1'), second=await clip(engine,'2',1000);
  diskSpace(t,()=>5_000_000_000+256*1024**2-5+(2-engine.clips.size)*9);
  const inside=Promise.withResolvers(), resume=Promise.withResolvers();
  let checks=0;
  engine.ensureVault=async()=>{if(++checks===2){inside.resolve();await resume.promise;}};
  const pending=engine.prune();
  try{
    await inside.promise;
    await engine.configure({...defaults,autoOverwrite:false});
  }finally{resume.resolve();await pending;}
  assert.deepEqual([...engine.clips.keys()],[first.id,second.id]);
  assert.equal(await readFile(join(engine.recordingsDir,first.id+'.mp4'),'utf8'),'synthetic');
  await engine.configure(defaults);
  assert.deepEqual([...engine.clips.keys()],[second.id]);
});

test('removing a camera during admission cancels the rest of the event batch',async t=>{
  diskSpace(t);
  const start=await fixture(t), engine=await start();
  engine.register(id,{name:'Test',model:'Example',online:true,status:'streaming'});
  engine.settings={...defaults,recordingEnabled:true,cameras:[{id,record:true,mode:'events',categories:['person']}]};
  const now=Date.now(), event={id,start:now-1000,end:now,categories:['person']};
  const pending=engine.events(id,[event,{...event,id:second}]);
  engine.settings={...engine.settings,cameras:[]};
  await pending;
  assert.equal(engine.jobs.size,0);
  assert.deepEqual(await readdir(engine.pendingRoot),[]);
});

test('simultaneous camera events respect the pending job limit without leaking directories',async t=>{
  diskSpace(t);
  const start=await fixture(t), engine=await start();
  const cameras=Array.from({length:30},(_,i)=>({
    id:i.toString(16).padStart(64,'0'),record:true,mode:'events',rtsp:false,categories:['person'],
  }));
  for(const camera of cameras)engine.register(camera.id,{name:'Test',model:'Example',online:true,status:'streaming'});
  engine.settings={...defaults,recordingEnabled:true,cameras};
  const now=Date.now(), event={id,start:now-1000,end:now,categories:['person']};
  await Promise.all(cameras.map(camera=>engine.events(camera.id,[event])));
  assert.equal(engine.jobs.size,24);
  assert.deepEqual(new Set(await readdir(engine.pendingRoot)),new Set(engine.jobs.keys()));
});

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
