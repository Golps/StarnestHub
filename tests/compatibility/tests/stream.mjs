// Connect the 1.2.1 media adapter to each release's real Streamer API.
// Socket-backed RTP, the remote camera, recorder IPC and FFmpeg publisher are
// replaced. Source session allocation, return values and cleanup run upstream.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {cp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import path, {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {setImmediate,setTimeout as delay} from 'node:timers/promises';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {compileFunction} from 'node:vm';
import {loadEngine} from './recorder.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const input = 'rtsp://127.0.0.1:49152/0123456789abcdef01234567';

async function modules(root,plugin,starnest,beta) {
  await cp(join(plugin,'dist'),join(root,'dist'),{recursive:true});
  await cp(join(plugin,'package.json'), join(root,'package.json'));
  const directory = join(root,'dist',beta?'camera':'plugins/camera');
  if (beta) {
    // Do not fake Streamer's public result. Only its internal UDP/RTSP endpoint.
    await writeFile(join(directory,'rtpmuxer.js'), [
      'export default class Endpoint {',
      '  closed=false; waitingForDrain=true;',
      `  input=Object.freeze({type:'rtp',url:'${input}'});`,
      '  static normaliseAudio(data){return {frames:[{samples:1024,data}]};}',
      '  async prepare() { Object.assign(this,Endpoint.sink); }',
      '  blocked() { return false; }',
      '  setSourceEpoch(time,id) { this.sourceGeneration=id; }',
      '  configureVideo() { return true; }',
      '  tick() {}',
      '  async close() { this.closed=true; }',
      '}',
    ].join('\n'));
  }
  const load = path => import(pathToFileURL(path));
  const {default:Streamer} = await load(join(directory,'streamer.js'));
  const {default:Transport} = await load(join(directory,'streamtransport.js'));
  const {normalCategories} = await load(join(starnest,'runtime/media-common.mjs'));
  const original = await readFile(join(starnest,'runtime/camera-media.mjs'),'utf8');
  assert.equal(await readFile(join(plugin,'dist/starnest-camera-media.mjs'),'utf8'),original);
  const factory = compileFunction(original.replace(/^import [^;]+;/gm,'')
    .replace('export class CameraMedia','class CameraMedia')+'\nreturn CameraMedia;',
    ['createHash','spawn','mediaRequest','normalCategories']);
  return {Streamer,Transport,helper:(spawn,ipc)=>factory(createHash,spawn,ipc,normalCategories)};
}

