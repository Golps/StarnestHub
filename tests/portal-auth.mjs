import http from 'node:http';import https from 'node:https';import {spawn,execFileSync}from'node:child_process';import{readFile,writeFile,rm,mkdtemp}from'node:fs/promises';import assert from'node:assert/strict';import{join}from'node:path';import{tmpdir}from'node:os';import{once}from'node:events';import{createHash,randomBytes,X509Certificate}from'node:crypto';import{openBackup}from'../portal/backup.mjs';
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
 if(req.url==='/api/users')return reply([{id:1,username:'guest',name:'Guest',admin:false},{id:2,username:'owner',name:'Owner',admin:true}]);
 if(req.url==='/api/users/2'&&req.method==='PATCH'){assert.equal(b.admin,true);password=b.password;return reply({});}
 if(req.url==='/api/server/pairing')return pairingFixture ? reply(pairingFixture) : reply({},503);
 if(req.url==='/api/status/homebridge')return reply({status:'ok'});
 if(req.url==='/api/backup/download'){res.setHeader('Content-Type','application/octet-stream');return res.end('synthetic bridge archive');}
 if(photoFixture && req.url==='/api/config-editor/plugin/homebridge-google-nest-sdm')return reply([{refreshToken:'synthetic-refresh-token'}]);
 if(photoFixture && req.url==='/api/server/cached-accessories')return reply([{UUID:'synthetic-device-uuid',displayName:'Front entry',category:18,plugin:'homebridge-google-nest-sdm'}]);
 if(req.url.includes('/config-editor/plugin/'))return reply([]);
 if(req.url==='/api/server/cached-accessories')return reply([]);
 return reply({},404);
});await new Promise(r=>upstream.listen(8581,'127.0.0.1',r));
const ca=await readFile(dir+'/cert.pem');let child;
function request(path,method='GET',body,cookie,origin=true){return new Promise((resolve,reject)=>{const r=https.request({hostname:'localhost',port:9443,path:'/api/'+path,method,ca,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{}),...(origin?{Origin:'https://localhost:9443'}:{})}},res=>{let s='';res.on('data',c=>s+=c);res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(s),cookies:res.headers['set-cookie']||[]}));});r.on('error',reject);if(body!==undefined)r.write(JSON.stringify(body));r.end();});}
async function start(){child=spawn(process.execPath,['portal/server.mjs'],{env:{...process.env,PORT:'9443',STARNEST_TLS_KEY:dir+'/key.pem',STARNEST_TLS_CERT:dir+'/cert.pem',STARNEST_STATE_DIR:dir+'/state',STARNEST_PASSKEY_RPID:'localhost',STARNEST_BRIDGE_TOKEN_PATH:dir+'/bridge-token.json',STARNEST_HEALTH_PATH:dir+'/health.json',STARNEST_UPDATE_STATUS:dir+'/update.json'}});await new Promise((resolve,reject)=>{child.stdout.once('data',resolve);child.once('exit',()=>reject(Error('Portal exited before ready')));child.stderr.on('data',()=>{});});}
function download(path,body,cookie){return new Promise((resolve,reject)=>{const r=https.request({hostname:'localhost',port:9443,path,method:body?'POST':'GET',ca,headers:{...(body?{'Content-Type':'application/json',Origin:'https://localhost:9443'}:{}),...(cookie?{Cookie:cookie}:{})}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,type:res.headers['content-type'],name:res.headers['content-disposition'],data:Buffer.concat(chunks)}));});r.on('error',reject);r.end(body?JSON.stringify(body):undefined);});}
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
 assert.equal((await request('setup','POST',{username:'test',password:'short'})).status,400);names.push('Short password rejected');
 let r=await request('setup','POST',{username:'test',password:'x-synthetic',remember:false});assert.equal(r.status,200);assert.equal(password,'x-synthetic');assert(!r.cookies[0].includes('Max-Age'));let cookie=cookies(r);assert.equal((await request('status','GET',undefined,cookie)).data.bridge,'up');names.push('Setup accepted; ordinary login cookie is browser-session only');
 assert.equal((await request('settings','POST',{passwordRequired:false},cookie,false)).status,403);names.push('Cross-origin or missing-origin setting change blocked');
 r=await request('login','POST',{username:'test',password:'x-synthetic',remember:true});cookie=cookies(r);assert(r.cookies[0].includes('Max-Age=2592000'));await stop();await start();assert.equal((await request('status','GET',undefined,cookie)).status,200);names.push('Remembered login survives process restart');r=await request('login','POST',{username:'test',password:'x-synthetic',remember:true});cookie=cookies(r);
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
 assert.equal((await request('settings','POST',{passwordRequired:true})).status,423);r=await request('login','POST',{username:'test',password:'x-synthetic',remember:true});cookie=cookies(r);assert.equal((await request('settings','POST',{passwordRequired:true},cookie)).status,200);assert.equal((await request('status')).status,401);assert.equal((await request('status','GET',undefined,cookie)).status,200);names.push('Password protection blocks guests while an already verified owner stays signed in');
 r=await request('login','POST',{username:'test',password:'x-synthetic',remember:true});cookie=cookies(r);assert.equal(r.status,200);await request('logout','POST',{},cookie);assert.equal((await request('status','GET',undefined,cookie)).status,401);names.push('Sign out revokes remembered session');
 // The certificate has to be available before sign-in; everything else about the hub does not.
 const trust=await download('/starnest-local.crt');
 assert.equal(trust.status,200);assert.equal(trust.type,'application/x-x509-ca-cert');assert.deepEqual(trust.data,ca);
 assert.equal((await request('hub')).status,401);
 r=await request('login','POST',{username:'test',password:'x-synthetic',remember:true});cookie=cookies(r);
 const hub=(await request('hub','GET',undefined,cookie)).data;
 assert.equal(hub.version,JSON.parse(await readFile('portal/package.json')).version);
 assert.equal(hub.certificate.fingerprint,new X509Certificate(ca).fingerprint256);assert(hub.certificate.expires>Date.now());
 names.push('The hub certificate can be downloaded and checked before a phone trusts it');
 assert.equal((await request('update-progress')).data,null);
 const reportUpdate=value=>writeFile(dir+'/update.json',JSON.stringify({state:'working',message:'private /path',started:Date.now()/1000-90,time:Date.now()/1000,...value}));
 await reportUpdate({version:'99.0.0',step:'download'});
 let progress=(await request('update-progress')).data;
 assert.equal(progress.step,'download');assert.equal(progress.version,'99.0.0');assert(progress.elapsed>=90);assert.doesNotMatch(JSON.stringify(progress),/private/);
 assert.equal((await request('hub','GET',undefined,cookie)).data.update.message,'private /path');
 assert.equal((await request('updates','POST',{},cookie)).data.started,true);
 await reportUpdate({version:'99.0.0'});assert.equal((await request('update-progress')).data.step,'install');
 await reportUpdate({version:hub.version});assert.equal((await request('update-progress')).data.step,'restart');
 await rm(dir+'/update.json');
 names.push('Update progress is visible before sign-in without its message, and a running update is not started twice');
 const passphrase='synthetic passphrase';
 assert.equal((await download('/api/backup',{passphrase})).status,401);
 assert.equal((await download('/api/backup',{passphrase:'too short'},cookie)).status,400);
 const saved=await download('/api/backup',{passphrase},cookie);
 assert.equal(saved.status,200);assert.match(saved.name,/^attachment; filename="starnest-\d{4}-\d\d-\d\d\.backup"$/);
 assert(!saved.data.includes('synthetic bridge archive'));
 const opened=await openBackup(saved.data,passphrase);
 assert.equal(opened.archive.toString(),'synthetic bridge archive');assert.equal(Buffer.from(opened.tls.cert,'base64').toString(),ca.toString());
 names.push('Encrypted backups need the owner and a usable passphrase');
 const seconds=Date.now()/1000;
 assert.equal((await request('status','GET',undefined,cookie)).data.health,null);
 await writeFile(dir+'/health.json',JSON.stringify({condition:'google-signin-needed',checked:seconds,since:seconds-60}));
 let reported=(await request('status','GET',undefined,cookie)).data;
 assert.equal(reported.health.condition,'google-signin-needed');assert.equal(reported.certificateExpires,hub.certificate.expires);
 await writeFile(dir+'/health.json',JSON.stringify({condition:'<script>',checked:seconds}));
 assert.equal((await request('status','GET',undefined,cookie)).data.health,null);
 names.push('Status reports known connection problems only');
 await stop();
 for(const file of ['sessions.json','devices.json'])await writeFile(dir+'/state/'+file,'{"cut off');
 await start();assert.equal((await request('bootstrap')).status,200);assert.equal(await readFile(dir+'/state/sessions.json.unreadable','utf8'),'{"cut off');
 names.push('A half-written session or device file does not stop the portal');
 await stop();
 await writeFile(dir+'/state/video-security.json',JSON.stringify({version:1,passwordFallback:false,userId:'c3ludGhldGlj',providers:{icloud:true,google:false,'security-key':false},credentials:[{id:'synthetic',provider:'icloud'}]}));
 auth='none';await start();assert.equal((await request('bootstrap')).data.passwordRequired,true);assert.equal((await request('status')).status,401);assert.equal((await request('status','GET',undefined,cookie)).status,401);assert.equal((await request('login','POST',{username:'test',password:'x-synthetic'})).status,403);names.push('Passkey-only mode blocks anonymous and older administrator sessions');
 await stop();await writeFile(dir+'/state/video-security.json',JSON.stringify({version:1,passwordFallback:true,userId:'c3ludGhldGlj',providers:{icloud:true,google:false,'security-key':false},credentials:[{id:'synthetic',provider:'icloud'}]}));auth='none';await start();assert.equal((await request('bootstrap')).data.passwordRequired,true);assert.equal((await request('status')).status,401);assert.equal((await request('login','POST',{username:'test',password:'x-synthetic'})).status,200);names.push('An enrolled passkey closes the anonymous overview while allowing enabled password backup');
 await stop();await rm(dir+'/state',{recursive:true,force:true});setup=true;auth='form';await start();
 const owner={username:'owner',password:'synthetic-password'};
 assert.equal((await request('setup','POST',owner,undefined,false)).status,403);assert.equal(setup,true);
 r=await request('setup','POST',owner);assert.equal(r.status,200);const setupCookie=cookies(r);
 assert.equal((await request('video-security/register/options','POST',{provider:'icloud'},setupCookie)).status,200);assert.equal((await request('status')).status,401);assert.equal((await request('status','GET',undefined,setupCookie)).status,200);
 r=await request('setup','POST',{username:'stranger',password:'another-password'});assert.equal(r.status,403);assert.match(r.data.error,/already has an owner/);assert.equal(password,owner.password);names.push('The first visitor sets up the hub with a password; nobody can do it again');
 const issueCode=async()=>{const code=randomBytes(32).toString('base64url');await writeFile(dir+'/state/recovery-code.json',JSON.stringify({digest:createHash('sha256').update(code).digest('hex'),expires:Date.now()+60000}));return code;};
 let code=await issueCode();
 assert.equal((await request('video-security/recover','POST',{code,password:'short'})).status,400);
 assert.equal((await request('video-security/recover','POST',{code,password:'a-new-password'},undefined,false)).status,403);
 r=await request('video-security/recover','POST',{code,password:'a-new-password'});assert.equal(r.status,200);assert.equal(r.data.username,'owner');assert.equal((await request('status','GET',undefined,cookies(r))).status,200);
 r=await request('login','POST',owner);assert.equal(r.status,401);assert.match(r.data.error,/isn’t right/);assert.equal((await request('login','POST',{username:'owner',password:'a-new-password'})).status,200);assert.equal((await request('video-security/recover','POST',{code,password:'a-new-password'})).status,403);names.push('A one-use recovery code sets a new owner password');
 await stop();await writeFile(dir+'/state/video-security.json',JSON.stringify({version:1,passkeyFirst:true,passwordFallback:false,userId:'c3ludGhldGlj',providers:{icloud:false,google:false,'security-key':false},credentials:[]}));await start();
 assert.equal((await request('status','GET',undefined,setupCookie)).status,401);code=await issueCode();
 r=await request('video-security/recover','POST',{code});assert.equal(r.status,200);assert.equal((await request('status','GET',undefined,cookies(r))).status,200);assert.equal((await request('video-security/register/options','POST',{provider:'icloud'},cookies(r))).status,200);assert.equal((await request('video-security/recover','POST',{code})).status,403);names.push('Hubs set up without a password recover with a new passkey');
 console.log(JSON.stringify({passed:names},null,2));
}finally{if(child?.exitCode===null)await stop();await new Promise(r=>upstream.close(r));await rm(dir,{recursive:true,force:true});}
