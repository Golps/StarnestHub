// Synthetic owner flows. No real credentials, devices, upstream or network.
import assert from 'node:assert/strict';
import {createVideoSecurity} from '../portal/public/video-security.js';

class Field {
  constructor(){
    this.children=[]; this.events={}; this.dataset={};
    this.classList={toggle(){},add(){},remove(){}};
  }
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  addEventListener(name,fn){this.events[name]=fn;}
  setAttribute(){} focus(){} reset(){}
  showModal(){this.open=true;}
  close(){this.open=false;this.events.close?.();}
  querySelector(){return this.input??=new Field();}
  querySelectorAll(){return [];}
}
const elements=new Map();
const get=name=>{
  if(!elements.has(name))elements.set(name,new Field());
  return elements.get(name);
};
globalThis.document={body:new Field(),getElementById:get,createElement:()=>new Field(),createTextNode:v=>v};
globalThis.window={isSecureContext:true};
globalThis.location={hostname:'starnest.local'};
const calls=[];
const status={rpID:'starnest.local',passkeyAddress:'https://starnest.local',locked:false,
  expiresAt:Date.now()+900000,passkeyFirst:true,passwordFallback:false,providers:{icloud:false,google:false,'security-key':false},credentials:[]};
const registered={...status,providers:{...status.providers,icloud:true},credentials:[{id:'sample',label:'Synthetic',provider:'icloud'}]};
let continued=0,unlocked=0,approve=false,present=true,touched;
const ui=createVideoSecurity({onContinue(){continued++;},onUnlock(){unlocked++;},request:async(path,method,body)=>{
  calls.push(path);
  if(path==='video-security/register/options'){
    assert.equal(body.provider,'icloud');
    return {challengeId:'fixture',options:{challenge:'SmVk',user:{id:'SmVk'}}};
  }
  if(path==='video-security/register/verify'){
    assert.equal(body.challengeId,'fixture');
    return registered;
  }
  if(path==='video-security/status')return {...registered,locked:true,expiresAt:0};
  if(path==='video-security/authenticate/options'){
    return {challengeId:'auth',options:{challenge:'SmVk',allowCredentials:[{id:'SmVk'}]}};
  }
  if(path==='video-security/authenticate/verify'){
    assert.equal(body.challengeId,'auth');
    assert.equal(body.response.response.signature,'AQ');
    return registered;
  }
  throw Error('Unexpected request '+path);
}});
const clickProvider=()=>get('videoSecurityProviders').children[0].children[0].onclick();
try{
  const fields=get('loginform').elements={username:{value:''},password:{}};
  ui.configureLogin({...status,passkeyFirst:false,passwordFallback:true},true);
  assert.equal(get('localLoginFields').disabled,false);
  assert.equal(fields.username.value,'owner');
  assert.equal(fields.password.minLength,8);
  assert.equal(get('repeatPassword').hidden,false);
  assert.equal(get('loginPasskey').hidden,true);
  assert.equal(get('loginAddress').hidden,true);
  window.PublicKeyCredential=class{};
  Object.defineProperty(navigator,'credentials',{value:{async get({publicKey}){
    await touched;
    if(!present)throw new DOMException('Synthetic cancellation','NotAllowedError');
    assert.ok(publicKey.allowCredentials[0].id instanceof Uint8Array);
    return {type:'public-key',id:'sample',rawId:new Uint8Array([1]),getClientExtensionResults:()=>({}),
      response:{clientDataJSON:new Uint8Array([1]),authenticatorData:new Uint8Array([2]),signature:new Uint8Array([1])}};
  },async create({publicKey}){
    assert.ok(publicKey.challenge instanceof Uint8Array);
    if(!approve)throw new DOMException('Synthetic cancellation','NotAllowedError');
    return {type:'public-key',id:'sample',rawId:new Uint8Array([1]),getClientExtensionResults:()=>({}),
      response:{clientDataJSON:new Uint8Array([1]),attestationObject:new Uint8Array([2])}};
  }}});
  location.hostname='192.0.2.1';
  ui.configureLogin(registered,false);
  assert.equal(get('loginPasskey').disabled,true);
  assert.equal(get('loginAddress').children[1].href,status.passkeyAddress);
  location.hostname=status.rpID;
  ui.configureLogin(registered,false);
  assert.equal(get('loginPasskey').disabled,false);
  assert.equal(get('localLoginFields').disabled,true);
  assert.equal(get('repeatPassword').hidden,true);
  assert.equal(get('recoveryPassword').hidden,true);
  ui.acceptRecovery(status);
  await ui.resumeSetup(status);
  assert.equal(get('ownerTitle').textContent,'Create your passkey');
  assert.equal(get('closeVideoSecurity').hidden,true);
  get('videoSecurityPanel').close();
  assert.equal(get('videoSecurityPanel').open,true);
  await clickProvider();
  assert.equal(get('ownerApproval').hidden,false);
  assert.equal(get('createPasskey').disabled,false);
  await get('createPasskey').onclick();
  assert.match(get('videoSecurityState').textContent,/cancelled/);
  assert.equal(get('videoSecurityProviders').hidden,false);
  assert.deepEqual(calls,['video-security/register/options']);
  await clickProvider();
  approve=true;
  await get('createPasskey').onclick();
  assert.equal(get('ownerContinue').hidden,false);
  assert.equal(get('ownerTitle').textContent,'Passkey saved');
  get('ownerContinue').onclick();
  assert.equal(continued,1);
  assert.equal(get('videoSecurityPanel').open,false);
  ui.configureLogin(registered,false);
  assert.equal(get('loginPasskey').hidden,false);
  // The sign-in page asks for the passkey directly, without a second dialog.
  ui.markLocked();
  calls.length=unlocked=0;
  present=false;
  assert.equal(await ui.signInWithPasskey(),false);
  assert.match(get('loginState').textContent,/cancelled/);
  assert.equal(unlocked,0);
  present=true;
  assert.equal(await ui.signInWithPasskey(),true);
  assert.equal(get('loginState').textContent,'');
  assert.equal(unlocked,1);
  assert.ok(!get('videoUnlock').open);
  assert.deepEqual(calls,['options','options','verify'].map(name=>'video-security/authenticate/'+name));
  // Signing in with the password drops a passkey prompt that is still open.
  let touch;
  touched=new Promise(resolve=>{touch=resolve;});
  const waiting=ui.signInWithPasskey();
  await new Promise(resolve=>setImmediate(resolve));
  ui.syncSession(registered);
  touch();
  assert.equal(await waiting,false);
  assert.equal(unlocked,1);
  touched=undefined;
  ui.markLocked();
  const cancelled=ui.ensureUnlocked();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(get('videoUnlock').open);
  get('closeVideoUnlock').onclick();
  await assert.rejects(cancelled,/cancelled/);
  const unlock=ui.ensureUnlocked();
  assert.equal(unlock,ui.ensureUnlocked());
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('unlockPasskey').hidden,false);
  assert.equal(get('passwordSignIn').hidden,true);
  await get('unlockPasskey').onclick();
  await unlock;
  assert.equal(get('videoUnlock').open,false);
  ui.configureLogin({...registered,passwordFallback:true},false);
  assert.equal(get('localLoginFields').disabled,false);
  ui.configureLogin({...status,locked:true},false);
  assert.equal(get('recoverAccess').open,true);
  const expired={...status,expiresAt:Date.now()+500000};
  ui.acceptRecovery(expired);
  await ui.resumeSetup(expired);
  assert.equal(get('videoSecurityProviders').hidden,true);
  assert.equal(get('lockVideosNow').hidden,false);
  console.log('Owner preflight, setup resumption, cancellation, credential verification and recovery passed.');
}finally{ui.reset();}
