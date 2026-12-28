import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileFunction} from 'node:vm';

const digest = data => createHash('sha256').update(data).digest('hex');
const serial = 'lab-Flood-01';
const name = 'homebridge-nest-accfactory';

// Exercise the installed mapping without starting discovery or an account.
async function cameraOverrides(plugin, beta) {
  const read = file => readFile(join(plugin,'dist',file),'utf8');
  const system = await read('system.js');
  let resolve;
  if (beta) {
    assert.ok(system.includes("import { processConfig, resolveDeviceOptions } from './config.js';"));
    const config = await read('config.js');
    const resolver = config.match(/^function resolveDeviceOptions\(config, deviceData\) \{[\s\S]*?^\}/m);
    assert.ok(resolver, 'Missing beta device resolver');
    resolve = compileFunction(resolver[0] + '\nreturn resolveDeviceOptions;')();
  }
  const mappings = system.match(/const (?:starnestOptions|\{ deviceOptions \}) = [^;]+;\s+deviceData\.starnestExposeMotion = [^;]+;\s+deviceData\.starnestExposeLight = [^;]+;/g);
  assert.equal(mappings?.length, 1, 'Expected one camera opt-in mapping');
  const map = compileFunction(mappings[0], ['serialNumber','deviceData','resolveDeviceOptions']);
  return (config, serialNumber, excluded) => {
    const data = {excluded};
    map.call({config},serialNumber,data,resolve);
    return data;
  };
}

