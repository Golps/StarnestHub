import assert from 'node:assert/strict';
import test from 'node:test';
import {deviceAccessSetup, sdmPlugin} from '../portal/device-access.mjs';

const project = {
  clientId:'example.apps.googleusercontent.com', clientSecret:'synthetic-client-secret',
  projectId:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  subscriptionId:'projects/example-project/subscriptions/example-events',
};
function fixture({subscription={}, credentials={}, devices=[{}]}={}) {
  const saved = [], urls = [];
  let legacy = [], clock = 0, errorHost, existing;
  async function api(path, method, body) {
    if (path.endsWith('homebridge-nest-accfactory')) return legacy;
    assert.equal(path, '/config-editor/plugin/'+sdmPlugin);
    if (method==='POST') saved.push(body);
    return [{platform:sdmPlugin, customField:true, ...existing}];
  }
  async function fetchGoogle(url, options) {
    const host=new URL(url).hostname;
    urls.push(host);
    assert.equal(options.redirect,'error');
    if(host===errorHost)return new Response('synthetic private detail',{status:403});
    if(host==='oauth2.googleapis.com'){
      assert.equal(options.body.get('code'),'synthetic-code');
      assert.equal(options.body.get('redirect_uri'),'https://www.google.com');
      return Response.json({refresh_token:'synthetic-refresh',access_token:'synthetic-access',...credentials});
    }
    assert.equal(options.headers.Authorization,'Bearer synthetic-access');
    if(host==='smartdevicemanagement.googleapis.com')return Response.json({devices});
    assert.equal(host,'pubsub.googleapis.com');
    return Response.json({name:project.subscriptionId,topic:'projects/example-project/topics/example-events',...subscription});
  }
  const flow=deviceAccessSetup({api,fetchGoogle,now:()=>clock});
  async function start() {
    const {key,url}=await flow.start(project,'owner');
    const auth=new URL(url);
    assert.equal(auth.hostname,'nestservices.google.com');
    assert(!url.includes(project.clientSecret));
    assert.match(auth.searchParams.get('scope'),/sdm\.service.*pubsub/);
    return {key,address:'https://www.google.com/?code=synthetic-code&state='+auth.searchParams.get('state')};
  }
  return {flow,start,saved,urls,configure(value){existing=value;},expire(){clock+=16*60000;},legacy(){legacy=[{accounts:[{type:'google'}]}];},deny(host){errorHost=host;}};
}
test('SDM validates access and saves only the new platform, without disclosing tokens',async()=>{
  const f=fixture(), {key,address}=await f.start();
  const result=await f.flow.finish({returnUrl:address},key,'owner');
  assert.deepEqual(result,{devices:1});assert.equal(f.saved.length,1);
  assert.equal(f.saved[0][0].platform,sdmPlugin);assert.equal(f.saved[0][0].customField,true);
  assert.equal(f.saved[0][0].gcpProjectId,'example-project');
  assert.equal(f.saved[0][0].refreshToken,'synthetic-refresh');
  await assert.rejects(f.flow.finish({returnUrl:address},key,'owner'),/expired/);
});
test('a flow is private to its browser, time-limited and restricted to the expected return',async()=>{
  const f=fixture(),{key,address}=await f.start();
  for(const url of [address.replace('www.google.com','example.org'),address+'bad']){
    await assert.rejects(f.flow.finish({returnUrl:url},key,'owner'),/this setup/);
  }
  await assert.rejects(f.flow.finish({returnUrl:address},'other-browser','owner'),/expired/);
  f.expire();await assert.rejects(f.flow.finish({returnUrl:address},key,'owner'),/expired/);
  assert.equal(f.urls.length,0);assert.equal(f.saved.length,0);
});
test('existing hub connections and failed setup attempts leave configuration intact',async()=>{
  const f=fixture(),{key,address}=await f.start();f.legacy();
  await assert.rejects(f.flow.start(project,'owner'),/already has/);
  await assert.rejects(f.flow.finish({returnUrl:address},key,'owner'),/already has/);
  assert.deepEqual(f.urls,[]);assert.deepEqual(f.saved,[]);
  for(const host of ['oauth2.googleapis.com','smartdevicemanagement.googleapis.com','pubsub.googleapis.com']){
    const denied=fixture(),attempt=await denied.start();denied.deny(host);
    await assert.rejects(denied.flow.finish({returnUrl:attempt.address},attempt.key,'owner'),e=>e.status===400&&!e.message.includes('synthetic private'));
    assert.deepEqual(denied.saved,[]);
  }
});

test('Device Access rejects unusable subscriptions and retired Google-hosted event topics before saving',async()=>{
  for(const subscription of [
    {name:'projects/example-project/subscriptions/wrong-subscription'},
    {topic:'_deleted-topic_'}, {detached:true}, {state:'RESOURCE_ERROR'}, {bigtableConfig:{}},
    {cloudStorageConfig:{}}, {bigqueryConfig:{}}, {pushConfig:{pushEndpoint:'https://example.org'}},
    {topic:'projects/sdm-prod/topics/enterprise-'+project.projectId}
  ]) {
    const f=fixture({subscription}), {key,address}=await f.start();
    const error=subscription.topic?.includes('sdm-prod') ? /retired/ : /active pull subscription/;
    await assert.rejects(f.flow.finish({returnUrl:address},key,'owner'),error);
    assert.deepEqual(f.saved,[]);
  }
  const f=fixture({subscription:{pushConfig:{},state:'ACTIVE'}}), {key,address}=await f.start();
  assert.deepEqual(await f.flow.finish({returnUrl:address},key,'owner'),{devices:1});
});
test('missing grants or no authorized devices never replace an existing configuration',async()=>{
  for(const failure of [{devices:[]},{credentials:{refresh_token:''}},{credentials:{access_token:null}}]){
    const f=fixture(failure), {key,address}=await f.start();
    await assert.rejects(f.flow.finish({returnUrl:address},key,'owner'),/offline access|no devices/);
    assert.deepEqual(f.saved,[]);
  }
});
test('a new attempt supersedes a declined request and an incomplete paste can be corrected',async()=>{
  const f=fixture(), old=await f.start();
  await assert.rejects(f.flow.finish({returnUrl:old.address.replace('code=synthetic-code','error=access_denied')},old.key,'owner'),/declined/);
  const {key,url}=await f.flow.start(project,'owner',old.key);
  await assert.rejects(f.flow.finish({returnUrl:old.address},old.key,'owner'),/expired/);
  const current='https://www.google.com/?state='+new URL(url).searchParams.get('state');
  await assert.rejects(f.flow.finish({returnUrl:current},key,'owner'),/missing/);
  assert.deepEqual(f.urls,[]);
  assert.deepEqual(await f.flow.finish({returnUrl:current+'&code=synthetic-code'},key,'owner'),{devices:1});
});

test('reconnecting reuses the saved project without returning its secret',async()=>{
  const f=fixture();
  await assert.rejects(f.flow.start({saved:true},'owner'),e=>e.status===400);
  f.configure(project);
  const {key,url}=await f.flow.start({saved:true,projectId:'ignored'},'owner');
  assert(!url.includes(project.clientSecret));assert(url.includes(project.projectId));
  const address='https://www.google.com/?code=synthetic-code&state='+new URL(url).searchParams.get('state');
  assert.deepEqual(await f.flow.finish({returnUrl:address},key,'owner'),{devices:1});
  assert.equal(f.saved[0][0].clientSecret,project.clientSecret);
});
