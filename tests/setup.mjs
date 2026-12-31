import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createGoogleSetup, parseOAuthFile} from '../portal/public/setup.js';

const web = {
  client_id:'example.apps.googleusercontent.com',
  client_secret:'synthetic-secret',
  redirect_uris:['https://www.google.com']
};

test('OAuth import extracts only a matching Google web client and never echoes file contents', () => {
  assert.deepEqual(parseOAuthFile(JSON.stringify({web:{...web,project_id:'extra'}})),
    {clientId:web.client_id,clientSecret:web.client_secret});
  for (const value of ['synthetic-secret', JSON.stringify({installed:web}),
    JSON.stringify({web:{...web,redirect_uris:['https://example.com']}}),
    JSON.stringify({web:{...web,client_secret:''}})]) {
    assert.throws(() => parseOAuthFile(value), e => !e.message.includes('synthetic-secret'));
  }
});

// Exercise the actual module and its DOM contract with an isolated browser tab.
const html = readFileSync(new URL('../portal/public/index.html', import.meta.url),'utf8');
function fixture(request) {
  const nodes = new Map(), stored = new Map();
  const $ = id => nodes.get(id);
  for (const [,id] of html.matchAll(/\bid="([^"]+)"/g)) {
    nodes.set(id, {
      elements:{}, setAttribute(){}, hasAttribute(name){return !!this[name];},
      removeAttribute(name){delete this[name];}, focus(){}, querySelector(){return this;},
      reset(){for (const entry of Object.values(this.elements)) entry.value = '';},
      async submit(){return this.onsubmit({preventDefault(){}});}
    });
  }
  for (const k of ['clientId','clientSecret','projectId','subscriptionId'])
    $('googleform').elements[k]={value:''};
  $('sdmFinish').elements.returnUrl={value:''};
  for (const k of ['issueToken','cookie']) $('renewForm').elements[k]={value:''};
  for (const k of ['refreshToken','deviceId']) $('homeForm').elements[k]={value:''};
  globalThis.window = {addEventListener(){}};
  globalThis.document = {getElementById:$};
  globalThis.sessionStorage = {
    getItem:k=>stored.get(k), setItem:(k,v)=>stored.set(k,v), removeItem:k=>stored.delete(k)
  };
  globalThis.confirm = () => true;
  const calls=[];
  const setup = createGoogleSetup({request, close:()=>calls.push('close'), onRestart:()=>calls.push('restart')});
  return {$,stored,setup,calls};
}

test('guide resumes with step numbers only, clears secrets and retains restart on failure',async()=>{
  let restarting = false;
  const {$,stored,setup,calls}=fixture(async(path,method,body)=>{
    assert.equal(method,'POST');
    if(path==='device-access/start'){
      assert.equal(body.clientSecret,web.client_secret);
      return {url:'https://nestservices.google.com/partnerconnections/example/auth'};
    }
    if(path==='device-access/finish'){
      assert.equal(body.returnUrl,'synthetic-address');
      return {devices:2};
    }
    if(path==='restart'){
      if(!restarting){restarting=true;throw Error('Try again');}
      return {ok:true};
    }
    throw Error('Unexpected route');
  });
  setup.sync(null);
  setup.open();
  for (const panel of ['sdmRegistration','sdmCloud','sdmClient','sdmProject','sdmEvents']) {
    assert.equal($(panel).hidden,false);
    $('sdmNext').onclick();
  }
  assert.equal($('sdmDetails').hidden,false);
  const form=$('googleform');
  form.elements.clientSecret.value=web.client_secret;
  await form.submit();
  assert.equal(form.elements.clientSecret.value,'');
  assert.equal($('sdmConsent').hidden,false);
  assert.deepEqual([...stored.values()],['6']);
  setup.reset();
  setup.open();
  assert.equal($('sdmConsent').hidden,true);
  assert.equal($('sdmAuthorize').hidden,false);
  $('sdmFinish').elements.returnUrl.value='synthetic-address';
  await $('sdmFinish').submit();
  assert.equal($('sdmFinish').elements.returnUrl.value,'');
  assert.match($('sdmCount').textContent,/2 devices/);
  await $('sdmRestart').onclick();
  assert.equal($('sdmFeedback').textContent,'Try again');
  assert.deepEqual(calls,[]);
  await $('sdmRestart').onclick();
  assert.deepEqual(calls,['close','restart']);
  assert.equal(stored.size,0);
});

