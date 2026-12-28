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


for(const checkpointFailure of [false,true]){
  const label=checkpointFailure?'failed cutoff checkpoint':'successful cutoff checkpoint';
  test(`a late revision cannot record after a delayed opt-in and ${label}`,async t=>{
    diskSpace(t);
    const start=await fixture(t), engine=await start();
    const camera={status:'streaming',online:true,name:'Fixture',model:'Example'};
    engine.register(id,camera);
    engine.restartMTX=async()=>{};
    const selected={id,rtsp:false,record:true,mode:'events',categories:['person']};
    const settings={...defaults,recordingEnabled:true,cameras:[selected]};
    await engine.configure({...settings,recordingEnabled:false});

    let now=Date.now(), writes=0;
    t.mock.method(Date,'now',()=>now);
    const entered=Promise.withResolvers(), resume=Promise.withResolvers();
    const rename=fs.rename;
    const writing=t.mock.method(fs,'rename',async (from,to)=>{
      if(to===join(engine.stateDir,'settings.json')){
        if(++writes===1){
          entered.resolve();
          await resume.promise;
        }else if(checkpointFailure && writes===2)throw Object.assign(Error('Synthetic checkpoint write failure'),{code:'EIO'});
      }
      return rename(from,to);
    });
    syncBuiltinESMExports();
    t.after(()=>{writing.mock.restore();syncBuiltinESMExports();});

    const configuring=engine.configure(settings);
    // The camera gets a successful event reply under the still-disabled policy
    // while the first settings write is stalled.
    await Promise.race([entered.promise,configuring.then(()=>assert.fail('The settings write was not held'))]);
    now+=100;
    const admittedAt=now;
    const episode={id:second,start:now-1000,end:now,categories:['person']};
    try{
      assert.equal(engine.settings.recordingEnabled,false);
      await engine.events(id,[episode]);
      assert.equal(engine.jobs.size,0);
      now+=100;
    }finally{
      resume.resolve();
      await configuring;
    }
    assert.equal(engine.settings.recordingEnabled,true);
    const key=id+':person';
    const committed=JSON.parse(await readFile(join(engine.stateDir,'settings.json'),'utf8'));
    assert.equal(committed.eventEnabledAt?.[key],checkpointFailure?undefined:now);
    if(checkpointFailure)assert.match(engine.error,/settings saved/i);
    assert.equal(writes,2);

    await engine.close();
    now+=100;
    const recovered=await start();
    recovered.register(id,camera);
    assert.equal(recovered.settings.recordingEnabled,true);
    assert.ok(recovered.eventEnabledAt.get(key)>admittedAt);
    await recovered.events(id,[{...episode,end:now,firstAttempt:admittedAt}]);
    assert.equal(recovered.jobs.size,0,'The acknowledged pre-opt-in episode stays blocked after restart');

    now+=100;
    await recovered.events(id,[{...episode,start:now,end:now}]);
    assert.equal(recovered.jobs.size,1,'The recorder still accepts a fresh post-opt-in episode');
  });
}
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

async function bufferedRecording(engine,clipID,now){
  const at=now-12000;
  const file=String(Math.floor(at/1000))+'-000000.mp4';
  const dir=join(engine.pendingRoot,clipID);
  const segment=join(dir,file);
  await mkdir(dir);
  const original=Buffer.from('synthetic source fragment');
  await writeFile(segment,original);
  const job={id:clipID,cameraId:id,mode:'events',categories:['motion'],startAt:at,endAt:at+1000,eventAt:at,
    parts:[{file,at,end:at+1000}],names:new Set([file]),bytes:original.length};
  return {job,segment,original};
}