export async function run({root, plugin, starnest, beta, check}) {
  const load = f => import(pathToFileURL(join(starnest,'portal', f+'.mjs')));
  const {deviceInventory} = await load('devices');
  const {default: Device} = await import(pathToFileURL(join(plugin,'dist/HomeKitDevice.js')));
  const issued = [];
  const api = {hap:{uuid:{generate(seed) {
    issued.push(seed);
    // Opaque deterministic stand-in. We assert the exact seed entering HAP.
    return digest(seed).slice(0,32);
  }}}};
  const idFor = s => Device.generateUUID(name,api,s);
  const uuid = idFor(serial);
  const mediaId = digest('starnest-device:' + uuid);

  await check('identity.seed','Both plugin registration and HAP UUID inputs match the baseline', async()=>{
    const source = await readFile(join(plugin,'dist/index.js'),'utf8');
    assert.ok(source.includes("HomeKitDevice.PLUGIN_NAME = 'homebridge-nest-accfactory'"));
    assert.ok(source.includes("HomeKitDevice.PLATFORM_NAME = 'NestAccfactory'"));
    assert.equal(idFor(serial.toUpperCase()),uuid);
    assert.notEqual(idFor('lab-door-02'),uuid);
    assert.deepEqual(issued, ['homebridge-nest-accfactory_LAB-FLOOD-01',
      'homebridge-nest-accfactory_LAB-FLOOD-01','homebridge-nest-accfactory_LAB-DOOR-02']);
  });

  await check('identity.qr','Main bridge selection, paired status and setup payload survive a synthetic restart',async()=>{
    const {pairingDetails} = await load('pairing');
    const main = {_main:true, isPaired:true,displayName:'Lab',pincode:'123-45-678',setupCode:'X-HM://000000000LAB1'};
    const info = pairingDetails([{isPaired:false}, main]);
    assert.equal(info.isPaired,true);
    assert.equal(info.pincode,main.pincode);
    assert.ok(info.qrDataUrl?.startsWith('data:image/svg+xml;base64,'));
    assert.ok(JSON.stringify(info)===JSON.stringify(pairingDetails(JSON.parse(JSON.stringify(main)))));
    assert.equal(pairingDetails({}).qrDataUrl,null);
  });

  const accessory = {UUID:uuid, plugin:name, displayName:'Lab', category:17,
    services:[{UUID:'0000003E-test',characteristics:[
      {UUID:'00000030-test',value:serial},{UUID:'00000021-test',value:'Nest Cam with floodlight'}]}]};
  const original = {platform:'NestAccfactory',options:{exclude:true},accounts:[{type:'google',cookie:'dummy'}],
    homes:[{id:'fixture'}],devices:[{serialNumber:serial.toUpperCase(),exclude:false,extra:42},
      {serialNumber:'lab-other',exclude:true}]};
  const fail=(status,msg)=>{throw Object.assign(new Error(msg),{status});};
  await check('portal.controls','Portal opt-ins reach patched device data without changing exclusion, identity or unrelated settings',async()=>{
    const map = await cameraOverrides(plugin,beta);
    let config=structuredClone(original);
    const calls=[];
    const open = ()=>deviceInventory({stateDir:root,fail,api:async(path,method,data)=>{
      calls.push(method);
      if(path==='/server/restart' && method==='PUT')return {};
      assert.equal(path,'/config-editor/plugin/'+name);
      if(method==='GET')return [structuredClone(config)];
      assert.equal(method,'POST');
      assert.equal(data.length,1);
      config = structuredClone(data[0]);
    }});
    const inventory=await open();
    const devices=await inventory.list([accessory,{...accessory,plugin:'unrelated'}],[config]);
    assert.equal(devices.length,1);
    assert.equal(devices[0].id,mediaId);
    assert.equal(devices[0].homekitEnabled,true);
    assert.deepEqual(devices[0].controls,{motion:false,light:false});
    let previous={homekitEnabled:devices[0].homekitEnabled,controls:devices[0].controls};
    for(const [enabled,motion,light] of [[true,true,false],[true,false,true],[false,false,false],[true,true,true]]) {
      const result=await inventory.apply([{id:mediaId,enabled,options:{motion,light},previous}],'synthetic');
      assert.equal(result.restarting,true);
      const expected=structuredClone(original);
      Object.assign(expected.devices[0],{exclude:!enabled,starnestExposeMotion:motion,starnestExposeLight:light});
      assert.deepEqual(map(config,serial,!enabled),
        {excluded:!enabled,starnestExposeMotion:motion,starnestExposeLight:light});
      assert.deepEqual(map(config,'LAB-OTHER',true),
        {excluded:true,starnestExposeMotion:false,starnestExposeLight:false});
      assert.deepEqual(config,expected);
      const reloaded=await (await open()).list([], [config]);
      assert.equal(reloaded[0].homekitEnabled,enabled);
      assert.deepEqual(reloaded[0].controls,{motion,light});
      assert.equal(reloaded[0].id,mediaId);
      previous={homekitEnabled:reloaded[0].homekitEnabled,controls:reloaded[0].controls};
    }
    const malformed=structuredClone(config);
    Object.assign(malformed.devices[0],{starnestExposeMotion:'true',starnestExposeLight:1});
    for(const id of [serial, 'missing']) assert.deepEqual(map(malformed,id,false),
      {excluded:false,starnestExposeMotion:false,starnestExposeLight:false});
    assert.deepEqual(calls,Array(4).fill(['GET','POST','PUT']).flat());

    // A motion toggle from an older tab carries the old sharing and light switches.
    const stale={id:mediaId,enabled:true,options:{motion:false,light:true},previous};
    const before=structuredClone(config);
    for(const field of ['exclude','starnestExposeLight']) {
      config=structuredClone(before);
      config.devices[0][field]=!config.devices[0][field];
      const saved=structuredClone(config);
      await assert.rejects(inventory.apply([stale],'synthetic'),{status:409});
      assert.deepEqual(config,saved);
    }
    assert.deepEqual(calls.slice(12),['GET','GET']);
  });
  await check('portal.reject','Ambiguous platforms and unsupported controls cause no write or restart', async()=>{
    const calls=[];
    const inv=await deviceInventory({stateDir:root,fail,api:async(path,method)=>{
      calls.push(method);return [original,original];
    }});
    await inv.list([accessory],[original]);
    const choice={id:mediaId,enabled:true};
    await assert.rejects(inv.apply([{...choice,options:{humidity:true}}]),{status:400});
    await assert.rejects(inv.apply([choice,choice]),{status:400});
    await assert.rejects(inv.apply([choice]),{status:409});
    assert.deepEqual(calls,['GET']);

    // A valid cached ID must not make saving an unsupported saved shape destructive.
    const legacy={ [serial]:{exclude:false}, 'lab-other':{exclude:true,extra:{preserve:42}} };
    for(const devices of [legacy,'unsupported']) {
      const stored={...original,devices};
      const before=JSON.stringify(stored);
      const writes=[];
      const existing=await deviceInventory({stateDir:root,fail,api:async(path,method)=>{
        writes.push(method);
        return [stored];
      }});
      await assert.rejects(existing.apply([choice]),error=>error.status===409&&/device/i.test(error.message));
      assert.deepEqual(writes,['GET']);
      assert.equal(JSON.stringify(stored),before);
      assert.ok((await existing.list([],[stored])).length>0);
    }
  });
  await check('portal.sdm','SDM onboarding refuses an existing Accfactory account before authorization', async()=>{
    const {deviceAccessSetup}=await load('device-access');
    const actions=[];
    const setup=deviceAccessSetup({api:async(path,verb)=>{
      assert.equal(path,'/config-editor/plugin/'+name);actions.push(verb);
      return [{accounts:[{type:beta?'googlehome':'google'}]}];
    }});
    await assert.rejects(setup.start({},'synthetic'),{status:409});
    assert.deepEqual(actions,['GET']);
  });
}
