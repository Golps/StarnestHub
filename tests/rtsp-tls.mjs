// Opt-in integration test using only generated video and disposable identities.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir,networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import tls from 'node:tls';
import net from 'node:net';
import {mtxConfig} from '../runtime/media-engine.mjs';
if(!process.env.STARNEST_TLS_INTEGRATION){console.log('RTSPS integration requires the opt-in appliance test environment.');}else{
 const dir=await mkdtemp(join(tmpdir(),'starnest-rtsps-'));let server,publisher;
 const delay=ms=>new Promise(r=>setTimeout(r,ms));
 const stop=async child=>{if(!child||child.exitCode!==null)return;child.kill('SIGTERM');await Promise.race([once(child,'exit'),delay(3000).then(()=>{if(child.exitCode===null)child.kill('SIGKILL');})]);};
 try{
  execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-keyout',dir+'/key.pem','-out',dir+'/cert.pem'],{stdio:'ignore'});
  const id='a'.repeat(64),password='synthetic-test-only-password',ca=await readFile(dir+'/cert.pem');
  const config=mtxConfig({settings:{rtspEnabled:true,recordingEnabled:false,cameras:[{id,rtsp:true,record:false}]},cameras:[{id}],credentials:{username:'synthetic',password},bufferRoot:dir,port:18554,tlsPort:18322,tlsKey:dir+'/key.pem',tlsCert:dir+'/cert.pem',nodeBinary:process.execPath,demandScript:'/unused'});config.paths[id].runOnDemand='';
  await writeFile(dir+'/config.json',JSON.stringify(config),{mode:0o600});
  server=spawn('/opt/starnest/vendor/bin/mediamtx',[dir+'/config.json'],{stdio:'ignore'});await delay(1000);assert.equal(server.exitCode,null,'Streaming server must accept TLS configuration');
  async function describe(auth,hostname='localhost',trust=ca){return new Promise((resolve,reject)=>{const socket=tls.connect({host:'127.0.0.1',port:18322,servername:hostname,ca:trust,rejectUnauthorized:true},()=>socket.write('DESCRIBE rtsps://localhost:18322/'+id+' RTSP/1.0\r\nCSeq: 1\r\nAccept: application/sdp\r\n'+(auth?'Authorization: Basic '+Buffer.from('synthetic:'+password).toString('base64')+'\r\n':'')+'\r\n'));let data='';socket.setTimeout(5000,()=>socket.destroy(Error('Timed out')));socket.on('error',reject);socket.on('data',chunk=>{data+=chunk;if(data.includes('\r\n\r\n')){socket.destroy();resolve(data.split('\r\n')[0]);}});});}
  let ready;for(let attempt=0;attempt<30;attempt++){try{ready=await describe(false);break;}catch(error){if(error.code!=='ECONNREFUSED')throw error;await delay(500);}}assert.match(ready||'',/401/);await assert.rejects(describe(false,'wrong-host.invalid'));await assert.rejects(describe(false,'localhost',[]));
  publisher=spawn('/usr/local/bin/ffmpeg',['-hide_banner','-loglevel','error','-re','-f','lavfi','-i','color=c=green:s=128x96:r=5','-an','-c:v','libx264','-preset','ultrafast','-tune','zerolatency','-g','5','-f','rtsp','-rtsp_transport','tcp','rtsp://127.0.0.1:18554/'+id],{stdio:'ignore'});let published;for(let attempt=0;attempt<30;attempt++){await delay(500);assert.equal(publisher.exitCode,null);published=await describe(true);if(published.includes('200'))break;}assert.match(published,/200/);
  execFileSync('/usr/local/bin/ffmpeg',['-hide_banner','-loglevel','error','-rtsp_transport','tcp','-tls_verify','1','-ca_file',dir+'/cert.pem','-i','rtsps://synthetic:'+password+'@localhost:18322/'+id,'-frames:v','3','-f','null','-'],{stdio:'ignore',timeout:20000});
  const lan=Object.values(networkInterfaces()).flat().find(i=>i.family==='IPv4'&&!i.internal)?.address;if(lan)await assert.rejects(new Promise((resolve,reject)=>{const s=net.connect({host:lan,port:18554},()=>{s.destroy();resolve();});s.setTimeout(1000,()=>s.destroy(Error('Timed out')));s.on('error',reject);}));
  console.log('RTSPS: synthetic H.264 decode passed with certificate verification; anonymous reads, wrong host, untrusted certificate and LAN plaintext rejected.');
 }finally{await stop(publisher);await stop(server);await rm(dir,{recursive:true,force:true});}
}
