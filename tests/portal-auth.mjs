import http from 'node:http';import https from 'node:https';import {spawn,execFileSync}from'node:child_process';import{readFile,writeFile,rm,mkdtemp}from'node:fs/promises';import assert from'node:assert/strict';import{join}from'node:path';import{tmpdir}from'node:os';import{once}from'node:events';import{createHash,randomBytes}from'node:crypto';
const dir=await mkdtemp(join(tmpdir(),'starnest-auth-'));
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-keyout',dir+'/key.pem','-out',dir+'/cert.pem'],{stdio:'ignore'});let auth='form',setup=true,password='';const token='header.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+2592000,admin:true,username:'test'})).toString('base64url')+'.signature';
const serviceToken=Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url')+'.'+Buffer.from(JSON.stringify({service:'starnest-local-portal',admin:true,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+240})).toString('base64url')+'.synthetic-signature';await writeFile(dir+'/bridge-token.json',JSON.stringify({token:serviceToken}),{mode:0o600});
const cookies=r=>r.cookies.map(c=>c.split(';')[0]).join('; ');
let photoFixture=false;
let pairingFixture=[{isPaired:false},{_main:true,isPaired:true,pincode:'123-45-678',setupCode:'X-HM://0023ISYWYTEST1'}];
const upstream=http.createServer(async(req,res)=>{let text='';for await(const c of req)text+=c;const b=text?JSON.parse(text):{};res.setHeader('Content-Type','application/json');const reply=(d,status=200)=>{res.writeHead(status);res.end(JSON.stringify(d));};
 if(req.url==='/api/setup-wizard/get-setup-wizard-token')return reply({},setup?200:403);
 if(req.url==='/api/setup-wizard/create-first-user'){setup=false;password=b.password;return reply({});}
 if(req.url==='/api/auth/login')return reply(b.password===password?{access_token:token}:{},b.password===password?200:401);
 if(req.url==='/api/auth/noauth')return reply(auth==='none'?{access_token:token}:{},auth==='none'?200:401);
 if(req.url==='/api/config-editor/ui'&&req.method==='PUT'){auth=b.value;return reply({});}
 if(!['Bearer '+token,'Bearer '+serviceToken].includes(req.headers.authorization))return reply({},401);
 if(req.url==='/api/server/pairing')return pairingFixture ? reply(pairingFixture) : reply({},503);
 if(req.url==='/api/status/homebridge')return reply({status:'ok'});
 if(photoFixture && req.url==='/api/config-editor/plugin/homebridge-google-nest-sdm')return reply([{refreshToken:'synthetic-refresh-token'}]);
 if(photoFixture && req.url==='/api/server/cached-accessories')return reply([{UUID:'synthetic-device-uuid',displayName:'Front entry',category:18,plugin:'homebridge-google-nest-sdm'}]);
 if(req.url.includes('/config-editor/plugin/'))return reply([]);
 if(req.url==='/api/server/cached-accessories')return reply([]);
 return reply({},404);
});await new Promise(r=>upstream.listen(8581,'127.0.0.1',r));
const ca=await readFile(dir+'/cert.pem');let child;
function request(path,method='GET',body,cookie,origin=true){return new Promise((resolve,reject)=>{const r=https.request({hostname:'localhost',port:9443,path:'/api/'+path,method,ca,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{}),...(origin?{Origin:'https://localhost:9443'}:{})}},res=>{let s='';res.on('data',c=>s+=c);res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(s),cookies:res.headers['set-cookie']||[]}));});r.on('error',reject);if(body!==undefined)r.write(JSON.stringify(body));r.end();});}
async function start(){child=spawn(process.execPath,['portal/server.mjs'],{env:{...process.env,PORT:'9443',STARNEST_TLS_KEY:dir+'/key.pem',STARNEST_TLS_CERT:dir+'/cert.pem',STARNEST_STATE_DIR:dir+'/state',STARNEST_SETUP_IP:'127.0.0.1',STARNEST_PASSKEY_RPID:'localhost',STARNEST_BRIDGE_TOKEN_PATH:dir+'/bridge-token.json'}});await new Promise((resolve,reject)=>{child.stdout.once('data',resolve);child.once('exit',()=>reject(Error('Portal exited before ready')));child.stderr.on('data',()=>{});});}
async function stop(){const p=once(child,'exit');child.kill();await p;}
const names=[];
try{
 await rm(dir+'/state',{recursive:true,force:true});await start();
 for(const path of ['/setup.js','/app.js','/photo-selection.js','/setup.css','/media.css','/owner.css','/photo-selection.css','/style.css','/device-controls.js','/recordings.js','/video-security.js','/picker.js','/symbols/account.svg','/symbols/home.svg']) {
  const file=await new Promise((resolve,reject)=>{https.get({hostname:'localhost',port:9443,path,ca},res=>{let size=0;res.on('data',chunk=>size+=chunk.length);res.on('end',()=>resolve({status:res.statusCode,type:res.headers['content-type'],size}));}).on('error',reject);});
  assert.equal(file.status,200);assert(file.size>100);assert(file.type.includes(path.endsWith('.js')?'javascript':path.endsWith('.css')?'text/css':'image/svg+xml'));
 }
 names.push('Dashboard scripts, styles and local brand images served with correct types');

 assert.equal((await request('status')).status,401);assert.equal((await request('media/status')).status,423);assert.equal((await request('media/clips/'+('a'.repeat(32))+'/video')).status,423);assert.equal((await request('media/clips/'+('a'.repeat(32))+'/preview')).status,423);assert.equal((await request('devices','POST',{selections:[]})).status,401);names.push('Password required by default, including device-option changes');
 assert.equal((await request('setup','POST',{username:'test',password:''})).status,400);names.push('Empty password rejected');
 let r=await request('setup','POST',{username:'test',password:'x',remember:false});assert.equal(r.status,200);assert.equal(password,'x');assert(!r.cookies[0].includes('Max-Age'));let cookie=cookies(r);assert.equal((await request('status','GET',undefined,cookie)).data.bridge,'up');names.push('One-character setup accepted; ordinary login cookie is browser-session only');
 assert.equal((await request('settings','POST',{passwordRequired:false},cookie,false)).status,403);names.push('Cross-origin or missing-origin setting change blocked');
 r=await request('login','POST',{username:'test',password:'x',remember:true});cookie=cookies(r);assert(r.cookies[0].includes('Max-Age=2592000'));await stop();await start();assert.equal((await request('status','GET',undefined,cookie)).status,200);names.push('Remembered login survives process restart');r=await request('login','POST',{username:'test',password:'x',remember:true});cookie=cookies(r);
 assert.equal((await request('settings','POST',{passwordRequired:false},cookie)).status,200);assert.equal((await request('status')).status,200);assert.equal((await request('bootstrap')).data.passwordRequired,false);names.push('Password-free mode opens without a browser session');
 photoFixture=true;
 const overview=async credentials=>{
  const response=await request('status','GET',undefined,credentials);
  assert.equal(response.status,200);
  assert.doesNotMatch(JSON.stringify(response.data),/pincode|qrDataUrl|setupCode|X-HM:|123-45-678|synthetic-/i);
  return response.data;
 };
 const ownerOverview=await overview(cookie);
 assert.equal(ownerOverview.isPaired,true);
 const {photoId,photoOptions}=ownerOverview.accessories[0];
 assert(photoOptions.some(p=>p.key==='doorbell-wired-2'));
 const choice={photoId,photoKey:'doorbell-wired-2'};
 assert.equal((await request('photo-selection','POST',choice)).status,423);
 assert.equal((await request('photo-selection','POST',choice,cookie,false)).status,403);
 assert.equal((await request('photo-selection','POST',choice,cookie)).status,200);
 const guestOverview=await overview();
 assert.equal(guestOverview.isPaired,null);
 assert.equal(guestOverview.accessories[0].image,'/devices/doorbell-wired-2.svg');
 assert.doesNotMatch(JSON.stringify(guestOverview),/photoId|photoOptions|photoKey/);
 pairingFixture={isPaired:false};
 assert.equal((await overview(cookie)).isPaired,false);
 pairingFixture=null;
 assert.equal((await overview(cookie)).isPaired,null);
 pairingFixture={isPaired:true,pincode:'123-45-678',setupCode:'X-HM://0023ISYWYTEST1'};
 photoFixture=false;
 names.push('Overview excludes pairing secrets, handles unavailable pairing and limits model selection to the owner');
 assert.equal((await request('pairing')).status,423);assert.equal((await request('pairing','GET',undefined,cookie)).status,200);names.push('HomeKit pairing details require owner sign-in even with a password-free overview');
 for(const path of ['device-access/start','device-access/finish']) assert.equal((await request(path,'POST',{})).status,423);
 for(const path of ['media/status','media/rtsp-credentials','media/rtsp-certificate','media/clips','media/clips/'+('a'.repeat(32))+'/thumbnail','media/clips/'+('a'.repeat(32))+'/preview','media/clips/'+('a'.repeat(32))+'/video'])assert.equal((await request(path)).status,423);assert.equal((await request('media/settings','POST',{})).status,423);assert.equal((await request('video-security/register/options','POST',{provider:'icloud'})).status,423);assert.deepEqual((await request('video-security/status')).data.providers,{icloud:false,google:false,'security-key':false});names.push('Password-free dashboard cannot read recordings, credentials, change recording settings or enroll passkeys');
 await stop();await start();assert.equal((await request('status')).status,200);names.push('Password-free mode is detected after portal restart');
 assert.equal((await request('settings','POST',{passwordRequired:true})).status,423);r=await request('login','POST',{username:'test',password:'x',remember:true});cookie=cookies(r);assert.equal((await request('settings','POST',{passwordRequired:true},cookie)).status,200);assert.equal((await request('status')).status,401);assert.equal((await request('status','GET',undefined,cookie)).status,200);names.push('Password protection blocks guests while an already verified owner stays signed in');
 r=await request('login','POST',{username:'test',password:'x',remember:true});cookie=cookies(r);assert.equal(r.status,200);await request('logout','POST',{},cookie);assert.equal((await request('status','GET',undefined,cookie)).status,401);names.push('Sign out revokes remembered session');
 await stop();
 await writeFile(dir+'/state/video-security.json',JSON.stringify({version:1,passwordFallback:false,userId:'c3ludGhldGlj',providers:{icloud:true,google:false,'security-key':false},credentials:[{id:'synthetic',provider:'icloud'}]}));
 auth='none';await start();assert.equal((await request('bootstrap')).data.passwordRequired,true);assert.equal((await request('status')).status,401);assert.equal((await request('status','GET',undefined,cookie)).status,401);assert.equal((await request('login','POST',{username:'test',password:'x'})).status,403);names.push('Passkey-only mode blocks anonymous and older administrator sessions');
 await stop();await writeFile(dir+'/state/video-security.json',JSON.stringify({version:1,passwordFallback:true,userId:'c3ludGhldGlj',providers:{icloud:true,google:false,'security-key':false},credentials:[{id:'synthetic',provider:'icloud'}]}));auth='none';await start();assert.equal((await request('bootstrap')).data.passwordRequired,true);assert.equal((await request('status')).status,401);assert.equal((await request('login','POST',{username:'test',password:'x'})).status,200);names.push('An enrolled passkey closes the anonymous overview while allowing enabled password backup');
 await stop();await rm(dir+'/state',{recursive:true,force:true});setup=true;auth='form';await start();
 r=await request('setup-passkey','POST',{},undefined,false);assert.equal(r.status,403);assert.equal(setup,true);
 r=await request('setup-passkey','POST',{});assert.equal(r.status,200);assert.equal(r.data.passwordFallback,false);const setupCookie=cookies(r);assert.equal((await request('video-security/register/options','POST',{provider:'icloud'},setupCookie)).status,200);assert.equal((await request('status')).status,401);assert.equal((await request('status','GET',undefined,setupCookie)).status,200);assert.equal((await request('setup-passkey','POST',{})).status,403);
 await stop();await start();assert.equal((await request('status','GET',undefined,setupCookie)).status,401);
 const recoveryCode=randomBytes(32).toString('base64url');await writeFile(dir+'/state/recovery-code.json',JSON.stringify({digest:createHash('sha256').update(recoveryCode).digest('hex'),expires:Date.now()+60000}));
 assert.equal((await request('video-security/recover','POST',{code:recoveryCode},undefined,false)).status,403);
 r=await request('video-security/recover','POST',{code:recoveryCode});assert.equal(r.status,200);assert.equal((await request('status','GET',undefined,cookies(r))).status,200);assert.equal((await request('video-security/register/options','POST',{provider:'icloud'},cookies(r))).status,200);assert.equal((await request('video-security/recover','POST',{code:recoveryCode})).status,403);names.push('Passkey-first setup and trusted one-use recovery survive interrupted setup');
 console.log(JSON.stringify({passed:names},null,2));
}finally{if(child?.exitCode===null)await stop();await new Promise(r=>upstream.close(r));await rm(dir,{recursive:true,force:true});}
