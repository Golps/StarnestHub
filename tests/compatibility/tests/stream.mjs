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
const noPipe = 'Beta start-live returns start/fragments/stop, so CameraMedia cannot supply the recorder or RTSPS publisher';

async function modules(root,plugin,starnest,beta) {
  await cp(join(plugin,'dist'),join(root,'dist'),{recursive:true});
  await cp(join(plugin,'package.json'), join(root,'package.json'));
  const directory = join(root,'dist',beta?'camera':'plugins/camera');
  if (beta) {
    // Do not fake Streamer's public result. Only its internal UDP/RTSP endpoint.
    await writeFile(join(directory,'rtpmuxer.js'), [
      'export default class Endpoint {',
      '  closed=false; waitingForDrain=true;',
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
  if (!beta) assert.equal(await readFile(join(plugin,'dist/starnest-camera-media.mjs'),'utf8'),original);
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
      const result=await streamer.onMessage(type,data);
      messages.push({ns,type,data,result});
      return result;
    }};
    const Media=helper((file,args)=>{
      const child=new EventEmitter();
      child.stdin=new PassThrough();
      child.stdio=[child.stdin,null,null,new PassThrough()];
      child.kill=()=>{child.killed=true;child.exitCode=0;};
      launches.push({file,args,child});
      return child;
    },async (path,method,data)=>{
      requests.push({path,method,data});
      return {wanted:false};
    });
    const media=new Media(camera);
    clearInterval(media.timer);
    try {
      await setImmediate(); // finish the constructor's registration tick
      assert.equal(media.id, hash('starnest-device:'+uuid));
      assert.equal(requests[0].path,'/internal/cameras/'+media.id);
      await test({streamer,transport,media,launches,requests,messages});
    } finally {
      await media.stop();
      await streamer.stopEverything();
      assert.equal(streamer.hasActiveStreams(),false);
      assert.equal(transport.active,false);
    }
  }

  await check('stream.events','Classifications cross the helper boundary once, with hashed IDs and finite event times',()=>
    session(async({media,requests})=>{
      const event={id:'fixture-event',start_time:1500,end_time:2400,types:['motion','animal-cat','motion','private']};
      await media.events([event,{...event,end_time:NaN}]);
      await media.events([event]);
      assert.equal(requests.length,2);
      assert.deepEqual(requests[1],{method:'POST',path:'/internal/events/'+media.id,data:{events:[
        {id:hash(event.id),start:1500,end:2400,categories:['motion','animal']},
      ]}});
      await media.events([{...event,end_time:3000}]);
      assert.equal(requests[2].data.events[0].end,3000);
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

  await check('stream.publisher','Check live pipe contract, optional audio, publisher arguments and independent HKSV buffering',async()=>{
    let missing=0;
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
        if (beta && !output.video) {
          assert.deepEqual(Object.keys(output).sort(),['fragments','start','stop']);
          assert.ok(Object.values(output).every(x=>typeof x==='function'));
          assert.equal(launches.length,0);
          assert.equal(media.running,false);
          assert.ok(media.retryAt>0);
          missing++;
        } else {
          assert.equal(launches.length,1);
          const {file,args,child}=launches[0];
          assert.equal(file,'/usr/local/bin/ffmpeg');
          assert.equal(args.at(-1),'rtsp://127.0.0.1:8554/'+media.id);
          assert.equal(args[args.indexOf('-c:v')+1],'copy');
          assert.equal(args.includes('libfdk_aac'),audio);
          assert.equal(args.includes('-an'),!audio);
          assert.equal(media.running,true);
          output.video.write(Buffer.from('h264-sentinel'));
          assert.equal(child.stdin.read().toString(),'h264-sentinel');
          if (audio) {
            output.audio.write(Buffer.from('pcm-sentinel'));
            assert.equal(child.stdio[3].read().toString(),'pcm-sentinel');
          }
          await media.stopSource();
          assert.equal(child.killed,true);
        }
        assert.equal(messages[1]?.type,'stop-live');
        assert.equal(messages[1].data.sessionID,media.session);
        assert.equal(streamer.isLiveStreaming(),false);
        assert.equal(streamer.isBuffering(),true);
        assert.equal(transport.opened,1);
      },audio);
    }
    if(missing===2) assert.fail(noPipe);
    assert.equal(missing,0);
  },noPipe);
}
