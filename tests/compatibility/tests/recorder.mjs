// Exercise the downstream recorder independently of the Accfactory source adapter.
// All state and media are disposable. No MediaMTX server or socket is started.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {demandFixture} from './demand.mjs';

const a = 'a'.repeat(64), b = 'b'.repeat(64);
const camera = {name:'Test camera', model:'Synthetic', online:true, status:'streaming'};
const selection = {id:a, rtsp:false, record:true, mode:'events', categories:['person','animal']};
const settings = {recordingEnabled:true, rtspEnabled:false, autoOverwrite:false, maxStorageGB:1,
  retentionDays:0, cameras:[selection]};
const json = async path => JSON.parse(await readFile(path,'utf8'));
const exec = (cwd, command, args) => execFileSync(command, args, {
  cwd, timeout:30000, stdio:['ignore','pipe','pipe'], encoding:'utf8',
});
const probe = (dir, file) => JSON.parse(exec(dir, 'ffprobe', [
  '-v','error','-show_entries','stream=codec_name,codec_type,channels,width,avg_frame_rate:format=duration','-of','json',file,
]));

export async function loadEngine(dir, starnest) {
  const source = join(starnest, 'runtime');
  await copyFile(join(source,'media-common.mjs'),join(dir,'media-common.mjs'));
  let code = await readFile(join(source,'media-engine.mjs'),'utf8');
  const io = JSON.stringify(new URL('./recorder-io.mjs',import.meta.url).href);
  for (const module of ['node:fs/promises','node:child_process','node:os']) {
    const needle = "from '" + module + "'";
    assert.equal(code.split(needle).length, 2, 'Unexpected MediaEngine import ' + module);
    code = code.replace(needle,'from ' + io);
  }
  const path = join(dir, 'media-engine.mjs');
  await writeFile(path, 'import {process} from ' + io + ';\n' + code);
  return (await import(pathToFileURL(path))).MediaEngine;
}

