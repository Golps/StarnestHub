import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {cameraDiscovery, discoveredCameras} from './google-devices.mjs';
import {probeSession, primarySource} from './google-session.mjs';
import {previewGoogleHome, compareCameras, previewModernCamera} from './pilot.mjs';

export async function run({plugin, beta, check}) {
  const pkg = JSON.parse(await readFile(join(plugin,'package.json'),'utf8'));
  const handoff = {refreshToken:'handoff-only', deviceId:'11111111-2222-4333-8444-555555555555'};
  const account = {name:'Test', type:'google', cookie:'old-session', issueToken:'https://accounts.google.com/example'};
  const config = {platform:'NestAccfactory', accounts:[account], options:{exclude:true},
    devices:[{serialNumber:'LabDoor1', exclude:false, starnestExposeLight:false, starnestExposeMotion:true},
      {serialNumber:'Hidden', exclude:true, modernCamera:false}]};
  const initial = structuredClone(config);
  const {protobuf:current, homegraph} = await cameraDiscovery(plugin,beta,config);
  const args = {pkg, platforms:[config], handoff, current};
  const {accountCredentials} = beta ? await import(pathToFileURL(join(plugin,'dist/accounts/credentials.js'))) : {};
  const probes = {
    accountCredentials,
    testConnection: account => probeSession({plugin,account}),
    async discover(candidate) {
      const source = await primarySource(plugin,candidate);
      return discoveredCameras(plugin,candidate,source);
    },
  };

  await check('google.preflight','Validate an isolated sign-in before comparing the explicitly selected API',async()=>{
    const existing = {...config,accounts:[{name:'Test',type:'googlehome',...handoff,refreshToken:'old-handoff',useHomeGraph:true}]};
    for (const [platform,useHomeGraph,graph] of [
      [config,undefined,false],[config,true,true],[existing,undefined,true],[existing,false,false],
    ]) {
      let staged;
      const result = await previewGoogleHome({...args,platforms:[platform],useHomeGraph}, {...probes,discover(candidate) {
        staged = candidate;
        return probes.discover(candidate);
      }});
      assert.deepEqual(result, beta
        ? {status:'matched',source:graph ? 'HomeGraph' : 'Protobuf',cameras:1}
        : {status:'unsupported'});
      if (beta) {
        assert.ok(isDeepStrictEqual(staged, {...config,accounts:[{name:'Test',type:'googlehome',...handoff,
          useHomeGraph:graph}]}), 'Unexpected account or settings change');
        staged.devices[0].exclude = true;
      } else assert.equal(staged, undefined);
    }
    assert.ok(isDeepStrictEqual(config,initial));
  });

  await check('google.refusal','Deny unreviewed versions, ambiguous setups, failed sign-in and silent API fallback',async()=>{
    let calls = 0;
    const count = () => { calls++; };
    const refuse = async (changes, status, hooks = {}) => {
      const result = await previewGoogleHome({...args,...changes},
        {...probes,testConnection:count,discover:count,...hooks});
      assert.deepEqual(result,{status:beta ? status : 'unsupported'});
    };
    for (const wrong of [{...pkg,version:'1.0.0-beta.28'}, {...pkg,name:'another-plugin'}])
      await refuse({pkg:wrong},'unsupported');
    for (const platforms of [[],[config,config],[config,{platform:'homebridge-google-nest-sdm'}],
      [{...config,accounts:[{...account,type:'googlehome',useHomeGraph:'true'}]}],
      [{...config,accounts:[account,account]}],[{...config,accounts:[{...account,exclude:true}]}],
      [{...config,devices:{old:true}}],[{...config,devices:[...config.devices,{serialNumber:' labdoor1 '}]}]])
      await refuse({platforms},'configuration');
    for (const bad of [{refreshToken:'missing-id'}, {...handoff,cookie:'mixed'}, {...handoff,useHomeGraph:true}])
      await refuse({handoff:bad},'handoff');
    for (const bad of [{...handoff,deviceId:'broken'},{...handoff,refreshToken:'bad\nvalue'}])
      await refuse({handoff:bad},'unverified');
    await refuse({useHomeGraph:'true'},'handoff');
    await refuse({},'authorization',{testConnection:account=>probeSession({plugin,account,denied:true})});
    await refuse({},'authorization',{testConnection:async()=> 'timeout'});
    await refuse({current:[]},'inventory');
    await refuse({},'inventory',{...probes,discover:async()=>({source:'Protobuf',rows:[{...current[0],full:false}]})});
    await refuse({useHomeGraph:true},'inventory',{...probes,discover:async()=>({source:'Protobuf',rows:current})});
    await refuse({},'unverified',{...probes,discover:async()=>{throw Error(handoff.refreshToken);}});
    assert.equal(calls,0);
    assert.ok(isDeepStrictEqual(config,initial));
  });

  await check('google.pending','Reject changes to access or camera state during sign-in and discovery',async()=>{
    const edits = [
      input => { input.useHomeGraph = true; },
      input => { input.handoff.refreshToken = 'replaced'; },
      input => { input.current[0].data.streaming_enabled = false; },
      input => { input.current[0].data.audio_enabled = true; },
      input => { input.current[0].data.online = false; },
      input => { input.current[0].data.migrating = true; },
      input => { input.platforms[0].devices[0].exclude = true; },
      input => { input.platforms[0].devices[0].starnestExposeMotion = false; },
      input => { input.platforms[0].accounts[0].cookie = 'replaced'; },
      input => { input.platforms = [...input.platforms,{platform:'homebridge-google-nest-sdm'}]; },
    ];
    for (const phase of ['sign-in','discovery']) {
      for (const edit of edits) {
        const input = structuredClone(args);
        let discoveries = 0;
        const result = await previewGoogleHome(input,{
          accountCredentials,
          async testConnection() {
            if (phase === 'sign-in') edit(input);
            return 'success';
          },
          async discover() {
            discoveries++;
            if (phase === 'discovery') edit(input);
            return {source:'Protobuf',rows:current};
          },
        });
        assert.deepEqual(result,{status:beta ? 'stale' : 'unsupported'});
        assert.equal(discoveries,beta && phase === 'discovery' ? 1 : 0);
      }
    }
  });

  await check('google.parity','Require a complete one-to-one WebRTC camera inventory with unchanged privacy',()=>{
    const rows = beta ? homegraph : current;
    const [entry] = rows;
    const change = data => ({full:true,data:{...entry.data,...data}});
    assert.ok(compareCameras(current,rows));
    const second = change({serialNumber:'OTHER'});
    assert.ok(compareCameras([...current,second],[second,entry]));
    for (const invalid of [[],[entry,entry],[entry,second],[{...entry,full:false}],
      ...[{serialNumber:'other'},{serialNumber:' LABDOOR1'},{type:'Camera'},{excluded:true},{streaming_enabled:false},
        {audio_enabled:true},{audio_enabled:undefined},{has_motion_detection:false},
        {online:false},{online:undefined},{migrating:true},{migrating:undefined},
        {streaming_protocols:['PROTOCOL_NEXUSTALK']}].map(data=>[change(data)])]) {
      assert.equal(compareCameras(current,invalid),false);
      assert.equal(compareCameras(invalid,current),false);
    }
  });

  await check('modern.selection','Preview exactly one per-camera override with settings and exclusions intact',async()=>{
    const apple = {hubs:[27],viewers:[27,28]};
    const options = {pkg,config,current,serialNumber:'LABDOOR1',enabled:true,apple};
    const devices = previewModernCamera(options);
    if (beta) {
      assert.deepEqual(devices,[{...config.devices[0],modernCamera:true},config.devices[1]]);
      const candidate = {...config,devices};
      const mapped = await cameraDiscovery(plugin,beta,candidate);
      for (const [row] of [mapped.protobuf,mapped.homegraph]) {
        assert.equal(row.data.modernCamera,true);
        assert.equal(row.data.audio_enabled,false);
      }
      const off = previewModernCamera({...options,config:candidate,enabled:false});
      assert.deepEqual(off,[{...config.devices[0],modernCamera:false},config.devices[1]]);
    } else assert.equal(devices,undefined);
    for (const change of [{enabled:'true'},{serialNumber:'Hidden'},{config:{...config,devices:{}}},
      {apple:undefined},{apple:{...apple,hubs:[27,26]}},{apple:{...apple,viewers:[26]}},{apple:{...apple,viewers:[]}},
      ...[{has_microphone:false},{excluded:true},{online:false},{migrating:true}].map(data=>({
        current:[{full:true,data:{...current[0].data,...data}}],
      }))])
      assert.equal(previewModernCamera({...options,...change}),undefined);
    assert.ok(isDeepStrictEqual(config,initial));
  });
}