test('existing connections stay intact and a late response cannot restore cleared credentials',async()=>{
  let respond;
  const {$,setup}=fixture(()=>new Promise(resolve=>respond=resolve));
  setup.sync('existing');
  setup.open();
  assert.equal($('sdmSetup').hidden,true);
  assert.equal($('existingConnection').hidden,false);
  setup.sync('sdm');
  setup.open();
  assert.equal($('sdmManage').hidden,false);
  $('sdmChange').onclick();
  assert.equal($('sdmDetails').hidden,false);
  $('googleform').elements.clientSecret.value=web.client_secret;
  const pending=$('googleform').submit();
  setup.reset();
  respond({url:'https://nestservices.google.com/partnerconnections/example/auth'});
  await pending;
  assert.equal($('sdmConsent').href,undefined);
  assert.equal($('googleform').elements.clientSecret.value,'');
});

test('reconnecting uses the saved project, and asks for details only when that is not possible',async()=>{
  const url='https://nestservices.google.com/partnerconnections/example/auth';
  const sent=[];
  let saved=true;
  const {$,setup}=fixture(async(path,method,body)=>{
    sent.push(body);
    if(!saved)throw Error('Enter the OAuth client secret from Google Cloud.');
    return {url};
  });
  setup.sync('sdm');
  await setup.open(true);
  assert.deepEqual(sent,[{saved:true}]);
  assert.equal($('sdmAuthorize').hidden,false);
  assert.equal($('sdmConsent').href,url);
  saved=false;
  await $('sdmAgain').onclick();
  assert.equal($('sdmDetails').hidden,false);
  assert.match($('sdmFeedback').textContent,/client secret/);
});

test('an existing Google session is renewed on the hub and cleared from the page',async()=>{
  const sent=[];
  const {$,setup,calls}=fixture(async(path,method,body)=>{sent.push([path,body]);return {};});
  setup.sync('existing');
  setup.open(true);
  assert.equal($('renewGoogle').open,true);
  const fields=$('renewForm').elements;
  fields.issueToken.value=' https://accounts.google.com/o/oauth2/iframerpc ';
  fields.cookie.value='SIDCC=synthetic';
  await $('renewForm').submit();
  assert.deepEqual(sent,[['google',{issueToken:'https://accounts.google.com/o/oauth2/iframerpc',cookie:'SIDCC=synthetic'}],['restart',{}]]);
  assert.equal(fields.cookie.value,'');
  assert.deepEqual(calls,['close','restart']);
});

test('a Google Home sign-in is sent once, and a refused one stays on the page',async()=>{
  const sent=[];
  let refuse=true;
  const {$,setup,calls}=fixture(async(path,method,body)=>{
    sent.push([path,body]);
    if(refuse)throw Error('Google did not accept this sign-in.');
    return {};
  });
  setup.sync('existing');
  setup.open(true);
  const fields=$('homeForm').elements;
  fields.refreshToken.value=' synthetic-refresh ';
  fields.deviceId.value='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await $('homeForm').submit();
  assert.match($('renewState').textContent,/did not accept/);
  assert.equal($('homeSave').disabled,false);
  assert.deepEqual(calls,[]);
  refuse=false;
  await $('homeForm').submit();
  const session={refreshToken:'synthetic-refresh',deviceId:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'};
  assert.deepEqual(sent,[['google',session],['google',session],['restart',{}]]);
  assert.equal(fields.refreshToken.value,'');
  assert.deepEqual(calls,['close','restart']);
});
