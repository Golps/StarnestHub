// Connect the 1.2.1 media adapter to each release's real Streamer API.
// Socket-backed RTP, the remote camera, recorder IPC and FFmpeg publisher are
// replaced. Source session allocation, return values and cleanup run upstream.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {cp,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {setImmediate} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {compileFunction} from 'node:vm';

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
      '  async prepare() {}',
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
    const demand={wanted:false,rtspPort:8554};
    const eventReplies=[];
    const Media=helper(launch,async (path,method,data)=>{
      requests.push({path,method,data});
      if (path.startsWith('/internal/events/')) return eventReplies.shift();
      return demand;
    });
    const media=new Media(camera);
    clearInterval(media.timer);
    try {
      await setImmediate(); // finish the constructor's registration tick
      assert.equal(media.id, hash('starnest-device:'+uuid));
      assert.equal(requests[0].path,'/internal/cameras/'+media.id);
      await test({streamer,transport,media,launches,requests,messages,demand,deviceData,camera,eventReplies});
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
      const pending=media.events([motion]);
      void media.events([{...motion,end_time:3100},other]);
      void media.events([person]);
      void media.events([person]);
      assert.equal(requests.length,4,'Only one events POST may be active');
      slow.resolve();
      await pending;
      assert.equal(requests.length,5,'A person revision must be delivered without another poll');
      assert.deepEqual(requests[4].data.events.sort((a,b)=>a.end-b.end),[
        {id:hash(other.id),start:1500,end:2400,categories:['motion','animal']},
        {id:hash(person.id),start:1500,end:3500,categories:['motion','person']},
      ]);
      await media.events([person,other]);
      assert.equal(requests.length,5,'Repeated rows are already acknowledged');

      const failed=hold();
      const retry=media.events([{...event,id:'retry'}]);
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

  await check('stream.recovery','Publisher failure, retry, mute and privacy changes retain independent HKSV sessions',()=>
    session(async({streamer,media,launches,messages,demand,deviceData,transport})=>{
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
    }));
}