export async function run({root,plugin,starnest,beta,check}) {
  const {Streamer,Transport,helper}=await modules(root,plugin,starnest,beta);
  class Source extends Transport {
    opened=0;
    active=false;
    get ready() {return this.active;}
    get closed() {return !this.active;}
    async open() {this.opened++; this.active=true; return true;}
    async close() {this.active=false;}
    async shutdown() {this.active=false;}
  }
  function publisher(camera,launches) {
    const launch=(file,args)=>{
      const child=new EventEmitter();
      child.stdin=new PassThrough();
      child.stdio=[child.stdin,null,null,new PassThrough()];
      child.exitCode=null;
      child.kill=signal=>{child.killed=true; child.emit('exit',null,signal);};
      launches.push({file,args,child});
      return child;
    };
    // Beta's FFmpeg manager owns the process. Streamer observes completion
    // and invokes the camera's onClose; the test never calls it for the manager.
    if (beta) camera.ffmpeg={start({id,args}) {
      const child=launch('/usr/local/bin/ffmpeg',args);
      launches.at(-1).id=id;
      const finished=new Promise(resolve=>child.once('exit',(code,signal)=>
        resolve({expected:child.killed===true,code,signal})));
      return {finished,diagnosticLines:[],stop:signal=>child.kill(signal)};
    }};
    return launch;
  }
  async function session(test, audio=true) {
    const uuid='fixture-'+String(audio);
    const deviceData={online:true,streaming_enabled:true,audio_enabled:audio,
      description:'Synthetic',nest_google_device_uuid:'fixture-camera'};
    const transport=new Source({uuid});
    transport.video.codec='h264';
    transport.audio.codec=beta?'opus':'pcm';
    const streamer=new Streamer(uuid,deviceData,{transport});
    const launches=[], messages=[], requests=[];
    const camera={uuid,deviceData,streamer,async message(ns,type,data) {
      const result=await this.streamer.onMessage(type,data);
      messages.push({ns,type,data,result});
      return result;
    }};
    const launch=publisher(camera,launches);
    const demand={wanted:false,rtspPort:8554};
    const eventReplies=[], cameraReplies=[];
    const Media=helper(launch,async (path,method,data)=>{
      requests.push({path,method,data});
      if (path.startsWith('/internal/events/')) return eventReplies.shift();
      return cameraReplies.shift() ?? demand;
    });
    const media=new Media(camera);
    clearInterval(media.timer);
    try {
      await setImmediate(); // finish the constructor's registration tick
      assert.equal(media.id, hash('starnest-device:'+uuid));
      assert.equal(requests[0].path,'/internal/cameras/'+media.id);
      await test({streamer,transport,media,launches,requests,messages,demand,deviceData,camera,eventReplies,cameraReplies});
    } finally {
      await media.stop();
      if (camera.streamer !== streamer) await camera.streamer.stopEverything();
      await streamer.stopEverything();
      assert.equal(streamer.hasActiveStreams(),false);
      assert.equal(transport.active,false);
    }
  }

  await check('stream.events','Classifications cross the helper boundary once, with hashed IDs and finite event times',()=>
    session(async({media,requests,eventReplies})=>{
      const event={id:'fixture-event',start_time:1500,end_time:2400,types:['motion','animal-cat','motion','private']};
      await media.events([event,{...event,end_time:NaN}]);
      await media.events([event]);
      assert.equal(requests.length,2);
      assert.deepEqual(requests[1],{method:'POST',path:'/internal/events/'+media.id,data:{events:[
        {id:hash(event.id),start:1500,end:2400,categories:['motion','animal']},
      ]}});
      await media.events([{...event,end_time:3000}]);
      assert.equal(requests[2].data.events[0].end,3000);

      // The camera does not await these callbacks. Later polls can classify the
      // same event, report another event, or repeat a batch before IPC finishes.
      const hold=()=>{
        const reply=Promise.withResolvers();
        eventReplies.push(reply.promise);
        return reply;
      };
      const slow=hold();
      const motion={...event,id:'motion',types:['motion']};
      const person={...motion,end_time:3500,types:['motion','person','private']};
      const other={...event,id:'other'};
      const firstAttempt=Date.now();
      const pending=media.events([motion]);
      void media.events([{...motion,end_time:3100},other]);
      void media.events([person]);
      void media.events([person]);
      assert.equal(requests.length,4,'Only one events POST may be active');
      slow.resolve();
      await pending;
      assert.equal(requests.length,5,'A person revision must be delivered without another poll');
      const records=requests[4].data.events.sort((a,b)=>a.end-b.end);
      assert.ok(records[1].firstAttempt>=firstAttempt && records[1].firstAttempt<=Date.now());
      assert.deepEqual(records,[
        {id:hash(other.id),start:1500,end:2400,categories:['motion','animal']},
        {id:hash(person.id),start:1500,end:3500,categories:['motion','person'],firstAttempt:records[1].firstAttempt},
      ]);
      await media.events([person,other]);
      assert.equal(requests.length,5,'Repeated rows are already acknowledged');

      const failed=hold();
      const now=Date.now();
      const retry=media.events([{...event,id:'retry',start_time:now-1000,end_time:now}]);
      void media.events([{...event,id:'new'}]);
      failed.reject(Error('Recorder unavailable'));
      await retry;
      assert.equal(requests.length,7);
      assert.deepEqual(requests[6].data.events.map(row=>row.id).sort(),[hash('retry'),hash('new')].sort());

      const burst=hold();
      const busy=media.events([{...event,id:'busy'}]);
      for (let i=0;i<105;i++) void media.events([{...event,id:'burst-'+i}]);
      burst.resolve();
      await busy;
      assert.equal(requests.length,9);
      assert.equal(requests[8].data.events.length,100);
      assert.equal(requests[8].data.events.at(-1).id,hash('burst-104'));

      const last=hold();
      const closing=media.events([{...event,id:'closing'}]);
      void media.events([{...event,id:'queued'}]);
      await media.stop();
      last.resolve();
      await closing;
      await media.events([event]);
      assert.equal(requests.length,10,'Shutdown discards queued updates');
    }));

  await check('stream.episodes','Reused doorbell track IDs preserve separate presses and their pre-roll',()=>
    session(async({media,requests,eventReplies})=>{
      const Engine=await loadEngine(root,starnest);
      const paths={stateDir:join(root,'state'),recordingsDir:join(root,'clips'),
        runDir:join(root,'run'),binary:'mock-mediamtx',test:true};
      const open=async ()=>{
        const instance=await new Engine(paths).init();
        clearInterval(instance.timer);
        instance.register(media.id,requests[0].data);
        return instance;
      };
      let engine=await open();
      const restart=async ()=>{
        await engine.close();
        engine=await open();
      };
      try {
        await engine.configure({...engine.settings,recordingEnabled:true,cameras:[
          {id:media.id,record:true,mode:'events',rtsp:false,categories:['doorbell']},
        ]});
        // Keep the positive revision strictly on the opted-in side of the
        // recorder's millisecond permission cutoff.
        while (Date.now()<=engine.eventEnabledAt.get(media.id+':doorbell')) await setImmediate();
        // Google Home returns newest first and can reuse a track ID for different presses.
        const now=Date.now();
        const press=start=>({id:'shared-track',start_time:start,end_time:start,types:['doorbell']});
        const first=press(now-20000), last=press(now-1000);
        await media.events([last,first]);
        const rows=requests[1].data.events;
        assert.equal(rows.length,2);
        assert.ok(rows.every(row=>row.id===hash(first.id)));
        await engine.events(media.id,rows);
        const jobs=[...engine.jobs.values()].sort((a,b)=>a.startAt-b.startAt);
        assert.deepEqual(jobs.map(job=>[job.startAt,job.endAt]),
          [first,last].map(event=>[event.start_time-8000,event.end_time+8000]));
        await media.events([last,first]);
        assert.equal(requests.length,2,'Repeated history is already acknowledged');
        await media.events([{...first,end_time:first.end_time+500}]);
        await engine.events(media.id,requests[2].data.events);
        assert.equal(jobs[0].endAt,first.end_time+8500);
        assert.equal(jobs[1].endAt,last.end_time+8000);
        assert.equal(engine.jobs.size,2);

        for (const job of jobs) await engine.discard(job);
        const settings=engine.settings;
        const enabledAt=()=>engine.eventEnabledAt.get(media.id+':doorbell');
        const enable=()=>engine.configure(settings);
        const disable=()=>engine.configure({...settings,recordingEnabled:false});
        const latest=()=>requests.at(-1).data.events;

        for (const overlap of [true,false]) {
          const expiry=Date.now();
          const original={id:'retry-'+overlap,start_time:expiry-2000,end_time:expiry-1000,types:['doorbell']};
          const hold=Promise.withResolvers();
          eventReplies.push(hold.promise);
          const delivered=media.events([original]);
          const revised={...original,end_time:expiry,types:['doorbell','motion']};
          if (overlap) await media.events([revised]);
          await disable();
          await enable();
          hold.reject(Error('Synthetic recorder timeout'));
          await delivered;
          if (!overlap) await media.events([revised]);
          const [replayed]=latest();
          assert.equal(replayed.id,hash(original.id));
          assert.ok(replayed.firstAttempt<=enabledAt(),'A revised retry must retain its first attempt across opt-out');
          await engine.events(media.id,[replayed]);
          assert.equal(engine.jobs.size,0,'A revised retry must not record before opt-in');
        }

        await disable();
        const time=Date.now();
        const known={id:'acknowledged',start_time:time-2000,end_time:time-1000,types:['doorbell']};
        const acknowledgement=Promise.withResolvers();
        eventReplies.push(acknowledgement.promise);
        const acknowledged=media.events([known]);
        await engine.events(media.id,latest());
        assert.equal(engine.jobs.size,0,'Even while disabled, the recorder may acknowledge an event');
        acknowledgement.resolve({ok:true});
        await acknowledged;
        await enable();
        await media.events([{...known,end_time:time,types:['doorbell','motion']}]);
        const [revised]=latest();
        assert.ok(revised.firstAttempt<=enabledAt(),'An acknowledged episode must retain its original admission age');
        await engine.events(media.id,[revised]);
        assert.equal(engine.jobs.size,0,'A revision of an episode acknowledged during opt-out must not start a clip');
        const cutoff=enabledAt();
        await restart();
        assert.equal(enabledAt(),cutoff,'A recorder restart must retain the opt-in cutoff');
        await engine.events(media.id,[revised]);
        assert.equal(engine.jobs.size,0,'A restart must not revive that pre-opt-in episode');

        while (Date.now()<=cutoff) await setImmediate();
        const freshTime=Date.now();
        const fresh={id:'new-episode',start_time:freshTime-200,end_time:freshTime-100,types:['doorbell']};
        await media.events([fresh]);
        await engine.events(media.id,latest());
        assert.equal(engine.jobs.size,1,'A fresh event after opt-in still records');
        await restart();
        await media.events([{...fresh,end_time:freshTime}]);
        const [legitimate]=latest();
        await engine.events(media.id,[legitimate]);
        assert.equal(engine.jobs.size,1,'A permitted episode can be revised across a recorder restart');

        const config=join(paths.stateDir,'settings.json');
        const oldFile=await readFile(config,'utf8');
        const blocked=config+'.tmp';
        await mkdir(blocked);
        try {
          await assert.rejects(disable());
          assert.equal(enabledAt(),cutoff,'A failed save cannot change the live privacy cutoff');
          assert.deepEqual(engine.settings,settings);
          assert.equal(await readFile(config,'utf8'),oldFile,'Settings and the cutoff commit together');
        } finally { await rm(blocked,{recursive:true}); }

        await writeFile(config,JSON.stringify(settings));
        await restart();
        assert.deepEqual((await engine.status()).settings,settings,'Private metadata must not appear in public status');
        await engine.events(media.id,[legitimate]);
        assert.equal(engine.jobs.size,1,'Settings saved by older releases still load');

        const invalid=media.id+':doorbell';
        await writeFile(config,JSON.stringify({...settings,eventEnabledAt:{[invalid]:'bad',unknown:1}}));
        await restart();
        assert.deepEqual([...engine.eventEnabledAt.keys()],[invalid],'Only configured policy keys may be restored');
        assert.deepEqual((await engine.status()).settings,settings);
        await engine.events(media.id,[legitimate]);
        assert.equal(engine.jobs.size,0,'Malformed policy metadata must not revive pre-start revisions');

      } finally { await engine.close(); }
    }));

  await check('stream.admission','Report readiness separately from online state during privacy, migration and retry',()=>
    session(async({media,requests,deviceData,camera,streamer})=>{
      const poll=async (canStart,online=true)=>{
        await media.tick();
        assert.equal(requests.at(-1).data.canStart,canStart);
        assert.equal(requests.at(-1).data.online,online);
      };
      deviceData.online=false;
      await poll(false,false);
      deviceData.online=true;
      deviceData.streaming_enabled=false;
      await poll(false);
      deviceData.streaming_enabled=true;
      deviceData.migrating=true;
      await poll(false);
      deviceData.migrating=false;
      camera.streamer=undefined;
      await poll(false);
      camera.streamer=streamer;
      media.retryAt=Date.now()+30000;
      await poll(false);
      media.retryAt=0;
      await poll(true);
    }));

  await check('stream.mute','Suppress microphone packets on active outputs and resume with fresh audio',async()=>{
    const frame=execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=size=160x90:rate=10',
      '-c:v','libx264','-threads','1','-preset','ultrafast','-frames:v','1','-f','h264','-']);
    for(const codec of beta?['aac']:['pcm','aac']){
      await session(async({streamer,media,transport,deviceData,launches})=>{
        const blank=codec==='pcm'?Buffer.alloc(3840):execFileSync('ffmpeg',[
          '-nostdin','-v','error','-f','lavfi','-i','anullsrc=r=48000:cl=mono','-frames:a','1','-c:a','aac','-f','adts','-']);
        const packet=Buffer.alloc(blank.length,11);
        Object.assign(transport.audio,{codec,sampleRate:48000,channels:codec==='pcm'?2:1,
          blank:codec==='aac'?blank:undefined});
        const change=async enabled=>{
          deviceData.audio_enabled=enabled;
          await streamer.onUpdate(deviceData);
        };
        const video=timestamp=>transport.emitMedia({type:'video',codec:'h264',data:frame,keyFrame:true,timestamp});
        const audio=timestamp=>transport.emitMedia({type:'audio',codec,data:packet,timestamp});
        await streamer.onMessage('start-buffer',{});
        const now=Date.now();
        if(beta){
          // The RTP implementation rejects these frames before muxing.
          assert.equal(video(now),true);
          assert.equal(audio(now+1),true);
          await change(false);
          assert.equal(audio(now+50),false);
          assert.equal(video(now+100),true);
          await change(true);
          assert.equal(audio(now+80),false);
          assert.equal(audio(now+120),true);
          return;
        }

        const output=(type,sessionID)=>streamer.onMessage(type,{sessionID,options:{includeAudio:true}});
        const live=await output('start-live','viewer');
        const recording=await output('start-record','recording');
        await media.start(8554);
        const local=launches[0].child;
        const tracks=[live,recording,{video:local.stdin,audio:local.stdio[3]}];
        const expect=async (key,bytes)=>{
          const start=performance.now();
          while(tracks.some(track=>track[key].readableLength<bytes.length)&&performance.now()-start<2500)
            await delay(5);
          for(const track of tracks)assert.deepEqual(track[key].read(),bytes,codec+' '+key);
        };
        video(now);
        await expect('video',frame);
        audio(now+1);
        await expect('audio',packet);
        audio(now+20); // Retained in the timeline when mute arrives.
        await change(false);
        await expect('audio',blank);
        assert.equal((await output('start-live','muted')).audio,null);
        video(now+40);
        audio(now+41);
        await expect('video',frame);
        await expect('audio',blank);
        audio(now+110); // Audio can lead the video clock.
        await change(true);
        audio(now+70); // Delayed packet before the new video position is known.
        video(now+100);
        audio(now+90); // Older source timestamp even though it arrived later.
        audio(now+110); // Same source packet as during mute.
        audio(now+120);
        await expect('video',frame);
        await expect('audio',Buffer.concat([blank,blank,blank,blank,packet]));
        // A camera can pause its audio clock while muted. Its fresh audio then
        // carries old timestamps, which must not keep the microphone silent.
        await change(false);
        await change(true);
        video(now+140);
        audio(now+125);
        const clock=Date.now;
        Date.now=()=>clock()+5001;
        try { audio(now+126); } finally { Date.now=clock; }
        await expect('video',frame);
        await expect('audio',Buffer.concat([blank,packet]));
        if(codec==='aac'){
          // Do not substitute the 48 kHz frame for an unrecognized format.
          transport.audio.sampleRate=16000;
          await change(false);
          audio(now+140);
          await change(true);
          video(now+160);
          audio(now+180);
          await expect('video',frame);
          await expect('audio',packet);
        }
        assert.equal(transport.opened,1);
      });
    }
  });

  await check('stream.concurrent','Recording buffer, live viewer and recording output share one source and release independently',()=>
    session(async({streamer:s,transport:t})=>{
      const viewer={sessionID:'home-view',options:{includeAudio:false}};
      const recording={sessionID:'home-record',options:{includeAudio:false}};
      await s.onMessage('start-buffer',{});
      const live=await s.onMessage('start-live',viewer);
      const rec=await s.onMessage('start-record',recording);
      assert.ok(live && rec && live!==rec);
      assert.equal(t.opened,1);
      assert.equal(s.isLiveStreaming(),true);
      assert.equal(s.isRecording(),true);
      await s.onMessage('stop-live',viewer);
      assert.equal(s.isRecording(),true);
      assert.equal(s.isLiveStreaming(),false);
      await s.onMessage('stop-record',recording);
      assert.equal(s.isRecording(),false);
      assert.equal(s.isBuffering(),true);
      assert.ok(t.active);
      await s.onMessage('stop-buffer',{});
      assert.equal(s.hasActiveStreams(),false);
      assert.equal(t.active,false);
    }));

  await check('stream.recording-window','Exclude retained live media from before HKSV was re-enabled',()=>
    session(async({streamer,transport})=>{
      const Endpoint=beta?(await import(pathToFileURL(join(root,'dist/camera/rtpmuxer.js')))).default:undefined;
      const frame=execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=size=160x90:rate=10',
        '-c:v','libx264','-threads','1','-preset','ultrafast','-frames:v','1','-f','h264','-']);
      const codec=beta?'aac':'pcm';
      Object.assign(transport.audio,{codec,sampleRate:48000,channels:beta?1:2});
      const now=Date.now()-500;
      const emit=id=>{
        const timestamp=now+100*id;
        // A distinct H.264 filler NAL marks each keyframe on the pipe-based lane.
        const data=Buffer.concat([frame,Buffer.from([0,0,0,1,12]),Buffer.alloc(id,255),Buffer.from([128])]);
        transport.emitMedia({type:'video',codec:'h264',keyFrame:true,timestamp,data});
        // Disabled audio can be timestamped after the first newly authorized video.
        transport.emitMedia({type:'audio',codec,timestamp:timestamp+120,data:Buffer.alloc(48,id)});
      };
      const open=async type=>{
        const video=[], audio=[];
        if(beta) Endpoint.sink={waitingForDrain:false,hasAudio:true,
          writeVideo(nals,time){video.push((time-now)/100);return true;},
          writeAudio(batch){audio.push(batch.frames[0].data[0]);return true;}};
        const options={includeAudio:true};
        if(type==='record')options.recordTime=(beta?performance.now():Date.now())-4000;
        const output=await streamer.onMessage('start-'+type,{sessionID:type,options});
        if(!beta){
          output.video.on('data',data=>video.push(data.length-frame.length-6));
          output.audio.on('data',data=>audio.push(data[0]));
        }
        return {video,audio};
      };
      try {
        await streamer.onMessage('start-buffer',{});
        const live=await open('live');
        emit(1);
        await streamer.onMessage('stop-buffer',{});
        emit(2);
        await streamer.onMessage('start-buffer',{});
        emit(3);
        await streamer.onMessage('start-buffer',{}); // Repeated enable must keep authorized pre-roll.
        const recording=await open('record');
        const start=performance.now();
        while(!recording.video.includes(3)&&performance.now()-start<2500)await delay(5);
        emit(4); // Fresh media must still reach both outputs.
        while((!live.audio.includes(4)||!recording.audio.includes(4)||!live.video.includes(4)||!recording.video.includes(4))
          &&performance.now()-start<2500)await delay(5);
        assert.deepEqual(live.audio,[1,2,3,4]);
        assert.deepEqual(live.video,[1,2,3,4]);
        assert.deepEqual(recording.video,[3,4]);
        // 0.4.4 may drop pre-roll audio before it sees the first keyframe.
        const validAudio=isDeepStrictEqual(recording.audio,[3,4]) || (!beta && isDeepStrictEqual(recording.audio,[4]));
        assert.ok(validAudio,'Unexpected recording audio sequence: '+recording.audio.join(','));
        assert.equal(transport.opened,1);
      } finally { if(beta)delete Endpoint.sink; }
    }));

  await check('stream.publisher','Check live source contract, optional audio, publisher arguments and independent HKSV buffering',async()=>{
    for (const audio of [true,false]) {
      await session(async({streamer,media,launches,messages,transport})=>{
        await streamer.onMessage('start-buffer',{});
        await media.start(8554);
        assert.equal(messages[0]?.ns,'Streamer.onMessage');
        assert.equal(messages[0].type,'start-live');
        assert.equal(messages[0].data.options.includeAudio,audio);
        assert.equal(messages[0].data.sessionID,media.session);
        const output=messages[0].result;
        assert.ok(output);
        assert.equal(launches.length,1);
        const {file,args,child,id}=launches[0];
        assert.equal(file,'/usr/local/bin/ffmpeg');
        assert.equal(args.at(-1),'rtsp://127.0.0.1:8554/'+media.id);
        assert.equal(args[args.indexOf('-c:v')+1],'copy');
        assert.equal(args.includes('libfdk_aac'),audio);
        assert.equal(args.includes('-an'),!audio);
        assert.equal(media.running,true);
        assert.equal(streamer.isLiveStreaming(),true);
        if (beta) {
          assert.deepEqual(Object.keys(output).sort(),['fragments','start','stop']);
          assert.ok(Object.values(output).every(x=>typeof x==='function'));
          assert.equal(id,media.session);
          assert.deepEqual(args.slice(args.indexOf('-i')-2,args.indexOf('-i')+4),
            ['-rtsp_transport','tcp','-i',input,'-map','0:v:0']);
          assert.equal(args.includes('0:a:0?'),audio);
          // The RTSP description has no picture size. FFmpeg must read a keyframe to copy it.
          assert.ok(Number(args[args.indexOf('-probesize')+1])>=131072);
          assert.ok(Number(args[args.indexOf('-analyzeduration')+1])>=1000000);
          assert.equal(args.some(a=>a.startsWith('pipe:')),false);
        } else {
          output.video.write(Buffer.from('h264-sentinel'));
          assert.equal(child.stdin.read().toString(),'h264-sentinel');
          if (audio) {
            output.audio.write(Buffer.from('pcm-sentinel'));
            assert.equal(child.stdio[3].read().toString(),'pcm-sentinel');
          }
        }
        await media.stopSource();
        assert.equal(child.killed,true);
        assert.equal(media.running,false);
        if (beta) assert.equal(messages.length,1); // stop the exact handle, never a replacement by ID
        else {
          assert.equal(messages[1]?.type,'stop-live');
          assert.equal(messages[1].data.sessionID,media.session);
        }
        assert.equal(streamer.isLiveStreaming(),false);
        assert.equal(streamer.isBuffering(),true);
        assert.equal(transport.opened,1);
      },audio);
    }
  });

  await check('stream.replacement','Start without HKSV, survive a protocol switch and close on last release',()=>
    session(async({streamer,media,camera,launches,demand,deviceData,transport})=>{
      demand.wanted=true;
      deviceData.streaming_enabled=undefined;
      await media.tick();
      assert.equal(transport.opened,0);
      deviceData.streaming_enabled=true;
      deviceData.migrating=true;
      await media.tick();
      assert.equal(transport.opened,0);
      deviceData.migrating=false;
      await media.tick();
      assert.equal(transport.opened,1);
      assert.equal(streamer.isLiveStreaming(),true);
      assert.equal(streamer.isBuffering(),false);
      assert.equal(launches.length,1);
      await streamer.stopEverything();
      assert.equal(transport.active,false);
      const next=new Source({uuid:camera.uuid});
      next.video.codec='h264';
      next.audio.codec=beta?'opus':'pcm';
      if (beta) camera.video={videoCodec:'hevc'}; // WebRTC codec decision still pending
      camera.streamer=new Streamer(camera.uuid,deviceData,{transport:next});
      media.retryAt=0;
      await media.tick();
      assert.equal(launches[0].child.killed,true);
      assert.equal(launches.length,2);
      if (beta) assert.ok(launches[1].args.includes('libx264'));
      assert.equal(next.opened,1);
      assert.equal(camera.streamer.isLiveStreaming(),true);
      demand.wanted=false;
      await media.tick();
      assert.equal(launches[1].child.killed,true);
      assert.equal(camera.streamer.hasActiveStreams(),false);
      assert.equal(next.active,false);
    }));

  await check('stream.dispatch','Only the current camera source receives HomeKit, HKSV and publisher commands after migration',async()=>{
    // Use the same HomeKitDevice module as the copied Streamer. Bypassing its
    // listener registry would hide duplicate dispatch after a protocol switch.
    const dist=join(root,'dist');
    const {default:HomeKitDevice}=await import(pathToFileURL(join(dist,'HomeKitDevice.js')));
    const constants=await import(pathToFileURL(join(dist,'consts.js')));
    const transports=[];
    class Remote extends Source {
      constructor(options) {
        super(options);
        this.video.codec='h264';
        this.audio.codec=beta?'opus':'pcm';
        transports.push(this);
      }
    }
    const bindings={...constants,HomeKitDevice,Streamer,EventEmitter,path,isDeepStrictEqual,
      WebRTC:Remote,NexusTalk:Remote,HKSV3:class {},fs:{existsSync:()=>false}};
    const source=(await readFile(join(dist,'plugins/camera.js'),'utf8'))
      .replace(/^import [^;]+;/gm,'').replace(/^export \{[^;]+\} from [^;]+;/gm,'').replace(/^export (?:default )?/gm,'');
    const Camera=compileFunction(source+'\nreturn NestCamera;',Object.keys(bindings))(...Object.values(bindings));
    HomeKitDevice.PLUGIN_NAME='homebridge-nest-accfactory';
    const api={version:2.6,hap:{Characteristic:{HomeKitCameraActive:{ON:1}},uuid:{generate:hash}}};
    const camera=new Camera(undefined,api,{serialNumber:'fixture-switch',manufacturer:'Test',softwareVersion:'1',
      model:'Test',online:true,streaming_enabled:true,audio_enabled:true,description:'Synthetic',
      nest_google_device_uuid:'fixture-camera',streaming_protocols:['PROTOCOL_WEBRTC']});
    camera.controller={};
    const launches=[], owners=new Set();
    const posts=[], replies=[];
    const Media=helper(publisher(camera,launches),async(path,method,data)=>{
      if (path.startsWith('/internal/events/')) {
        posts.push(data.events);
        return replies.shift()?.();
      }
      return {wanted:false};
    });
    const media=new Media(camera);
    clearInterval(media.timer);
    const update=changes=>camera.message(HomeKitDevice.UPDATE,changes,{force:true});
    const send=(type,sessionID)=>camera.message(Streamer.MESSAGE,type,{sessionID,options:{includeAudio:false}});
    async function exercise() {
      const current=camera.streamer;
      owners.add(current);
      await send('start-buffer');
      const live=await send('start-live','home');
      const recording=await send('start-record','hksv');
      for (const output of [live,recording]) {
        if (beta) assert.deepEqual(Object.keys(output).sort(),['fragments','start','stop']);
        else assert.ok(output.video instanceof PassThrough,'Missing video pipe from the active Streamer');
      }
      const count=launches.length;
      await media.start(8554);
      assert.equal(launches.length,count+1);
      assert.equal(media.running,true);
      await send('stop-live','home');
      for (const owner of owners) {
        assert.equal(owner.isLiveStreaming(),owner===current);
        assert.equal(owner.isBuffering(),owner===current);
        assert.equal(owner.isRecording(),owner===current);
      }
      await media.stopSource();
      assert.equal(launches.at(-1).child.killed,true);
      assert.equal(current.isLiveStreaming(),false);
      assert.equal(current.isRecording(),true);
      await send('stop-record','hksv');
      await send('stop-buffer');
      assert.equal(current.hasActiveStreams(),false);
    }
    try {
      await setImmediate();
      await update({});
      await exercise();
      const original=camera.streamer, opened=transports[0].opened;
      await update({migrating:true});
      assert.equal(camera.streamer,undefined);
      await update({migrating:false,streaming_protocols:['PROTOCOL_NEXUSTALK']});
      const replacement=camera.streamer;
      assert.ok(replacement && replacement!==original);
      await exercise();
      await update({});
      assert.ok(camera.streamer===replacement);
      await exercise();
      assert.equal(transports.length,2);
      assert.equal(transports[0].opened,opened,'Retired camera transport was reopened');

      // Admission can capture the old owner while a protocol change ahead
      // of it in HomeKitDevice's queue creates the output on the new one.
      const count=launches.length;
      await Promise.all([update({streaming_protocols:['PROTOCOL_WEBRTC']}),media.start(8554)]);
      owners.add(camera.streamer);
      assert.notEqual(camera.streamer,replacement);
      assert.equal(launches.length,count);
      assert.equal(media.running,false);
      assert.equal(camera.streamer.hasActiveStreams(),false);
      assert.ok(transports.every(t=>!t.active));
      await exercise();

      // Real polls do not force UPDATE. HomeKitDevice suppresses an unchanged
      // history, so a transient recorder failure must recover on registration.
      camera.starnestMedia=media;
      const now=Date.now(), slow=Promise.withResolvers();
      const press=t=>({id:'ring',start_time:t,end_time:t,types:['doorbell']});
      const history=[press(now-1000),press(now-31000)];
      replies.push(()=>{throw Error('Temporary recorder failure');},()=>slow.promise);
      await camera.update({events:history});
      await setImmediate();
      await camera.update({events:history});
      await camera.update({events:[]});
      assert.equal(posts.length,1);
      assert.equal(posts[0].length,2);
      await media.tick();
      const firstAttempt=posts[1][0].firstAttempt;
      assert.ok(firstAttempt>=now && firstAttempt<=Date.now());
      assert.deepEqual(posts[1],[{...posts[0][0],firstAttempt}],'Retry only the press still in the recording window');
      await media.tick();
      assert.equal(posts.length,2,'An in-flight retry must stay single-flight');
      slow.resolve();
      await setImmediate();
      await media.tick();
      await camera.update({events:history});
      assert.equal(posts.length,2,'Do not resend acknowledged or expired presses');
    } finally {
      await media.stop();
      for (const owner of owners) await owner.stopEverything();
      assert.ok(transports.every(t=>!t.active));
    }
  });

  await check('stream.recovery','Publisher failure, retry, mute and privacy changes retain independent HKSV sessions',async()=>{
    await session(async({streamer,media,launches,messages,demand,deviceData,transport})=>{
      await streamer.onMessage('start-buffer',{});
      demand.wanted=true;
      await media.tick();
      const first=messages[0];
      launches[0].child.emit('exit',1,null);
      await setImmediate();
      assert.equal(streamer.isLiveStreaming(),false);
      assert.equal(media.running,false);
      assert.ok(media.retryAt>Date.now());
      await media.tick();
      assert.equal(launches.length,1);
      media.retryAt=0;
      if (beta) {
        transport.video.codec='h265';
        transport.audio.codec='aac';
      }
      await media.tick();
      assert.equal(launches.length,2);
      if (beta) {
        assert.ok(launches[1].args.includes('libx264'));
        assert.ok(launches[1].args.includes('libfdk_aac'));
        first.data.options.onClose(); // late notification from the retired owner
        assert.equal(media.running,true);
      }
      deviceData.audio_enabled=false;
      await media.tick();
      assert.equal(launches[1].child.killed,true);
      assert.ok(launches[2].args.includes('-an'));
      deviceData.streaming_enabled=false;
      await media.tick();
      assert.equal(launches[2].child.killed,true);
      assert.equal(streamer.isLiveStreaming(),false);
      assert.equal(streamer.isBuffering(),true);
      assert.equal(transport.opened,1);
      deviceData.streaming_enabled=true;
      const pending=media.start(8554);
      deviceData.streaming_enabled=false;
      await pending;
      assert.equal(launches.length,3,'Do not launch if privacy changes during start-live');
      assert.equal(streamer.isLiveStreaming(),false);
      assert.equal(streamer.isBuffering(),true);
      if (beta) {
        assert.throws(()=>media.startPublisher({input:{type:'rtp',url:input.replace('127.0.0.1','192.0.2.1')}}),
          /Invalid local camera input/);
      }
    });

    await session(async({streamer,media,launches,requests,demand,deviceData,cameraReplies})=>{
      await streamer.onMessage('start-buffer',{});
      demand.wanted=true;
      await media.tick();
      for (const setting of ['audio_enabled','streaming_enabled']) {
        const held=Promise.withResolvers();
        cameraReplies.push(held.promise);
        const poll=media.tick();
        const count=requests.length, previous=launches.at(-1);
        deviceData[setting]=false;
        await streamer.onUpdate(deviceData);
        await media.tick();
        assert.equal(requests.length,count,'Do not overlap registration requests');
        assert.equal(previous.child.killed,true,'Stop on privacy change even while registration is blocked');
        assert.equal(streamer.isLiveStreaming(),false);
        assert.equal(streamer.isBuffering(),true);
        held.resolve(demand);
        await poll;
        assert.equal(launches.at(-1),previous,'An old response cannot restart the retired publisher');
        if (setting==='audio_enabled') {
          await media.tick();
          assert.ok(launches.at(-1).args.includes('-an'));
        }
      }
    });

    // In 0.4.4 the output is registered only after transport.open completes,
    // so a stop-live delivered during setup can miss its output entirely.
    for (const restart of [false,true]) {
      await session(async({streamer,media,transport,launches})=>{
        const entered=Promise.withResolvers(), held=Promise.withResolvers();
        const open=transport.open.bind(transport);
        transport.open=async(...args)=>{entered.resolve();await held.promise;return open(...args);};
        const pending=media.start(8554);
        await entered.promise;
        const stopping=restart ? media.stopSource() : media.stop();
        const replacement=restart ? media.start(8554) : undefined;
        held.resolve();
        await Promise.all([pending,stopping,replacement]);
        assert.equal(launches.length,restart ? 1 : 0);
        assert.equal(streamer.isLiveStreaming(),restart);
        if (restart) {
          assert.equal(media.running,true);
          assert.equal(media.currentSource,true);
          await media.stop();
        }
        assert.equal(streamer.isLiveStreaming(),false);
        assert.equal(transport.active,false);
      });
    }
  });
}
