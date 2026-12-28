import http from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const dir=await mkdtemp(join(tmpdir(),'starnest-media-http-'));const socket=join(dir,'control.sock'),id='d'.repeat(32),camera='e'.repeat(64);let child;
const request=(path,method='GET',data,headers={})=>new Promise((resolve,reject)=>{const req=http.request({socketPath:socket,path,method,headers:data===undefined?headers:{...headers,'Content-Type':'application/json'}},res=>{const chunks=[];res.on('data',d=>chunks.push(d));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));});req.on('error',reject);if(data!==undefined)req.write(JSON.stringify(data));req.end();});
async function start(){
 child=spawn(process.execPath,['runtime/media-server.mjs'],{env:{...process.env,STARNEST_MEDIA_SOCKET:socket,STARNEST_MEDIA_STATE:join(dir,'state'),STARNEST_RECORDINGS_DIR:join(dir,'clips'),STARNEST_MEDIA_RUN:join(dir,'run'),STARNEST_MEDIA_TEST:'1'}});
 await new Promise((resolve,reject)=>{child.stdout.once('data',resolve);child.once('exit',()=>reject(Error('Recording service failed to start')));});
 const result=await request('/status');
 assert.equal(result.status,200);
 const state=JSON.parse(result.body);
 assert.equal(state.settings.recordingEnabled,false);
 assert.equal(state.settings.rtspEnabled,false);
 return state;
}
async function stop(){
 if(child?.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
}
try {
 // An empty installation and a recovered library have different deletion permissions.
 const fresh=await start();
 assert.equal(fresh.settings.autoOverwrite,true);
 assert.equal(fresh.storage.clips,0);
 await stop();
 await writeFile(join(dir,'clips',id+'.mp4'),'0123456789abcdef');await writeFile(join(dir,'clips',id+'.json'),JSON.stringify({id,cameraId:camera,name:'Synthetic camera',startedAt:Date.now(),endedAt:Date.now()+1000,categories:['person'],mode:'events',bytes:16}));
await writeFile(join(dir,'clips',id+'.preview.mp4'),'preview-only');
 const state=await start();
 assert.equal(state.settings.autoOverwrite,false);
 assert.equal(state.storage.clips,1);
 let result;
 assert.equal(JSON.parse((await request('/clips?category=person')).body).clips.length,1);assert.equal(JSON.parse((await request('/clips?category=vehicle')).body).clips.length,0);assert.equal(JSON.parse((await request('/clips?category=vehicle&category=person')).body).clips.length,1);assert.equal(JSON.parse((await request('/clips?category=vehicle&category=animal')).body).clips.length,0);
 result=await request('/clips/'+id+'/video','GET',undefined,{Range:'bytes=2-5'});assert.equal(result.status,206);assert.equal(result.body.toString(),'2345');assert.equal(result.headers['content-range'],'bytes 2-5/16');
 result=await request('/clips/'+id+'/video','HEAD',undefined,{Range:'bytes=-2'});assert.equal(result.status,206);assert.equal(result.body.length,0);assert.equal(result.headers['content-length'],'2');
 assert.equal((await request('/clips/'+id+'/video','GET',undefined,{Range:'bytes=100-'})).status,416);
 result=await request('/clips/'+id+'/preview','GET',undefined,{Range:'bytes=0-6'});assert.equal(result.status,206);assert.equal(result.body.toString(),'preview');
 assert.equal((await request('/clips/../../state/rtsp-auth.json')).status,404);
 assert.equal((await request('/settings','POST',{...state.settings,autoOverwrite:'no'})).status,400);
 assert.equal((await stat(socket)).mode&0o777,0o660);
 assert.equal((await request('/clips/'+id,'DELETE')).status,200);assert.equal((await request('/clips/'+id+'/video')).status,404);
 console.log('Private recording IPC, defaults, category queries, seek/download ranges, invalid ranges, traversal rejection and deletion passed.');
}finally{await stop();await rm(dir,{recursive:true,force:true});}
