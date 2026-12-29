import assert from 'node:assert/strict';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync,randomBytes,createHash,sign} from 'node:crypto';
import {createVideoSecurity} from '../portal/video-security.mjs';
const root=await mkdtemp(join(tmpdir(),'starnest-video-lock-'));let clock=Date.now();
const token=claims=>'test.'+Buffer.from(JSON.stringify({exp:Math.floor(clock/1000)+3600,...claims})).toString('base64url')+'.signature';
const api=async(path,method,data)=>{assert.equal(path,'/auth/login');if(data.password!=='synthetic-owner-secret')throw Error('Denied');return {access_token:token({username:data.username,admin:data.username==='owner'})};};
const makeReq=(cookie='',host='starnest.local')=>({headers:{host,cookie},socket:{remoteAddress:'192.0.2.4'},method:'POST'});
const makeRes=()=>{const headers={};return {getHeader:k=>headers[k],setHeader:(k,v)=>headers[k]=v,headers};};
function encode(value){const head=(major,n)=>n<24?Buffer.from([major*32+n]):n<256?Buffer.from([major*32+24,n]):n<65536?Buffer.from([major*32+25,n>>8,n&255]):(()=>{throw Error('Oversized synthetic fixture');})();if(Buffer.isBuffer(value))return Buffer.concat([head(2,value.length),value]);if(typeof value==='string'){const b=Buffer.from(value);return Buffer.concat([head(3,b.length),b]);}if(Number.isInteger(value))return head(value>=0?0:1,value>=0?value:-1-value);if(value instanceof Map)return Buffer.concat([head(5,value.size),...[...value].flatMap(([k,v])=>[encode(k),encode(v)])]);throw Error('Unsupported fixture');}
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=publicKey.export({format:'jwk'}),credentialId=randomBytes(32),id=credentialId.toString('base64url');
const cose=encode(new Map([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x,'base64url')],[-3,Buffer.from(jwk.y,'base64url')]]));
const hash=value=>createHash('sha256').update(value).digest();
const counter=value=>{const b=Buffer.alloc(4);b.writeUInt32BE(value);return b;};
function registration(challenge,origin='https://starnest.local'){const client=Buffer.from(JSON.stringify({type:'webauthn.create',challenge,origin,crossOrigin:false}));const auth=Buffer.concat([hash('starnest.local'),Buffer.from([0x45]),counter(0),Buffer.alloc(16),Buffer.from([0,32]),credentialId,cose]);return {id,rawId:id,type:'public-key',clientExtensionResults:{},authenticatorAttachment:'platform',response:{clientDataJSON:client.toString('base64url'),attestationObject:encode(new Map([['fmt','none'],['attStmt',new Map()],['authData',auth]])).toString('base64url'),transports:['internal']}};}
function authentication(challenge,count,{origin='https://starnest.local',uv=true}={}){const client=Buffer.from(JSON.stringify({type:'webauthn.get',challenge,origin,crossOrigin:false}));const auth=Buffer.concat([hash('starnest.local'),Buffer.from([uv?5:1]),counter(count)]);return {id,rawId:id,type:'public-key',clientExtensionResults:{},response:{clientDataJSON:client.toString('base64url'),authenticatorData:auth.toString('base64url'),signature:sign('sha256',Buffer.concat([auth,hash(client)]),privateKey).toString('base64url'),userHandle:null}};}
const security=await createVideoSecurity({stateDir:root,api,now:()=>clock});
const route=(req,res,path,data)=>security.route(req,res,'/api/video-security/'+path,data);
try{
 const stranger=makeReq(),res=makeRes();assert.equal(security.status(stranger).locked,true);assert.deepEqual(security.status(stranger).providers,{icloud:false,google:false,'security-key':false});assert.throws(()=>security.requireOwner(stranger),e=>e.status===423);
 await assert.rejects(route(stranger,res,'register/options',{provider:'icloud'}),e=>e.status===423);await assert.rejects(route(stranger,res,'unlock',{username:'owner',password:'wrong'}),e=>e.status===403);await assert.rejects(route(stranger,res,'unlock',{username:'viewer',password:'synthetic-owner-secret'}),e=>e.status===403);
 const owner=makeReq(),ownerRes=makeRes();let result=await route(owner,ownerRes,'unlock',{username:'owner',password:'synthetic-owner-secret'});assert.equal(result.locked,false);assert.ok(ownerRes.headers['Set-Cookie'][0].includes('HttpOnly; Secure; SameSite=Strict'));security.requireOwner(owner);
 const ip=makeReq(owner.headers.cookie,'192.0.2.1');await assert.rejects(route(ip,makeRes(),'register/options',{provider:'icloud'}),e=>e.status===400);
 let pending=await route(owner,ownerRes,'register/options',{provider:'icloud'});assert.equal(pending.options.authenticatorSelection.userVerification,'required');result=await route(owner,ownerRes,'register/verify',{challengeId:pending.challengeId,response:registration(pending.options.challenge)});assert.equal(result.providers.icloud,true);assert.equal(result.credentials.length,1);await assert.rejects(route(owner,ownerRes,'register/verify',{challengeId:pending.challengeId,response:registration(pending.options.challenge)}),e=>e.status===403);
 assert.equal((await stat(join(root,'video-security.json'))).mode&0o777,0o600);
 pending=await route(stranger,res,'authenticate/options',{provider:'icloud'});await assert.rejects(route(stranger,res,'authenticate/verify',{challengeId:pending.challengeId,response:authentication(pending.options.challenge,1,{origin:'https://attacker.invalid'})}),e=>e.status===403);assert.equal(security.status(stranger).locked,true);
 pending=await route(stranger,res,'authenticate/options',{provider:'icloud'});await assert.rejects(route(stranger,res,'authenticate/verify',{challengeId:pending.challengeId,response:authentication(pending.options.challenge,1,{uv:false})}),e=>e.status===403);
 pending=await route(stranger,res,'authenticate/options',{provider:'icloud'});result=await route(stranger,res,'authenticate/verify',{challengeId:pending.challengeId,response:authentication(pending.options.challenge,1)});assert.equal(result.locked,false);await assert.rejects(route(stranger,res,'authenticate/verify',{challengeId:pending.challengeId,response:authentication(pending.options.challenge,1)}),e=>e.status===403);
 const regression=makeReq();pending=await route(regression,makeRes(),'authenticate/options',{provider:'icloud'});await assert.rejects(route(regression,makeRes(),'authenticate/verify',{challengeId:pending.challengeId,response:authentication(pending.options.challenge,1)}),e=>e.status===403);
 await route(stranger,res,'password-fallback',{enabled:false});assert.equal(security.status(stranger).passwordFallback,false);assert.throws(()=>security.requireOwner(owner),e=>e.status===423);const legacy=makeReq();await security.grantLogin(legacy,makeRes(),token({admin:true,username:'owner'}));assert.equal(security.status(legacy).locked,true);await assert.rejects(route(makeReq(),makeRes(),'unlock',{username:'owner',password:'synthetic-owner-secret'}),e=>e.status===403);await assert.rejects(route(stranger,res,'provider',{provider:'icloud',enabled:false}),e=>e.status===400);await assert.rejects(route(stranger,res,'password-fallback',{enabled:true}),e=>e.status===400);
 await assert.rejects(route(stranger,res,'password-fallback',{enabled:true,username:'owner',password:'wrong'}),e=>e.status===403);
 assert.equal(security.status(stranger).passwordFallback,false);
 await route(stranger,res,'password-fallback',{enabled:true,username:'owner',password:'synthetic-owner-secret'});await route(owner,ownerRes,'unlock',{username:'owner',password:'synthetic-owner-secret'});
 await route(owner,ownerRes,'provider',{provider:'icloud',enabled:false});assert.equal(security.status(stranger).locked,true);await assert.rejects(route(makeReq(),makeRes(),'authenticate/options',{provider:'icloud'}),e=>e.status===403);
 // One request offers every enabled passkey, and the session belongs to the method that was used.
 const both=join(root,'both'),publicCredential=(id,provider,key)=>({key,provider,label:'Synthetic',id,publicKey:cose.toString('base64url'),counter:0,created:1});
 await import('node:fs/promises').then(async fs=>{await fs.mkdir(both);await fs.writeFile(join(both,'video-security.json'),JSON.stringify({version:1,passwordFallback:true,passwordVerified:true,userId:'c3ludGhldGlj',providers:{icloud:true,google:true,'security-key':false},credentials:[publicCredential('b3RoZXI','icloud','1'.repeat(32)),publicCredential(id,'google','2'.repeat(32)),publicCredential('b2Zm','security-key','3'.repeat(32))]}));});
 const mixed=await createVideoSecurity({stateDir:both,api,now:()=>clock}),mixedReq=makeReq(),mixedRes=makeRes();
 pending=await mixed.route(mixedReq,mixedRes,'/api/video-security/authenticate/options',{});assert.deepEqual(pending.options.allowCredentials.map(c=>c.id),['b3RoZXI',id]);
 result=await mixed.route(mixedReq,mixedRes,'/api/video-security/authenticate/verify',{challengeId:pending.challengeId,response:authentication(pending.options.challenge,1)});assert.equal(result.unlockMethod,'google');
 await mixed.route(mixedReq,mixedRes,'/api/video-security/provider',{provider:'google',enabled:false});assert.equal(mixed.status(mixedReq).locked,true);
 pending=await mixed.route(makeReq(),makeRes(),'/api/video-security/authenticate/options',{});assert.deepEqual(pending.options.allowCredentials.map(c=>c.id),['b3RoZXI']);
 clock+=5*60*1000+1;await assert.rejects(route(owner,ownerRes,'provider',{provider:'icloud',enabled:true}),e=>e.status===423);clock+=10*60*1000;assert.throws(()=>security.requireOwner(owner),e=>e.status===423);
 const restarted=await createVideoSecurity({stateDir:root,api,now:()=>clock});assert.equal(restarted.status(owner).locked,true);assert.equal(restarted.status(owner).providers.icloud,false);
 const firstRoot=join(root,'new-install');await import('node:fs/promises').then(fs=>fs.mkdir(firstRoot));
 // Hubs set up by 1.1.0 or earlier can have an owner without any password.
 const withoutPassword=root=>import('node:fs/promises').then(fs=>fs.writeFile(join(root,'video-security.json'),JSON.stringify({version:1,passkeyFirst:true,passwordFallback:false,userId:'c3ludGhldGlj',providers:{icloud:false,google:false,'security-key':false},credentials:[]})));
 await withoutPassword(firstRoot);
 const first=await createVideoSecurity({stateDir:firstRoot,api,now:()=>clock});const firstReq=makeReq(),firstRes=makeRes();
 first.grant(firstReq,firstRes);assert.equal(first.status(firstReq).passwordFallback,false);
 let firstPending=await first.route(firstReq,firstRes,'/api/video-security/register/options',{provider:'icloud'});
 await first.route(firstReq,firstRes,'/api/video-security/register/verify',{challengeId:firstPending.challengeId,response:registration(firstPending.options.challenge)});
 const freshReq=makeReq(),freshRes=makeRes();firstPending=await first.route(freshReq,freshRes,'/api/video-security/authenticate/options',{provider:'icloud'});
 await first.route(freshReq,freshRes,'/api/video-security/authenticate/verify',{challengeId:firstPending.challengeId,response:authentication(firstPending.options.challenge,1)});assert.equal(first.status(freshReq).locked,false);
 assert.equal(first.status(freshReq).passkeyFirst,true);
 await assert.rejects(first.route(freshReq,freshRes,'/api/video-security/password-fallback',{enabled:true}),e=>e.status===400);
 await assert.rejects(first.route(freshReq,freshRes,'/api/video-security/remove',{id:first.status(freshReq).credentials[0].id}),e=>e.status===400);
 assert.equal(first.status(freshReq).providers.icloud,true);
 // Activity keeps an owner signed in, but never past eight hours and never for security changes.
 const active=makeReq(),activeRes=makeRes();pending=await first.route(active,activeRes,'/api/video-security/authenticate/options',{provider:'icloud'});
 await first.route(active,activeRes,'/api/video-security/authenticate/verify',{challengeId:pending.challengeId,response:authentication(pending.options.challenge,2)});
 const signedIn=clock;let extended;
 await assert.rejects(first.route(makeReq(),makeRes(),'/api/video-security/extend',{}),e=>e.status===423);
 for(let n=0;n<47;n++){clock+=10*60*1000;extended=await first.route(active,activeRes,'/api/video-security/extend',{});assert.equal(extended.locked,false);}
 assert.equal(extended.expiresAt,signedIn+8*60*60*1000);
 await assert.rejects(first.route(active,activeRes,'/api/video-security/register/options',{provider:'icloud'}),e=>e.status===423);
 clock=signedIn+8*60*60*1000;await assert.rejects(first.route(active,activeRes,'/api/video-security/extend',{}),e=>e.status===423);
 const unfinishedRoot=join(root,'unfinished');await import('node:fs/promises').then(fs=>fs.mkdir(unfinishedRoot));
 await withoutPassword(unfinishedRoot);
 const unfinished=await createVideoSecurity({stateDir:unfinishedRoot,api,now:()=>clock}),setupReq=makeReq();unfinished.grant(setupReq,makeRes());
 const until=unfinished.status(setupReq).expiresAt;clock+=60000;assert.equal((await unfinished.route(setupReq,makeRes(),'/api/video-security/extend',{})).expiresAt,until);
 console.log('Recording lock: defaults, administrator verification, required user verification, valid passkeys, origin checks, replay/counter rejection, revocation, freshness, expiry and restart locking passed.');
}finally{await rm(root,{recursive:true,force:true});}