test('a failed remux preserves footage and the next eligible tick saves it',async t=>{
  diskSpace(t);
  const start=await fixture(t), engine=await start();
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {job,segment,original}=await bufferedRecording(engine,'a'.repeat(32),now);
  engine.jobs.set(job.id,job);
  let calls=0;
  engine.ffmpegRun=async args=>{
    if(args.at(-1)==='/dev/null')return; // The check for damaged parts
    if(args.includes('concat') && ++calls===1){
      await writeFile(args.at(-1),'incomplete remux output');
      throw Object.assign(Error('Synthetic ENOSPC during remux'),{code:'ENOSPC'});
    }
    await writeFile(args.at(-1),'finished output');
  };
  await engine.finalize(job);
  assert.equal(engine.clips.size,0);
  await assert.rejects(readFile(join(engine.recordingsDir,job.id+'.mp4')),{code:'ENOENT'});
  assert.deepEqual(await readFile(segment),original);
  assert.ok(engine.jobs.has(job.id));
  await engine.tick();
  assert.equal(calls,1,'An immediate tick must respect the remux retry delay');
  now+=60000;
  const finalize=engine.finalize.bind(engine);
  let publication;
  engine.finalize=job=>publication=finalize(job);
  await engine.tick();
  assert.ok(publication,'The first eligible tick did not retry the failed remux');
  await publication;
  assert.equal(calls,2);
  assert.equal(engine.clips.size,1);
  assert.deepEqual(await readdir(engine.pendingRoot),[]);
  const video=join(engine.recordingsDir,job.id+'.mp4');
  assert.equal(await readFile(video,'utf8'),'finished output');
});

test('stop and restart keep already captured segments for recovery',async t=>{
  diskSpace(t);
  const start=await fixture(t), engine=await start();
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {job,segment,original}=await bufferedRecording(engine,'a'.repeat(32),now);
  const interrupted=await bufferedRecording(engine,'b'.repeat(32),now);
  const failed=await bufferedRecording(engine,'d'.repeat(32),now);
  engine.jobs.set(failed.job.id,failed.job);
  let attempts=0;
  engine.ffmpegRun=async ()=>{attempts++;throw Error('Persistent remux failure');};
  for(let i=0;i<3;i++){
    await engine.finalize(failed.job);
    now+=60000;
  }
  assert.equal(attempts,3);
  assert.equal(engine.jobs.size,0);
  assert.deepEqual(await readFile(failed.segment),failed.original);
  await engine.tick();
  assert.equal(attempts,3,'The exhausted job was queued again');
  engine.jobs.set(job.id,job);
  const empty=join(engine.pendingRoot,'c'.repeat(32));
  await mkdir(empty);
  await engine.close();
  assert.deepEqual(await readFile(segment),original);
  const recovered=await start();
  assert.equal(recovered.clips.size,0,'Unindexed parts cannot be published automatically');
  assert.ok(recovered.problems.has('fragments'));
  assert.deepEqual(await readFile(segment),original);
  assert.deepEqual(await readFile(interrupted.segment),interrupted.original);
  assert.deepEqual(await readFile(failed.segment),failed.original);
  assert.deepEqual((await readdir(recovered.pendingRoot)).sort(),[job.id,interrupted.job.id,failed.job.id]);
});

test('clips interrupted by a restart are finished from their saved segments',async t=>{
  diskSpace(t);
  const start=await fixture(t), engine=await start();
  const selected={id,rtsp:false,record:true,mode:'events',categories:['person','vehicle']};
  engine.register(id,{status:'streaming',online:true,name:'Porch',model:'Example'});
  engine.restartMTX=async()=>{};
  engine.settings={...defaults,recordingEnabled:true,cameras:[selected]};
  await engine.tick(); // Saves the camera's name.
  const now=Date.now(), at=Math.floor(now/1000)*1000-8000;
  await engine.events(id,[{id:second,start:at,end:at,categories:['person']}]);
  await engine.events(id,[{id:second,start:at,end:at+1000,categories:['vehicle']}]);
  const [job]=engine.jobs.values();
  const segments=[];
  for(const offset of [0,2000]){
    const file=(at+offset)/1000+'-000000.mp4', path=join(engine.runDir,file);
    await writeFile(path,'part');
    segments.push({file,path,at:at+offset,end:at+offset+2000,bytes:4,closed:true});
  }
  await engine.collect(job,segments);
  // A power cut while the clip was being assembled leaves an unverified output.
  await writeFile(join(engine.pendingRoot,job.id,'output.mp4'),'cut short');
  await engine.close();

  const recovered=await start();
  assert.equal(recovered.error,'');
  assert.equal(recovered.jobBytes(),8);
  let inputs;
  recovered.ffmpegRun=async args=>{
    inputs??=await readFile(join(recovered.pendingRoot,job.id,'parts.txt'),'utf8');
    await writeFile(args.at(-1),'finished');
  };
  const finalize=recovered.finalize.bind(recovered);
  let publication;
  recovered.finalize=job=>publication=finalize(job);
  await recovered.tick();
  await publication;
  assert.equal(inputs,segments.map(row=>"file '"+row.file+"'\n").join(''));
  const row=recovered.clips.get(job.id);
  assert.deepEqual([row.name,row.mode,row.categories,row.startedAt,row.previewAvailable],
    ['Porch','events',['person','vehicle'],at,true]);
  assert.equal(await readFile(join(recovered.recordingsDir,job.id+'.mp4'),'utf8'),'finished');
  assert.equal(recovered.jobs.size,0);
  assert.equal(recovered.error,'');
  assert.deepEqual(await readdir(recovered.pendingRoot),[]);
});

