import assert from 'node:assert/strict';
import test from 'node:test';
import {deviceAccessSetup, sdmPlugin} from '../portal/device-access.mjs';

const project = {
  clientId:'example.apps.googleusercontent.com', clientSecret:'synthetic-client-secret',
  projectId:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  subscriptionId:'projects/example-project/subscriptions/example-events',
};
function fixture() {
  const saved = [], urls = [];
  let legacy = [], clock = 0, errorHost;
  async function api(path, method, body) {
    if (path.endsWith('homebridge-nest-accfactory')) return legacy;
    assert.equal(path, '/config-editor/plugin/'+sdmPlugin);
    if (method==='POST') saved.push(body);
    return [{platform:sdmPlugin, customField:true}];
  }
  async function fetchGoogle(url, options) {
    const host=new URL(url).hostname;
    urls.push(host);
    assert.equal(options.redirect,'error');
    if(host===errorHost)return new Response('synthetic private detail',{status:403});
    if(host==='oauth2.googleapis.com'){
      assert.equal(options.body.get('code'),'synthetic-code');
      assert.equal(options.body.get('redirect_uri'),'https://www.google.com');
      return Response.json({refresh_token:'synthetic-refresh',access_token:'synthetic-access'});
    }
    assert.equal(options.headers.Authorization,'Bearer synthetic-access');
    if(host==='smartdevicemanagement.googleapis.com')return Response.json({devices:[{}]});
    assert.equal(host,'pubsub.googleapis.com');
    return Response.json({name:project.subscriptionId,topic:'projects/example-project/topics/example-events'});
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
  return {flow,start,saved,urls,expire(){clock+=16*60000;},legacy(){legacy=[{accounts:[{type:'google'}]}];},deny(host){errorHost=host;}};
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