export async function run({root, starnest, check}) {
  const dir = await mkdtemp(join(root, 'recorder-'));
  const MediaEngine = await loadEngine(dir,starnest);
  async function withEngine(id, name, test) {
    await check(id,name,async () => {
      const work = await mkdtemp(join(dir,'case-'));
      const paths = {
        stateDir:join(work,'state'), recordingsDir:join(work,'recordings'), runDir:join(work,'run'),
        bufferRoot:join(work,'buffer'), tlsKey:join(work,'test.key'), tlsCert:join(work,'test.crt'),
        nodeBinary:process.execPath, demandScript:join(starnest,'runtime','media-demand.mjs'),
        binary:'mock-mediamtx', ffmpeg:'ffmpeg', test:true,
      };
      const e = await new MediaEngine(paths).init();
      clearInterval(e.timer); // Advance ticks explicitly.
      try {
        e.register(a,camera);
        await test(e,work,paths);
      } finally { await e.close(); }
    });
  }

  await withEngine('recording.defaults','Both masters default off and invalid changes leave settings intact',async e => {
    assert.equal(e.settings.recordingEnabled, false);
    assert.equal(e.settings.rtspEnabled, false);
    assert.equal(e.register(a,camera).wanted, false);
    await assert.rejects(e.configure({...settings,cameras:[{...selection,id:b}]}),/known camera/);
    await assert.rejects(e.configure({...settings,cameras:[{...selection,categories:[]}]}),/one event category/);
    assert.equal(e.settings.recordingEnabled, false);
    assert.equal(e.child,null);
    // Use a separate instance solely for the real production configuration gate.
    const locked = new MediaEngine({stateDir:e.stateDir,runDir:e.runDir,recordingsDir:e.recordingsDir,
      bufferRoot:e.bufferRoot, binary:'mock-mediamtx',test:false});
    locked.register(a,camera);
    await assert.rejects(locked.configure(settings), /encrypted recording storage/);
  });

  await withEngine('recording.admission','Unavailable cameras leave startup capacity for recording and RTSPS',async e => {
    const idle={...camera,status:'idle'};
    assert.throws(()=>e.register(a,{...idle,canStart:'false'}),/Invalid camera registration/);
    e.register(a,idle);
    e.register(b,idle);
    for (const mode of ['events','continuous','rtsps']) {
      const rtsp=mode==='rtsps';
      const cameras=[a,b].map(id=>({...selection,id,rtsp,record:!rtsp,mode:rtsp?'events':mode}));
      await e.configure({...settings,cameras,recordingEnabled:!rtsp,rtspEnabled:rtsp});
      if (rtsp) for (const id of [a,b]) e.demand.set(id,new Map([['reader',performance.now()+10000]]));
      e.lastAdmission=0;
      assert.equal(e.register(a,{...idle,online:false}).wanted,false);
      assert.equal(e.register(a,{...idle,canStart:false}).wanted,false);
      assert.equal(e.lastAdmission,0);
      assert.equal(e.register(b,{...idle,canStart:true}).wanted,true);
      assert.equal(e.register(a,idle).wanted,false);
      assert.equal(e.cameras.get(a).status,'capacity');
      e.lastAdmission=Date.now()-2000;
      e.availableMemory=50*1024*1024-1;
      assert.equal(e.register(a,idle).wanted,false);
      assert.equal(e.register(b,camera).wanted,true);
      e.availableMemory++;
      assert.equal(e.register(a,idle).wanted,true); // Legacy helper with no canStart.
    }
  });

  await withEngine('recording.events','Activity selection, stale events, revisions, deduplication and ±8 s padding',async e => {
    await e.configure(settings);
    assert.equal(e.register(a,camera).wanted,true);
    const config = await json(join(e.runDir,'mediamtx.json'));
    assert.equal(config.paths[a].record,true);
    assert.equal(config.paths[a].recordFormat,'fmp4');
    assert.equal(config.paths[a].recordDeleteAfter,'30s');
    assert.equal(config.paths[a].runOnDemand,'');
    assert.equal(config.rtspEncryption,'no');
    assert.equal(config.authInternalUsers.length,1);
    const now = Date.now();
    const event = {id:a,start:now-3000,end:now-2000,categories:['person']};
    await e.events(a,[{...event,categories:['vehicle']},{...event,start:now-45000,end:now-40000}]);
    assert.equal(e.jobs.size,0);
    await e.events(a,[event,event]);
    const [job] = e.jobs.values();
    assert.equal(e.jobs.size,1);
    assert.equal(job.startAt,event.start-8000);
    assert.equal(job.endAt,event.end+8000);
    await e.events(a,[{...event,end:now-500},{...event,id:b,categories:['animal-dog']}]);
    assert.equal(e.jobs.size,1);
    assert.equal(job.endAt,now-500+8000);
    assert.deepEqual(job.categories,['person','animal']);
    // An earlier press can arrive in another response after the newer one.
    await e.events(a,[{...event,start:now-8000,end:now-8000}]);
    assert.equal(e.jobs.size,1);
    assert.equal(job.startAt,now-16000);
    assert.equal(job.eventAt,now-8000);
    assert.equal(job.endAt,now-500+8000);
    await e.finalize(job);
    assert.equal(e.clips.size,0);
    assert.match(e.error,/without buffered video/);

    const retry = {...event,start:now-1000,end:now};
    const create = e.createJob;
    e.createJob = async () => { e.createJob=create; throw Error('Temporary admission failure'); };
    await assert.rejects(e.events(a,[retry]),/Temporary admission failure/);
    await e.events(a,[retry]);
    assert.equal(e.jobs.size,1,'Failed admission must not suppress an identical retry');
  });

  await withEngine('recording.event-retry','Serialize retries during slow admission without losing a later classification',async e => {
    await e.configure(settings);
    const now=Date.now(), entered=Promise.withResolvers(), resume=Promise.withResolvers();
    const press={id:a,start:now-3000,end:now-2000,categories:['person']};
    const revision={...press,end:now,categories:['person','animal']};
    const check=e.ensureVault;
    e.ensureVault=async () => { e.ensureVault=check; entered.resolve(); await resume.promise; };
    const first=e.events(a,[press]);
    await entered.promise;
    const second=e.events(a,[revision]);
    try { await setImmediate(); } finally { resume.resolve(); }
    await Promise.all([first,second]);
    assert.equal(e.jobs.size,1,'Two overlapping requests created two recordings');
    const [job]=e.jobs.values();
    assert.equal(job.startAt,press.start-8000);
    assert.equal(job.endAt,revision.end+8000);
    assert.deepEqual(job.categories,revision.categories);
    await e.discard(job);
    await e.events(a,[{...revision,categories:['animal','person']}]);
    assert.equal(e.jobs.size,0,'Category order replayed a completed event');

    const blocked=Promise.withResolvers(), release=Promise.withResolvers();
    e.ensureVault=async () => { e.ensureVault=check; blocked.resolve(); await release.promise; };
    const fresh={...press,id:b};
    const saving=e.events(a,[fresh]);
    await blocked.promise;
    const queued=e.events(a,[{...revision,id:b}]);
    try {
      await assert.rejects(e.events(a,[fresh]),{status:409});
      await e.configure({...settings,recordingEnabled:false});
      await e.configure(settings);
    } finally { release.resolve(); }
    await Promise.all([saving,queued]);
    assert.equal(e.jobs.size,0,'A queued revision survived an opt-out');
    await e.events(a,[{...fresh,firstAttempt:now}]);
    assert.equal(e.jobs.size,0,'A rejected IPC retry survived an opt-out');
    await e.events(a,[{...fresh,start:now-500,end:now}]);
    assert.equal(e.jobs.size,1,'A new event after opt-in must still record');
  });

  await withEngine('recording.catalog','Persist changes arriving during a catalog write and retry failed writes',async e => {
    const rows=e.cameraRows.bind(e);
    const now=Date.now(), file=join(e.stateDir,'cameras.json');
    let event;
    e.cameraRows=() => {
      const snapshot=rows();
      e.cameraRows=rows;
      queueMicrotask(() => {
        e.register(a,{...camera,name:'Renamed'});
        event=e.events(a,[{id:a,start:now,end:now,categories:['person']}]);
      });
      return snapshot;
    };
    await e.tick();
    await event;
    await e.tick();
    const [stored]=await json(file);
    assert.equal(stored.name,'Renamed');
    assert.deepEqual(stored.categories,['person']);
    await mkdir(file+'.tmp');
    e.register(b,camera);
    await e.tick();
    assert.ok(e.problems.has('tick'));
    await rm(file+'.tmp',{recursive:true});
    await e.tick();
    assert.equal((await json(file)).length,2);
    assert.ok(!e.problems.has('tick'));
  });

  await withEngine('recording.pressure','Copy authorized parts before clearing a full memory buffer',async e => {
    e.register(b,camera);
    await e.configure({...settings,cameras:[selection,{...selection,id:b}]});
    const now=Date.now();
    await e.events(b,[{id:b,start:now-4000,end:now,categories:['person']}]);
    await e.events(a,[{id:a,start:now-4000,end:now,categories:['person']}]);
    const [blocked,job]=e.jobs.values();
    const collect=e.collect.bind(e);
    e.collect=async (item,segments) => {
      if (item===blocked) throw Error('Synthetic copy failure');
      await collect(item,segments);
    };
    const dir=join(e.bufferRoot,a);
    await mkdir(dir);
    const first=Math.floor(now/1000)-6;
    const names=[first,first+2,first+4].map(t=>t+'-000000.mp4');
    for (const name of names) await writeFile(join(dir,name),name);
    const read=e.segments.bind(e);
    e.segments=async id=>id===b ? [{closed:false,bytes:41*1024*1024}] : read(id);
    await e.tick();
    assert.equal(e.child,null);
    assert.ok((await e.status()).engine.paused);
    assert.ok(e.problems.has('tick'));
    assert.deepEqual(job.parts.map(p=>p.file),names.slice(0,2));
    for (const name of names.slice(0,2)) {
      assert.equal(await readFile(join(e.pendingRoot,job.id,name),'utf8'),name);
      await assert.rejects(stat(join(dir,name)),{code:'ENOENT'});
    }
    assert.equal(await readFile(join(dir,names[2]),'utf8'),names[2]);
  });

  await withEngine('recording.publisher-timeout','Preserve the last closed part without scheduling work for a lost publisher',async e => {
    await e.configure(settings);
    const now=Date.now(), time=Math.floor(now/1000)-16;
    const folder=join(e.bufferRoot,a), file=time+'-000000.mp4';
    await mkdir(folder);
    await writeFile(join(folder,file),'last');
    await utimes(join(folder,file),time+2,time+2);
    const start=time*1000+1000;
    await e.events(a,[{id:a,start,end:start,categories:['person']}]);
    let saved;
    e.finalize=async job=>{ saved=job.parts.map(p=>p.file); };
    await e.tick();
    assert.equal(saved,undefined,'Discarded a job while its last segment could still be open');
    e.cameras.get(a).lastSeen=now-16000;
    await e.tick();
    assert.equal(e.cameraRows()[0].status,'waiting');
    assert.deepEqual(saved,[file]);
    await e.configure({...settings,cameras:[{...selection,mode:'continuous'}]});
    assert.ok(![...e.jobs.values()].some(j=>j.mode==='continuous'));
    e.register(a,camera);
    await e.tick();
    assert.equal([...e.jobs.values()].filter(j=>j.mode==='continuous').length,1);
  });

  await withEngine('recording.continuous','Continuous mode schedules one minute and pauses under buffer pressure',async e => {
    await e.configure({...settings,cameras:[{...selection,mode:'continuous'}]});
    await e.tick();
    assert.equal(e.jobs.size,1);
    const [job] = e.jobs.values();
    assert.equal(job.mode,'continuous');
    assert.equal(job.endAt-job.startAt,60000);
    e.segments = async () => [{closed:false,bytes:41*1024*1024}];
    await e.tick();
    assert.match(e.error,/memory buffer limit/);
    assert.equal(e.register(a,camera).wanted,false);
    assert.equal((await e.status()).engine.paused,true);
  });

  await withEngine('recording.revocation','End superseded jobs at the settings change and never revive them',async (e,work) => {
    await e.configure({...settings,cameras:[{...selection,mode:'continuous'}]});
    const [continuous] = e.jobs.values();
    const path = join(work,'part.mp4');
    await writeFile(path,'sample');
    const now = Date.now();
    const part = (file,at,end) => ({path,file,at,end,closed:true,bytes:6});
    await e.collect(continuous,[part('before.mp4',now-2000,now-500)]);
    await e.configure(settings);
    const cutoff = Date.now();
    await e.collect(continuous,[
      part('crossing.mp4',now-500,cutoff+1000),part('after.mp4',cutoff+1000,cutoff+3000),
    ]);
    assert.deepEqual(continuous.parts.map(p=>p.file),['before.mp4']);
    assert.ok(continuous.endAt<=cutoff);
    assert.equal(await readFile(join(e.pendingRoot,continuous.id,'before.mp4'),'utf8'),'sample');

    const event = {id:a,start:now,end:now,categories:['person']};
    await e.events(a,[event]);
    const first = [...e.jobs.values()].find(job=>job.mode==='events');
    await e.configure({...settings,cameras:[{...selection,categories:['animal']}]});
    const stopped = first.endAt;
    assert.ok(stopped<=Date.now());
    await e.configure(settings);
    await e.events(a,[{...event,id:b}]);
    assert.equal(first.endAt,stopped);
    const active = [...e.jobs.values()].find(job=>job.mode==='events' && job!==first);
    assert.ok(active && active.endAt>Date.now());
    await e.configure({...settings,recordingEnabled:false});
    assert.ok(active.endAt<=Date.now());
    await e.configure(settings);
    await e.collect(active,[part('disabled.mp4',now-100,Date.now()+1000)]);
    assert.equal(active.parts.length,0);

    // A quota-only edit cannot revoke a pending camera event.
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const vault = e.ensureVault;
    e.ensureVault = async () => { e.ensureVault=vault; entered.resolve(); await release.promise; };
    const delayed = {...event,start:now-10000,end:now-10000};
    const pending = e.events(a,[delayed]);
    await entered.promise;
    try { await e.configure({...settings,maxStorageGB:2}); }
    finally { release.resolve(); }
    await pending;
    const tail = [...e.jobs.values()].find(j=>j.eventAt===delayed.start);
    assert.ok(tail,'An unrelated storage edit lost a pending job');
    await e.events(a,[delayed]);
    assert.equal([...e.jobs.values()].filter(j=>j.eventAt===delayed.start).length,1);

    // The last segment crosses the normal clip end, but closed before opt-out.
    await e.configure({...settings,recordingEnabled:false});
    assert.equal(tail.endAt,now-2000);
    await e.collect(tail,[part('tail.mp4',now-3000,now-1000)]);
    assert.deepEqual(tail.parts.map(p=>p.file),['tail.mp4']);
  });

  await withEngine('recording.retention','Preserve clips when overwrite is off, then prune oldest first',async e => {
    await e.configure(settings);
    const now=Date.now();
    for (const [id,offset] of [['1'.repeat(32),0],['2'.repeat(32),1000]]) {
      // Synthetic accounting avoids writing a gigabyte to test a 1 GB quota.
      e.clips.set(id,{id,cameraId:a,startedAt:now+offset-2000,endedAt:now+offset-1500,bytes:500_000_000});
      await writeFile(join(e.recordingsDir,id+'.mp4'),'synthetic');
    }
    await e.tick();
    assert.equal(e.clips.size,2);
    assert.equal(e.storageFull,true);
    assert.equal(e.register(a,camera).wanted,false);
    await e.configure({...settings,autoOverwrite:true});
    assert.deepEqual([...e.clips.keys()],['2'.repeat(32)]);
    await assert.rejects(stat(join(e.recordingsDir,'1'.repeat(32)+'.mp4')), {code:'ENOENT'});
    assert.equal(e.storageFull,false);
    assert.equal(e.register(a,camera).wanted,true);
  });

  await withEngine('recording.mp4','Remux synthetic fMP4 segments and read back the clip, still and silent preview',async (e,work,paths) => {
    await e.configure(settings);
    const seed = join(work,'seed.mp4');
    exec(work,'ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=12',
      '-f','lavfi','-i','anullsrc=r=16000:cl=mono','-t','2','-c:v','libx264','-threads','1',
      '-preset','ultrafast','-c:a','aac','-b:a','32k','-movflags','+frag_keyframe+empty_moov+default_base_moof',seed]);
    const time = Math.floor(Date.now()/1000)-9;
    await e.events(a,[{id:a,start:time*1000,end:time*1000,categories:['person']}]);
    const [job] = e.jobs.values();
    const buffer = join(e.bufferRoot,a);
    await mkdir(buffer);
    for (let seconds=-8;seconds<=8;seconds+=2)
      await copyFile(seed,join(buffer,(time+seconds)+'-000000.mp4'));
    const segments = await e.segments(a);
    assert.equal(segments.at(-1).closed,false);
    await e.collect(job,segments);
    await e.collect(job,segments);
    assert.equal(job.parts.length,8);
    const ffmpegRun=e.ffmpegRun.bind(e);
    e.ffmpegRun=async args=>{
      e.ffmpegRun=ffmpegRun;
      await writeFile(args.at(-1),'partial output');
      throw Error('Temporary remux failure');
    };
    await e.finalize(job);
    assert.equal(e.clips.size,0,'A failed remux published its partial output');
    assert.equal(e.jobs.get(job.id),job,'A failed remux lost the recording job');
    assert.ok(job.retryAt>Date.now(),'Remux failure did not schedule a delayed retry');
    const original=await readFile(seed);
    for(const part of job.parts)
      assert.deepEqual(await readFile(join(e.pendingRoot,job.id,part.file)),original);
    // FFmpeg can return success after a demux error, leaving a playable prefix
    // and silently losing all later parts. Simulate a damaged middle fragment.
    const middle=join(e.pendingRoot,job.id,job.parts[3].file);
    const tail=join(e.pendingRoot,job.id,job.parts.at(-1).file);
    await writeFile(middle,original.subarray(0,8));
    job.retryAt=Date.now();
    await e.finalize(job);
    assert.equal(e.clips.size,0,'A failed concat published only the prefix');
    assert.equal(e.jobs.get(job.id),job);
    assert.ok(job.retryAt>Date.now());
    assert.deepEqual(await readFile(tail),original);
    await assert.rejects(stat(join(e.pendingRoot,job.id,'working.mp4')), {code:'ENOENT'});
    await writeFile(middle,original);
    job.retryAt=Date.now();
    const commands=[];
    e.ffmpegRun=args=>{commands.push(args);return ffmpegRun(args);};
    await e.finalize(job);
    e.ffmpegRun=ffmpegRun;
    // A late burst can give two frames the same timestamp in the joined MP4.
    // FFmpeg corrects that, but refuses the whole clip when told to be strict.
    const joining=commands.find(args=>args.at(-1).endsWith('working.mp4'));
    assert.ok(commands[0].includes('-xerror') && commands[0].at(-1)==='/dev/null');
    assert.ok(joining && !joining.includes('-xerror'));
    assert.equal(e.error,'');
    assert.equal(e.jobs.size,0);
    const [row] = e.list({category:'person'}).clips;
    assert.equal(row.eventOffsetSeconds,8);
    assert.equal(row.partialPreRoll,false);
    assert.equal(row.previewAvailable,true);
    const name = join(e.recordingsDir,row.id);
    const main = probe(work,name+'.mp4');
    assert.deepEqual(main.streams.map(s=>s.codec_name),['h264','aac']);
    assert.equal(main.streams[1].channels,1);
    assert.ok(+main.format.duration>=15.5 && +main.format.duration<17.5);
    exec(work,'ffmpeg',['-nostdin','-v','error','-xerror','-i',name+'.mp4','-f','null','-']);
    const preview = probe(work,name+'.preview.mp4');
    assert.deepEqual(preview.streams.map(s=>s.codec_name),['h264']);
    assert.equal(preview.streams[0].width,320);
    assert.equal(preview.streams[0].avg_frame_rate,'6/1');
    assert.ok(+preview.format.duration>0 && +preview.format.duration<=8.2);
    assert.equal(probe(work,name+'.jpg').streams[0].codec_name,'mjpeg');

    // A later segment hits the clip cap. The first fragment can be remuxed
    // on its own, using the same on-disk source and a simulated byte cost.
    await e.events(a,[{id:b,start:time*1000,end:time*1000,categories:['person']}]);
    const [shortJob]=e.jobs.values();
    const [first,refused]=segments;
    await e.collect(shortJob,[first,{...refused,bytes:256*1024**2}]);
    assert.deepEqual(await readFile(join(e.pendingRoot,shortJob.id,first.file)),original);
    await e.finalize(shortJob);
    const short=e.clips.get(shortJob.id);
    assert.equal(short.startedAt,first.at);
    assert.equal(short.endedAt,first.end);
    assert.equal(short.previewAvailable,false);
    const saved=join(e.recordingsDir,short.id+'.mp4');
    const shortMedia=probe(work,saved);
    assert.deepEqual(shortMedia.streams.map(s=>s.codec_name),['h264','aac']);
    assert.ok(+shortMedia.format.duration>=1.8 && +shortMedia.format.duration<=2.2);
    exec(work,'ffmpeg',['-nostdin','-v','error','-xerror','-i',saved,'-f','null','-']);

    // A fragment that stays damaged costs only its own two seconds.
    await e.events(a,[{id:'c'.repeat(64),start:time*1000,end:time*1000,categories:['person']}]);
    const [damaged]=e.jobs.values();
    await e.collect(damaged,segments);
    assert.equal(damaged.parts.length,8);
    const last=damaged.parts.at(-1).end;
    await writeFile(join(e.pendingRoot,damaged.id,damaged.parts[3].file),original.subarray(0,original.length/2));
    for(let attempt=1;attempt<=3;attempt++){
      assert.equal(e.clips.has(damaged.id),false);
      damaged.retryAt=0;
      await e.finalize(damaged);
    }
    assert.equal(e.jobs.size,0);
    assert.equal(e.leftovers.size,0);
    assert.equal(e.clips.get(damaged.id).endedAt,last);
    const kept=+probe(work,join(e.recordingsDir,damaged.id+'.mp4')).format.duration;
    assert.ok(kept>=13.5 && kept<15.5,'Unexpected duration '+kept);

    const previous = e.credentials.password;
    await e.close();
    const reopened = await new MediaEngine(paths).init();
    clearInterval(reopened.timer);
    try {
      assert.ok(reopened.credentials.password===previous,'RTSP credentials changed');
      assert.deepEqual(reopened.clips.get(row.id),row);
      const {handle,size} = await reopened.openClip(row.id);
      try { assert.equal(size,row.bytes); } finally { await handle.close(); }
    } finally { await reopened.close(); }
    // A corrupt cached total must not put a small, playable clip over quota.
    await writeFile(name+'.json', JSON.stringify({...row,storageBytes:220_000_000_000}));
    const repaired = await new MediaEngine(paths).init();
    clearInterval(repaired.timer);
    try {
      repaired.settings.autoOverwrite = true;
      await repaired.prune();
      assert.deepEqual(repaired.clips.get(row.id),row);
      assert.equal((await stat(name+'.mp4')).size,row.bytes);
    } finally { await repaired.close(); }
  });

  await withEngine('recording.resume','Finish a clip after a restart interrupts its capture',async (e,work,paths) => {
    await e.configure(settings);
    const seed = join(work,'seed.mp4');
    exec(work,'ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=12','-t','2',
      '-c:v','libx264','-threads','1','-preset','ultrafast','-movflags','+frag_keyframe+empty_moov+default_base_moof',seed]);
    const time = Math.floor(Date.now()/1000)-9;
    await e.events(a,[{id:a,start:time*1000,end:time*1000,categories:['person']}]);
    const [job] = e.jobs.values();
    await mkdir(join(e.bufferRoot,a));
    for (const seconds of [-4,-2,0]) await copyFile(seed,join(e.bufferRoot,a,(time+seconds)+'-000000.mp4'));
    await e.collect(job,await e.segments(a));
    assert.equal(job.parts.length,2);
    await e.close();
    const next = await new MediaEngine(paths).init();
    clearInterval(next.timer);
    try {
      const [resumed] = next.jobs.values();
      // A header-only fMP4 has a valid container but no packets. A nonempty
      // output file by itself does not establish that any media was copied.
      const original=await readFile(seed);
      const boundary=original.indexOf('moof')-4;
      assert.ok(boundary>0);
      const saved=resumed.parts.map(p=>join(next.pendingRoot,resumed.id,p.file));
      for(const file of saved)await writeFile(file,original.subarray(0,boundary));
      await next.finalize(resumed);
      assert.equal(next.clips.size,0,'A streamless MP4 was published');
      assert.equal(next.jobs.get(resumed.id),resumed);
      for(const file of saved){
        assert.deepEqual(await readFile(file),original.subarray(0,boundary));
        await writeFile(file,original);
      }
      resumed.retryAt=Date.now();
      await next.finalize(resumed);
      const [row] = next.list({category:'person'}).clips;
      assert.equal(row.id,job.id);
      assert.equal(row.startedAt,(time-4)*1000);
      assert.equal(row.previewAvailable,true);
      const media = probe(work,join(next.recordingsDir,row.id+'.mp4'));
      assert.ok(+media.format.duration>=3.8 && +media.format.duration<4.3);
      assert.equal(next.error,'');
      assert.equal(next.jobBytes(),0);
    } finally { await next.close(); }
  });

  await withEngine('rtsps.policy','Generated MediaMTX config separates private publishing from authenticated LAN reads',async e => {
    e.register(b,camera);
    const status = await e.configure({...settings,rtspEnabled:true,cameras:[
      {...selection,rtsp:true,record:false},{...selection,id:b},
    ]});
    assert.equal(status.rtspScheme,'rtsps');
    assert.equal(status.rtspHost,'starnest.local');
    assert.equal(status.rtspPort,8322);
    const path = join(e.runDir,'mediamtx.json');
    const cfg = await json(path);
    assert.equal((await stat(path)).mode & 0o077,0);
    assert.equal((await stat(join(e.stateDir,'rtsp-auth.json'))).mode & 0o077,0);
    assert.equal(cfg.rtspAddress,'127.0.0.1:8554');
    assert.equal(cfg.rtspsAddress,'0.0.0.0:8322');
    assert.equal(cfg.rtspEncryption,'optional'); // Plaintext listener is loopback-only.
    assert.equal(cfg.rtspServerKey,e.tlsKey);
    assert.equal(cfg.rtspServerCert,e.tlsCert);
    assert.deepEqual(cfg.rtspTransports,['tcp']);
    assert.equal(cfg.authMethod,'internal');
    assert.equal(cfg.authInternalUsers.length,2);
    const [publisher,reader] = cfg.authInternalUsers;
    assert.deepEqual(publisher,{user:'any',ips:['127.0.0.1/32'],permissions:[{action:'publish'}]});
    assert.deepEqual(reader.permissions,[{action:'read',path:a}]);
    assert.deepEqual(reader.ips,['127.0.0.1/32','192.0.2.10/24']);
    assert.equal(reader.user,'starnest');
    assert.ok(reader.pass===e.credentials.password && reader.pass.length>=24,'Missing reader password');
    assert.ok(!JSON.stringify(status).includes(reader.pass),'Status leaked the reader password');
    assert.equal(cfg.paths[a].record,false);
    assert.equal(cfg.paths[a].overridePublisher,false);
    assert.ok(cfg.paths[a].runOnDemand.endsWith('media-demand.mjs '+a));
    assert.equal(cfg.paths[b].runOnDemand,'');
    assert.equal(cfg.paths[b].record,true);
    for (const flag of ['api','metrics','pprof','playback','rtmp','hls','webrtc','srt','moq'])
      assert.equal(cfg[flag],false,flag);
  });

  await withEngine('rtsps.reconfigure','Revoke live reads even during busy or failed maintenance without restarting for storage edits',async e => {
    const exported = {...settings,rtspEnabled:true,cameras:[{...selection,rtsp:true}]};
    await e.configure(exported);
    const original = e.child;
    await e.configure({...exported,maxStorageGB:2});
    assert.ok(e.child===original,'Storage-only changes interrupted the active stream');
    const path = join(e.runDir,'mediamtx.json');
    const assertPrivate = async previous => {
      assert.ok(e.child && e.child!==previous,'Previous reader permissions are still active');
      const cfg = await json(path);
      assert.equal(cfg.paths[a].record,true);
      assert.equal(cfg.rtspEncryption,'no');
      assert.equal(cfg.authInternalUsers.length,1);
      assert.equal(e.register(a,camera).wanted,true);
    };

    const busy = Promise.withResolvers(), resume = Promise.withResolvers();
    const prune = e.prune;
    e.prune = async () => { busy.resolve(); await resume.promise; };
    const maintenance = e.tick();
    try {
      await busy.promise;
      assert.equal(e.renewDemand(a,e.demandGeneration,'a'.repeat(32)),true);
      await e.configure(settings);
      await assertPrivate(original);
      assert.equal(e.demand.has(a),false);
    } finally {
      resume.resolve();
      await maintenance;
      e.prune = prune;
    }

    await e.configure(exported);
    const prior = e.child;
    const blocked = join(e.stateDir,'cameras.json.tmp');
    await mkdir(blocked);
    e.register(a,{...camera,name:'Renamed'});
    await e.configure({...settings,rtspEnabled:true});
    assert.ok(e.problems.has('tick'));
    await assertPrivate(prior);
    await rm(blocked,{recursive:true});

    await e.configure(exported);
    await mkdir(path+'.tmp');
    await assert.rejects(e.configure(settings));
    assert.equal(e.child,null);
    assert.ok(e.problems.has('engine'));
    await rm(path+'.tmp',{recursive:true});
    e.pauseUntil = Date.now()+10000;
    await e.configure(settings);
    assert.equal(e.child,null);
    e.pauseUntil = 0;
    await e.tick();
    await assertPrivate(null);

    // Hold a memory-pressure stop until an overlapping revocation is queued.
    await e.configure(exported);
    const child = e.child, stopping = Promise.withResolvers(), queued = Promise.withResolvers();
    e.segments = async () => [{closed:false,bytes:41*1024*1024}];
    child.kill = () => { stopping.resolve(); return true; };
    const pressure = e.tick();
    await stopping.promise;
    let exited = false;
    child.once('exit',() => { exited=true; });
    const restart = e.restartMTX.bind(e);
    e.restartMTX = (...args) => { queued.resolve(); return restart(...args); };
    const revoked = e.configure(settings).then(() => exited);
    await queued.promise;
    await setImmediate();
    child.emit('exit',0);
    assert.equal(await revoked,true,'Revocation reported success while the old reader was still running');
    await pressure;
    assert.equal(e.child,null);
  });

  await withEngine('rtsps.demand','Scope demand to the worker and current MediaMTX process',async e => {
    e.register(b,camera);
    const exported={...settings,rtspEnabled:true,recordingEnabled:false,cameras:[{...selection,rtsp:true}]};
    await e.configure(exported);
    const {request,startWorker}=await demandFixture(starnest,e,a);
    assert.equal(e.register(a,camera).wanted,false);
    const retiring=Promise.withResolvers();
    const old=await startWorker(async (method,send) => {
      if (method==='DELETE') await retiring.promise;
      return send();
    });
    assert.equal(old.status,200,'MediaMTX worker did not post demand promptly');
    assert.equal(e.register(a,camera).wanted,true);
    assert.equal(e.register(b,camera).wanted,false);
    await e.events(a,[{id:a,start:Date.now(),end:Date.now(),categories:['person']}]);
    assert.equal(e.jobs.size,0);

    const shutdown=old.stop();
    const replacement=await startWorker();
    assert.equal(replacement.status,200);
    retiring.resolve();
    await shutdown;
    assert.equal(e.register(a,camera).wanted,true,'Old worker cleared replacement demand');
    await replacement.stop();
    assert.equal(e.register(a,camera).wanted,false,'Last worker left demand behind');

    // Stop while the initial POST is outstanding. Never send DELETE before
    // that POST has completed or start an overlapping heartbeat.
    const inFlight=Promise.withResolvers();
    const calls=[];
    const busy=await startWorker(async (method,send) => {
      calls.push(method);
      if (method==='POST') await inFlight.promise;
      return send();
    });
    await busy.heartbeat();
    const stopping=busy.stop();
    assert.deepEqual(calls,['POST']);
    inFlight.resolve();
    await stopping;
    assert.deepEqual(calls,['POST','DELETE']);
    assert.equal(e.register(a,camera).wanted,false);

    // Expiration also handles a worker that disappears without cleanup.
    const abandoned=await startWorker();
    const owner=abandoned.path.split('/').at(-1);
    e.demand.get(a).set(owner,0);
    assert.equal(e.register(a,camera).wanted,false);
    assert.equal(e.demand.has(a),false);

    const original=e.demandGeneration;
    await e.configure({...settings,recordingEnabled:false});
    assert.equal(e.child,null);
    await e.configure(exported);
    assert.notEqual(e.demandGeneration,original);
    assert.equal(await request(abandoned.path,'POST'),410,'A retired worker renewed after policy opt-out');
    assert.equal(e.register(a,camera).wanted,false);
    const current=await startWorker();
    assert.equal(current.status,200);
    await abandoned.stop();
    assert.equal(e.register(a,camera).wanted,true,'Prior generation cleared active demand');

    // A capped overlap prevents stopped or stalled workers from consuming
    // unbounded memory during rapid reconnects. An owner can still renew.
    const path='/internal/demand/'+a+'/'+e.demandGeneration+'/';
    for (let i=0;i<7;i++) assert.equal(await request(path+i.toString(16).padStart(32,'0'),'POST'),200);
    assert.equal(await request(path+'f'.repeat(32),'POST'),409);
    assert.equal(await request(current.path,'POST'),200);
    assert.equal(e.demand.get(a).size,8);

    e.child.emit('exit',1);
    assert.equal(e.demand.size,0,'A failed MediaMTX process retained demand');
    e.pauseUntil=0;
    await e.tick();
    assert.equal(await request(current.path,'POST'),410,'A worker renewed after its MediaMTX process exited');
    await current.heartbeat();
    assert.equal(current.exited,true,'An orphaned worker kept renewing after its MediaMTX process exited');
    const afterCrash=await startWorker();
    assert.equal(afterCrash.status,200);
    assert.equal(e.register(a,camera).wanted,true);
    await afterCrash.stop();
    assert.equal(e.register(a,camera).wanted,false);
  });

  await withEngine('rtsps.invalid','Missing or malformed certificates and incomplete reader credentials fail closed',async (e,work,paths) => {
    await e.close();
    const protectedEngine = new MediaEngine({...paths,test:false});
    protectedEngine.register(a,camera);
    const exportOnly = {...settings,recordingEnabled:false,rtspEnabled:true,cameras:[{...selection,rtsp:true}]};
    await assert.rejects(protectedEngine.configure(exportOnly), {code:'ENOENT',path:e.tlsCert});
    await writeFile(e.tlsCert,'invalid certificate');
    await writeFile(e.tlsKey,'invalid key');
    await assert.rejects(protectedEngine.configure(exportOnly),
      error => /PEM|certificate/i.test(error.message),'Malformed certificate was accepted');
    assert.equal(protectedEngine.settings.rtspEnabled,false);
    assert.equal(protectedEngine.child,null);
    await writeFile(join(e.stateDir,'rtsp-auth.json'), JSON.stringify({username:'starnest',password:''}));
    await assert.rejects(protectedEngine.init(), /Invalid RTSP authentication state/);
  });
}