test('pieces that cannot be assembled count as storage and expire with their warning',async t=>{
  diskSpace(t);
  const start=await fixture(t), engine=await start();
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {job,segment,original}=await bufferedRecording(engine,'a'.repeat(32),now);
  await engine.close();
  const recovered=await start();
  await recovered.tick();
  assert.equal(recovered.jobBytes(),job.bytes);
  assert.ok(recovered.problems.has('fragments'));
  now+=6*86400000;
  await recovered.tick();
  assert.deepEqual(await readFile(segment),original);
  now+=86400000;
  await recovered.tick();
  assert.deepEqual(await readdir(recovered.pendingRoot),[]);
  assert.equal(recovered.jobBytes(),0);
  assert.equal(recovered.problems.has('fragments'),false);
});

test('recording opt-out while promoting a segment excludes that segment',async t=>{
  diskSpace(t);
  const start=await fixture(t), engine=await start();
  const selected={id,rtsp:false,record:true,mode:'events',categories:['motion']};
  engine.register(id,{status:'streaming',online:true,name:'Fixture',model:'Example'});
  engine.settings={...defaults,recordingEnabled:true,cameras:[selected]};
  const now=Date.now(), clipID='a'.repeat(32), file=Math.floor(now/1000)+'-000000.mp4';
  const dir=join(engine.pendingRoot,clipID), source=join(engine.runDir,file), target=join(dir,file);
  const job={id:clipID,cameraId:id,mode:selected.mode,categories:selected.categories,
    startAt:now-1000,endAt:now+60000,parts:[],names:new Set(),bytes:0};
  engine.jobs.set(job.id,job);
  await mkdir(dir);
  await writeFile(source,'source');
  const entered=Promise.withResolvers(), resume=Promise.withResolvers();
  const rename=fs.rename;
  const promotion=t.mock.method(fs,'rename',async (from,to)=>{
    if(to===target){entered.resolve();await resume.promise;}
    return rename(from,to);
  });
  syncBuiltinESMExports();
  t.after(()=>{promotion.mock.restore();syncBuiltinESMExports();});
  engine.ticking=true; // Keep configure from starting maintenance during the held promotion.
  const copying=engine.collect(job,[{path:source,file,at:now,end:now+60000,bytes:6,closed:true}]);
  try{
    await Promise.race([entered.promise,copying.then(()=>assert.fail('The copy did not reach promotion'))]);
    await engine.configure({...defaults,cameras:[selected]});
  }finally{
    resume.resolve();
    engine.ticking=false;
    await copying;
  }
  assert.ok(job.retiredAt<now+60000);
  assert.deepEqual(job.parts,[]);
  assert.deepEqual(await readdir(dir),['job.json']);
});

