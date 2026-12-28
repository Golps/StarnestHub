// Exercise the downstream recorder independently of the Accfactory source adapter.
// All state and media are disposable. No MediaMTX server or socket is started.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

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

async function loadEngine(dir, starnest) {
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
      if (rtsp) for (const id of [a,b]) e.demand.set(id,Date.now()+10000);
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
    await e.finalize(job);
    assert.equal(e.clips.size,0);
    assert.match(e.error,/without buffered video/);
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
    await e.finalize(job);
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

  await withEngine('rtsps.demand','Feed demand is per camera, expires, and does not enable recording',async e => {
    e.register(b,camera);
    await e.configure({...settings,rtspEnabled:true,recordingEnabled:false,cameras:[{...selection,rtsp:true}]});
    assert.equal(e.register(a,camera).wanted,false);
    e.demand.set(a,Date.now()+10000);
    assert.equal(e.register(a,camera).wanted,true);
    assert.equal(e.register(b,camera).wanted,false);
    await e.events(a,[{id:a,start:Date.now(),end:Date.now(),categories:['person']}]);
    assert.equal(e.jobs.size,0);
    e.demand.set(a,Date.now()-1);
    assert.equal(e.register(a,camera).wanted,false);
    await e.configure({...settings,recordingEnabled:false});
    assert.equal(e.child,null);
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
