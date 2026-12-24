/* Run with Node 22 and a path to an isolated npm prefix containing the appliance plugins. */
'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const {once} = require('node:events');
const {createRequire} = require('node:module');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {test} = require('node:test');
const root = createRequire(path.resolve(process.argv[2], 'package.json'));
const load = createRequire(root.resolve('homebridge-google-nest-sdm'));
const config = {
  projectId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', gcpProjectId: 'example-project',
  clientId: 'fixture.apps.googleusercontent.com', clientSecret: 'fixture-secret', refreshToken: 'fixture-refresh',
  subscriptionId: 'projects/example-project/subscriptions/events',
};
const deviceList = '/v1/enterprises/'+config.projectId+'/devices';
const deviceName = 'enterprises/'+config.projectId+'/devices/example-camera';
const cameraTrait = 'sdm.devices.traits.CameraLiveStream';
const infoTrait = 'sdm.devices.traits.Info';

test('installed plugin refreshes OAuth, discovers a camera, requests a stream and consumes a Pub/Sub update', {timeout:20000}, async t => {
  const grpc = load('@grpc/grpc-js');
  const proto = load('@grpc/proto-loader').fromJSON(load('@google-cloud/pubsub/build/protos/protos.json'));
  const service = grpc.loadPackageDefinition(proto).google.pubsub.v1.Subscriber.service;
  const grpcServer = new grpc.Server();
  const subscribers = new Set();
  let acknowledged = false;
  grpcServer.addService(service, {
    StreamingPull(call) {
      call.on('data', msg => {
        if (msg.subscription === config.subscriptionId) subscribers.add(call);
        if (msg.ackIds?.includes('test-ack')) acknowledged = true;
      });
      call.on('error', () => {});
      call.on('end', () => call.end());
    },
    Acknowledge(call, reply) {
      acknowledged ||= call.request.ackIds.includes('test-ack');
      reply(null, {});
    },
  });
  const port = await new Promise((resolve,reject) => grpcServer.bindAsync('127.0.0.1:0',grpc.ServerCredentials.createInsecure(),(err,p)=>err?reject(err):resolve(p)));
  process.env.PUBSUB_EMULATOR_HOST = '127.0.0.1:' + port;
  t.after(() => { grpcServer.forceShutdown(); delete process.env.PUBSUB_EMULATOR_HOST; });

  const seen = [];
  const fixture = {name:deviceName, type:'sdm.devices.types.CAMERA', traits:{
    [cameraTrait]:{supportedProtocols:['RTSP']}, [infoTrait]:{customName:'Before'},
  }};
  const server = http.createServer(async (req,res) => {
    const chunks = []; for await(const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    let payload;
    if (req.url === '/token') {
      const form = new URLSearchParams(body);
      assert.equal(form.get('client_id'),config.clientId);
      assert.equal(form.get('client_secret'),config.clientSecret);
      payload = {access_token:'fixture-access',expires_in:3600,token_type:'Bearer'};
      if (form.get('grant_type') === 'authorization_code') {
        assert.equal(form.get('code'),'fixture-code');
        payload.refresh_token = config.refreshToken;
      } else {
        assert.equal(form.get('grant_type'),'refresh_token');
        assert.equal(form.get('refresh_token'),config.refreshToken);
      }
    } else {
      assert.equal(req.headers.authorization,'Bearer fixture-access');
      if (req.method === 'GET' && req.url === deviceList) payload = {devices:[fixture]};
      else if (req.url === '/v1/'+config.subscriptionId) payload = {name:config.subscriptionId,topic:'projects/example-project/topics/nest'};
      else {
        assert.equal(req.url,'/v1/'+deviceName+':executeCommand');
        assert.equal(JSON.parse(body).command, 'sdm.devices.commands.CameraLiveStream.GenerateRtspStream');
        payload = {results:{streamUrls:{rtspUrl:'rtsp://example.invalid/fixture'}}};
      }
    }
    seen.push(req.url);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(payload));
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin = 'http://127.0.0.1:'+server.address().port;
  const {SmartDeviceManagement} = load('./sdm/Api');
  const errors = [];
  const log = {debug(){}, info(){}, warn(){}, error(...args){errors.push(String(args[0]));}};
  const {deviceAccessSetup,sdmPlugin} = await import('../../portal/device-access.mjs');
  let stored;
  const setup = deviceAccessSetup({
    async api(route,method,data) {
      if(route.endsWith('/homebridge-nest-accfactory')) return [];
      assert.equal(route,'/config-editor/plugin/'+sdmPlugin);
      if(method==='POST') stored=data[0];
      return [];
    },
    fetchGoogle(destination,options) {
      const url = new URL(destination);
      assert.ok(['oauth2.googleapis.com','smartdevicemanagement.googleapis.com','pubsub.googleapis.com'].includes(url.hostname));
      return fetch(new URL(url.pathname,origin),options);
    },
  });
  const flow = await setup.start(config,'fixture-owner');
  const state = new URL(flow.url).searchParams.get('state');
  const result = await setup.finish({returnUrl:'https://www.google.com/?code=fixture-code&state='+state},flow.key,'fixture-owner');
  assert.equal(result.devices,1);
  assert.equal(stored.platform,sdmPlugin);
  root(sdmPlugin)({registerPlatform(name,platform){assert.equal(name,sdmPlugin);assert.equal(typeof platform,'function');}});
  const client = new SmartDeviceManagement(stored,log);
  t.after(async()=>{await client.subscription.close(); await client.pubSubClient.close();});
  // Exercise the real clients and codecs. Redirect only the two expected
  // Google HTTP destinations into the local fixture before they reach the wire.
  const transport = client.oauth2Client.transporter;
  const request = transport.request.bind(transport);
  transport.request = opts => {
    const url = new URL(opts.url);
    assert.ok(['oauth2.googleapis.com','smartdevicemanagement.googleapis.com'].includes(url.hostname));
    return request({...opts,url:new URL(url.pathname+url.search,origin)});
  };
  assert.equal(await client.pubSubClient.auth.getClient(),client.oauth2Client);
  const devices = await client.list_devices();
  assert.equal(devices?.length,1,errors.join('; '));
  const [camera] = devices;
  assert.equal(camera.getName(), deviceName);
  assert.equal((await camera.generateStream()).streamUrls.rtspUrl,'rtsp://example.invalid/fixture');
  assert.deepEqual(seen,['/token',deviceList,'/v1/'+config.subscriptionId,'/token',deviceList,'/v1/'+deviceName+':executeCommand']);
  for(let i=0;i<100 && !subscribers.size;i++) await delay(30);
  assert.ok(subscribers.size,'Subscriber opened a stream');
  const event={resourceUpdate:{name:deviceName,traits:{[infoTrait]:{customName:'After'}}}};
  [...subscribers][0].write({receivedMessages:[{ackId:'test-ack',message:{messageId:'event-1',publishTime:{seconds:Math.floor(Date.now()/1000)},data:Buffer.from(JSON.stringify(event))}}]});
  for(let i=0;i<150 && !acknowledged;i++) await delay(30);
  assert.equal((await camera.getTrait(infoTrait)).customName,'After');
  assert.ok(acknowledged,'Event acknowledged through gRPC');
  assert.deepEqual(errors,[]);
});

test('installed camera streamer negotiates H.264 and Opus with a loopback WebRTC peer', {timeout:30000}, async t => {
  const {RTCPeerConnection, MediaStreamTrack, RtpHeader, RtpPacket} = load('werift');
  const video = new MediaStreamTrack({kind:'video'});
  const {WebRtcNestStreamer} = load('./NestStreamer');
  const loopback = {
    iceServers:[], iceUseDefaultStunServer:false, iceAdditionalHostAddresses:['127.0.0.1'],
    iceInterfaceAddresses:{udp4:'127.0.0.1'}, iceUseIpv4:true, iceUseIpv6:false,
  };
  let answerer, stopped;
  const errors = [];
  const log = {debug(){},info(){},warn(){},error(message){errors.push(message);}};
  const camera = {
    getDisplayName:()=> 'Fixture camera',
    async generateStream(sdp) {
      assert.match(sdp,/H264\/90000/i);
      assert.match(sdp,/opus\/48000/i);
      assert.match(sdp,/m=application/);
      answerer = new RTCPeerConnection({...loopback,codecs:stream.pc.getConfiguration().codecs});
      await answerer.setRemoteDescription({type:'offer',sdp});
      answerer.addTrack(video);
      await answerer.setLocalDescription(await answerer.createAnswer());
      return {answerSdp:answerer.localDescription.sdp,mediaSessionId:'fixture-session'};
    },
    async stopStream(token){stopped=token;},
  };
  const stream = new WebRtcNestStreamer(log,camera,{});
  t.after(async()=>{if (!stopped) await stream.teardown();await answerer?.close();});
  const init = stream.initialize();
  stream.pc.setConfiguration(loopback);
  const media = await init;
  assert.match(media.stdin,/H264\/90000/);
  assert.match(media.stdin,/opus\/48000/);
  for(let i=0;i<150 && stream.pc.connectionState!=='connected';i++) await delay(30);
  assert.equal(stream.pc.connectionState,'connected');
  const sink = require('node:dgram').createSocket('udp4');
  t.after(()=>sink.close());
  sink.bind(Number(/m=video (\d+)/.exec(media.stdin)[1]),'127.0.0.1');
  await once(sink,'listening');
  const payload = Buffer.from([0x65,0x88,0x84,0x21]);
  const packet = once(sink,'message',{signal:AbortSignal.timeout(5000)});
  for(let i=1;i<=6;i++) {
    video.writeRtp(new RtpPacket(new RtpHeader({payloadType:97,sequenceNumber:i,timestamp:9000+i*3000,ssrc:1,marker:true}),payload));
    await delay(20);
  }
  assert.deepEqual(RtpPacket.deSerialize((await packet)[0]).payload,payload);
  await stream.teardown();
  assert.equal(stopped,'fixture-session');
  assert.deepEqual(errors,[]);
});

// Launch and event delivery both happen once upstream. A household outage must not leave them stopped.
test('installed plugin finds devices once Google becomes reachable', {timeout:10000}, async () => {
  const {Platform} = load('./Platform');
  const lines = [];
  const log = {debug(){},warn(){},info(line){lines.push(line);},error(line){lines.push(line);}};
  const platform = Object.create(Platform.prototype);
  let attempts = 0;
  Object.assign(platform,{log,config:{},accessories:[],discoveryDelay:10,
    api:{hap:{uuid:{generate:name=>name}}},
    smartDeviceManagement:{async list_devices(){return ++attempts < 3 ? undefined : [];}}});
  await platform.discoverDevices();
  assert.equal(attempts,1);
  for(let i=0;i<100 && attempts<3;i++) await delay(20);
  await delay(200);
  assert.equal(attempts,3,'Discovery stops after it succeeds');
  assert.deepEqual(lines,['Connected to Google Device Access (0 devices).']);
});

test('installed plugin resumes events and catches up after Google refuses the subscription', {timeout:20000}, async t => {
  const grpc = load('@grpc/grpc-js');
  const proto = load('@grpc/proto-loader').fromJSON(load('@google-cloud/pubsub/build/protos/protos.json'));
  const grpcServer = new grpc.Server();
  let refuse = true, open = 0;
  grpcServer.addService(grpc.loadPackageDefinition(proto).google.pubsub.v1.Subscriber.service, {
    StreamingPull(call) {
      call.on('error',()=>{});
      call.on('end',()=>call.end());
      if(refuse) call.emit('error',{code:grpc.status.UNAUTHENTICATED,details:'synthetic refusal'});
      else open++;
      call.on('data',()=>{});
    },
    Acknowledge(call,reply){reply(null,{});},
  });
  const port = await new Promise((resolve,reject) => grpcServer.bindAsync('127.0.0.1:0',grpc.ServerCredentials.createInsecure(),(err,p)=>err?reject(err):resolve(p)));
  process.env.PUBSUB_EMULATOR_HOST = '127.0.0.1:' + port;
  t.after(() => { grpcServer.forceShutdown(); delete process.env.PUBSUB_EMULATOR_HOST; });
  const {SmartDeviceManagement} = load('./sdm/Api');
  const lines = [];
  const log = {debug(){},warn(){},info(line){lines.push(line);},error(...args){assert.equal(args.length,1);lines.push(args[0]);}};
  const client = new SmartDeviceManagement(config,log);
  t.after(async()=>{await client.subscription.close(); await client.pubSubClient.close();});
  let name = 'Before', offline = false;
  client.smartdevicemanagement = {enterprises:{devices:{async list(){
    if(offline){offline=false;throw Object.assign(Error('invalid_grant'),{code:400});}
    return {data:{devices:[{name:deviceName,type:'sdm.devices.types.CAMERA',traits:{[infoTrait]:{customName:name}}}]}};
  }}}};
  const [camera] = await client.list_devices();
  name = 'After'; offline = true;
  client.resumedAt = Date.now(); client.resumeDelay = 10;
  for(let i=0;i<300 && !lines.some(line=>/^Could not reconnect/.test(line));i++) await delay(20);
  refuse = false;
  for(let i=0;i<300 && !open;i++) await delay(20);
  assert.ok(open,'The subscription opened again');
  assert.equal((await camera.getTrait(infoTrait)).customName,'After');
  assert.match(lines[0],/^Google event delivery stopped: /);
  assert.equal(lines[1],'Could not reconnect to Google: HTTP 400: invalid_grant');
  assert.equal(lines.at(-1),'Reconnected to Google Device Access.');
});