for (const limit of ['free space', 'library budget', 'clip size', 'filesystem quota']) {
  test(`preserve the captured prefix when a later copy exceeds ${limit}`,async t=>{
    let free=10_000_000_000;
    diskSpace(t,()=>free);
    const start=await fixture(t), engine=await start();
    let now=Date.now();
    t.mock.method(Date,'now',()=>now);
    const {job,segment,original}=await bufferedRecording(engine,'c'.repeat(32),now);
    const previous=await clip(engine,'1',now-20_000);
    job.endAt=now+60_000; // The recorder must not wait for the original post-roll.
    engine.jobs.set(job.id,job);
    engine.settings={...defaults,maxStorageGB:1,autoOverwrite:false};
    const prefix=job.parts[0];
    const file=Math.floor(now/1000)+'-000000.mp4', later=join(engine.runDir,file);
    await writeFile(later,original);
    if(limit==='free space')free=5_000_000_000+original.length-1;
    if(limit==='library budget')previous.storageBytes=1_000_000_000-job.bytes;
    if(limit==='filesystem quota'){
      const copyFile=fs.copyFile;
      const copying=t.mock.method(fs,'copyFile',async (source,target)=>{
        if(source!==later)return copyFile(source,target);
        await writeFile(target,'incomplete segment');
        throw Object.assign(Error('Synthetic quota failure'),{code:'EDQUOT'});
      });
      syncBuiltinESMExports();
      t.after(()=>{copying.mock.restore();syncBuiltinESMExports();});
    }
    const refused={path:later,file,at:now,end:now+1000,
      bytes:limit==='clip size'?256*1024**2:original.length,closed:true};
    engine.segments=async()=>[refused];
    await engine.collect(job,[refused]);
    assert.deepEqual(await readFile(segment),original);
    assert.deepEqual((await readdir(join(engine.pendingRoot,job.id))).filter(name=>name!=='job.json'),[prefix.file]);

    const calls=[];
    engine.ffmpegRun=async args=>{
      if(args.at(-1)!=='/dev/null')calls.push(args);
      const inputs=await readFile(join(engine.pendingRoot,job.id,'parts.txt'),'utf8');
      assert.equal(inputs,"file '"+prefix.file+"'\n");
      await writeFile(args.at(-1),original);
    };
    const finalize=engine.finalize.bind(engine);
    let publication;
    engine.finalize=job=>publication=finalize(job);
    if(limit==='free space'){
      await engine.tick();
      await publication;
      assert.equal(calls.length,0,'Remux must defer if writing scratch would consume the reserve');
      assert.deepEqual(await readFile(segment),original);
      free=10_000_000_000;
      await engine.tick();
      await publication;
      assert.equal(calls.length,0,'A headroom retry must respect its delay');
      now+=15_000;
    }
    await engine.tick();
    assert.ok(publication,'The captured prefix was not queued for finalization');
    await publication;
    assert.equal(calls.length,1,'A constrained remux should skip optional derivatives');
    assert.equal(engine.clips.get(job.id).startedAt,prefix.at);
    assert.equal(engine.clips.get(job.id).endedAt,prefix.end);
    assert.deepEqual(await readFile(join(engine.recordingsDir,job.id+'.mp4')),original);
    assert.equal(await readFile(join(engine.recordingsDir,previous.id+'.mp4'),'utf8'),'synthetic');
  });
}

test('a continuous clip sealed by quota does not repeat its captured prefix',async t=>{
  diskSpace(t);
  const start=await fixture(t), engine=await start();
  const now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {job,segment,original}=await bufferedRecording(engine,'c'.repeat(32),now+10_000);
  job.mode='continuous';
  job.categories=[];
  job.endAt=now+60_000;
  engine.jobs.set(job.id,job);
  engine.register(id,{status:'streaming',online:true,name:'Fixture',model:'Example'});
  engine.settings={...defaults,recordingEnabled:true,cameras:[{id,record:true,mode:'continuous',categories:[]}]};
  engine.restartMTX=async()=>{};
  engine.ffmpegRun=async args=>writeFile(args.at(-1),original);
  const prefix=job.parts[0];
  const savedSource=join(engine.runDir,prefix.file);
  await cp(segment,savedSource);
  const file=Math.floor(now/1000)+'-000000.mp4', source=join(engine.runDir,file);
  await writeFile(source,original);
  const next={file,path:source,at:prefix.end,end:prefix.end+2000,bytes:original.length,closed:true};
  await engine.collect(job,[{...next,bytes:256*1024**2}]);
  const finalize=engine.finalize.bind(engine);
  let publication;
  engine.finalize=job=>publication=finalize(job);
  engine.segments=async()=>[];
  await engine.tick();
  assert.ok(publication);
  await publication;
  assert.equal(engine.clips.get(job.id).endedAt,prefix.end);
  engine.segments=async()=>[{...prefix,path:savedSource,bytes:original.length,closed:true},next];
  await engine.tick();
  const [active]=engine.jobs.values();
  assert.ok(active.startAt>=prefix.end,'The next clip restarted inside the saved prefix');
  assert.deepEqual(active.parts.map(part=>part.file),[file]);
});

test('temporary remux allocation does not make cleanup evict another clip',async t=>{
  let free=10_000_000_000;
  diskSpace(t,()=>free);
  const start=await fixture(t), engine=await start();
  const now=Date.now(), previous=await clip(engine,'1',now-20_000);
  const {job,original}=await bufferedRecording(engine,'c'.repeat(32),now);
  engine.jobs.set(job.id,job);
  const copying=Promise.withResolvers(), resume=Promise.withResolvers();
  engine.ffmpegRun=async args=>{
    if(args.includes('concat')){
      free=5_000_000_000+256*1024**2-1;
      copying.resolve();
      await resume.promise;
      free=10_000_000_000;
    }
    await writeFile(args.at(-1),original);
  };
  const publication=engine.finalize(job);
  try{
    await Promise.race([copying.promise,publication.then(()=>assert.fail('The remux was not started'))]);
    await engine.prune();
  }finally{
    resume.resolve();
    await publication;
  }
  assert.ok(engine.clips.has(job.id));
  assert.ok(engine.clips.has(previous.id));
  assert.equal(await readFile(join(engine.recordingsDir,previous.id+'.mp4'),'utf8'),'synthetic');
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

test('losing recorder settings cannot enable automatic deletion on an existing vault',async t=>{
  diskSpace(t,()=>5_200_000_000); // Below the cleanup threshold, above the recording reserve.
  const start=await fixture(t), engine=await start();
  assert.equal(engine.settings.autoOverwrite,true,'An empty vault still gets the installation default');
  await engine.configure({...defaults,autoOverwrite:false});
  const original=await clip(engine,'1');
  const ready={...original,id:'2'.repeat(32),startedAt:2000,endedAt:3000};
  await pendingClip(engine,ready);
  await engine.close();
  await rm(join(engine.stateDir,'settings.json'));
  const recovered=await start();
  await recovered.tick();
  assert.equal(recovered.clips.size,2);
  assert.equal(recovered.settings.autoOverwrite,false);
  assert.equal(await readFile(join(engine.recordingsDir,original.id+'.mp4'),'utf8'),'synthetic');
  assert.equal(await readFile(join(engine.recordingsDir,ready.id+'.mp4'),'utf8'),'different');
  await assert.rejects(readFile(join(engine.stateDir,'settings.json')),{code:'ENOENT'});
  await recovered.configure({...recovered.settings,autoOverwrite:true});
  assert.equal(recovered.clips.size,0,'The owner can explicitly restore automatic cleanup');
});

for(const autoOverwrite of [true,false]){
  test('an existing library honors saved overwrite '+autoOverwrite+' after a restart',async t=>{
    diskSpace(t,()=>5_200_000_000);
    const start=await fixture(t), engine=await start();
    await engine.configure({...defaults,autoOverwrite});
    const original=await clip(engine,'1');
    await engine.close();
    const recovered=await start();
    assert.equal(recovered.settings.autoOverwrite,autoOverwrite);
    await recovered.tick();
    assert.equal(recovered.clips.has(original.id),!autoOverwrite);
  });
}

test('unpublished fragments alone prevent the fresh-install overwrite default',async t=>{
  const start=await fixture(t), engine=await start();
  const dir=join(engine.pendingRoot,'f'.repeat(32));
  await mkdir(dir);
  await writeFile(join(dir,'job.json'),JSON.stringify({cameraId:id,mode:'continuous',startAt:0,categories:[]}));
  await writeFile(join(dir,Math.floor(Date.now()/1000)+'-000000.mp4'),'synthetic');
  await engine.close();
  const recovered=await start();
  assert.equal(recovered.clips.size,0);
  assert.equal(recovered.jobs.size,1);
  assert.equal(recovered.settings.autoOverwrite,false);
});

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
