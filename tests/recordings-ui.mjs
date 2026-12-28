import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createRecordings} from '../portal/public/recordings.js';
import {readJson,validateSettings} from '../runtime/media-common.mjs';

import {MediaEngine} from '../runtime/media-engine.mjs';
import {mkdtemp, mkdir, rm, writeFile, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {tmpdir} from 'node:os';

const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
async function connect(engine){
  const source=(await readFile(new URL('../runtime/media-server.mjs',import.meta.url),'utf8'))
    .replace(/^import [^;]+;\s*$/gm,'').replaceAll('import.meta.url',JSON.stringify(import.meta.url));
  let handle;
  const proc=new EventEmitter();
  proc.env={};
  proc.execPath='/synthetic/node';
  await new AsyncFunction('http','MediaEngine','process','unlink','socketPath','readJson','randomUUID',source)(
    {createServer(fn){handle=fn;return {listen(){}};}},
    class{init(){return engine;}},
    proc,async()=>{},'/synthetic/socket',readJson,randomUUID);
  return async(method,path,data)=>{
    let status,body;
    const req=Readable.from(data===undefined?[]:[JSON.stringify(data)]);
    req.headers={'content-type':'application/json'};
    req.url='/'+path.replace('media/','');
    req.method=method;
    await handle(req,{writeHead(x){status=x;},end(x){body=JSON.parse(x);}});
    if(status>=400)throw Object.assign(Error(body.error),{status});
    assert.equal(status,200,JSON.stringify(body));
    return body;
  };
}

// Exercise the actual media controller with synthetic status responses.
class Element {
  constructor(tag='div') {
    this.tag=tag;
    this.children=[];
    this.listeners={};
    this.dataset={};
    this.classList={toggle(){},add(){}};
    this.hidden=false;
    this.value='';
  }
  get options(){return this.children;}
  get selectedOptions(){return this.children.filter(o=>o.selected);}
  setAttribute(key,value){this[key]=value;}
  removeAttribute(key){delete this[key];}
  replaceChildren(...nodes){this.children=nodes;}
  append(...nodes){this.children.push(...nodes);}
  prepend(...nodes){this.children.unshift(...nodes);}
  after(node){this.next=node;}
  addEventListener(type,cb){this.listeners[type]=cb;}
  querySelectorAll(target){
    const all=this.children.flatMap(el=>el instanceof Element?[el,...el.querySelectorAll(target)]:[]);
    return all.filter(el=>el.tag===target||el.className===target.slice(1));
  }
  querySelector(target){return this.querySelectorAll(target)[0];}
  checkValidity(){return !this.invalid;}
  reportValidity(){this.reported=true;}
  showModal(){this.open=true;}
  close(){this.open=false;this.listeners.close?.();}
  focus(){}
  pause(){}
  load(){}
}
function fixture(){
  const html=readFileSync(new URL('../portal/public/index.html',import.meta.url),'utf8');
  const nodes=new Map();
  for(const match of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)){
    const node=new Element();
    node.hidden=match[0].includes(' hidden');
    nodes.set(match[1],node);
  }
  const $=id=>nodes.get(id);
  globalThis.document=Object.assign(new Element(),{getElementById:$,createElement:tag=>new Element(tag),
    createElementNS:(_,tag)=>new Element(tag),createTextNode:text=>text});
  globalThis.window=new Element();
  globalThis.Option=class{constructor(text,value){Object.assign(this,{text,value});}};
  globalThis.IntersectionObserver=class{disconnect(){}observe(){}};
  globalThis.matchMedia=()=>new Element();
  globalThis.setInterval=()=>0;
  globalThis.confirm=()=>false;
  $('settings').hidden=false;
  return $;
}

test('Video changes require Done and Save. Validation, navigation and owner lock preserve boundaries.',async()=>{
  const $=fixture();
  let response={cameras:[{id:'1'.repeat(64),name:'Front door',model:'Doorbell',image:'/devices/accessory.svg'}],
    categories:{person:'People'},storage:{clips:0,usedBytes:0,freeBytes:6e9},engine:{},
    settings:{recordingEnabled:true,rtspEnabled:false,autoOverwrite:true,retentionDays:7,maxStorageGB:100,cameras:[]}};
  const saves=[],nav=[];
  const api=createRecordings({onView:name=>nav.push(name),notice:assert.fail,request:async(path,method,body)=>{
    if(path==='media/settings'){
      assert.equal(method,'POST');
      saves.push(validateSettings(body));
      response.settings=saves.at(-1);
    }else if(path==='media/clips?')return {clips:[],nextCursor:null};
    else assert.equal(path,'media/status');
    return structuredClone(response);
  }});
  await api.openSettings();
  assert.equal(nav.at(-1),'recordingSettings');
  assert.equal($('saveMediaSettings').disabled,true);
  const edit=$('recordingCameras').querySelector('.mediacameraopen');
  assert.equal(edit.querySelector('img').hidden,true);
  const change=()=>{
    edit.onclick();
    const toggle=$('cameraEditorContent').querySelector('input');
    toggle.checked=true;
    toggle.onchange();
  };
  change();
  $('closeCameraMediaEditor').onclick();
  assert.equal($('saveMediaSettings').disabled,true);
  change();
  $('doneCameraMediaEditor').onclick();
  assert.equal($('saveMediaSettings').disabled,false);
  assert.equal(api.leave(),false);
  assert.equal(saves.length,0);
  $('storageLimit').invalid=true;
  const save=()=>$('mediaSettingsForm').onsubmit({preventDefault(){}});
  await save();
  assert.equal($('storagePanel').hidden,false);
  assert.equal($('storageLimit').reported,true);
  assert.equal(saves.length,0);
  $('storageLimit').invalid=false;
  await save();
  assert.equal(saves[0].cameras[0].record,true);
  assert.equal($('saveMediaSettings').disabled,true);
  await api.openLibrary();
  assert.equal(nav.at(-1),'recordingLibrary');
  assert.equal($('clipEmptyTitle').textContent,'No recordings yet');
  await $('openRecordingSettings').onclick();
  await $('closeRecordingSettings').onclick();
  assert.equal(nav.at(-1),'recordingLibrary');
  await api.openSettings('rtsp',response.cameras[0].id);
  assert.equal($('cameraMediaEditor').open,true);
  api.reset();
  assert.equal($('recordingSettings').hidden,true);
  assert.equal($('cameraMediaEditor').open,false);
  assert.equal($('cameraEditorContent').children.length,0);
  assert.equal($('clipCamera').children.length,0);
});

test('an older tab cannot restore recording, feed access or age deletion by editing the storage limit',async t=>{
  const $=fixture();
  const dir=await mkdtemp(join(tmpdir(),'recordings-edit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const engine=new MediaEngine({test:true,stateDir:dir,runDir:dir,recordingsDir:dir,bufferRoot:dir});
  engine.restartMTX=async()=>{};
  const cameraId='a'.repeat(64),id='b'.repeat(32);
  engine.register(cameraId,{name:'Front door',model:'Synthetic',online:true,status:'idle'});
  await engine.configure({...engine.settings,recordingEnabled:true,rtspEnabled:true,retentionDays:1,
    cameras:[{id:cameraId,record:true,rtsp:true,mode:'events',categories:['person']}]});
  const ipc=await connect(engine);
  const tab=createRecordings({notice:assert.fail,request:(path,method='GET',data)=>ipc(method,path,data)});
  await tab.openSettings('storage');
  const other=await ipc('GET','media/status');
  // A GET that read the old settings can finish after the other tab saves.
  const status=engine.status.bind(engine);
  const read=Promise.withResolvers(),release=Promise.withResolvers();
  engine.status=async()=>{
    engine.status=status;
    const result=await status();
    read.resolve();
    await release.promise;
    return result;
  };
  const delayed=ipc('GET','media/status');
  await read.promise;
  const saved=await ipc('POST','media/settings',{...other.settings,
    autoOverwrite:false,recordingEnabled:false,rtspEnabled:false});

  // Simulate an existing recording that aged past the old retention limit.
  const pending=join(dir,'pending');
  await mkdir(pending);
  await writeFile(join(pending,'output.mp4'),'original');
  const end=Date.now()-2*86400000;
  await engine.publishClip(pending,{id,cameraId,bytes:8,startedAt:end-1000,endedAt:end,
    mode:'events',categories:['person']});
  const edit=async limit=>{
    $('storageLimit').value=limit;
    $('storageLimit').oninput();
    await $('mediaSettingsForm').onsubmit({preventDefault(){}});
  };
  release.resolve();
  const late=await delayed;
  await edit(30);
  assert.equal(engine.clips.size,1,'The stale storage edit deleted a protected clip');
  await assert.rejects(ipc('POST','media/settings',late.settings),{status:409});
  assert.equal(await readFile(join(dir,id+'.mp4'),'utf8'),'original');
  assert.deepEqual(engine.settings,validateSettings(saved.settings));
  assert.match($('mediaSaveState').textContent,/reload/i);
  assert.equal($('saveMediaSettings').disabled,false);
  globalThis.confirm=()=>true;
  await tab.openSettings('storage');
  await edit(30);
  await edit(40);
  const expected={...validateSettings(saved.settings),maxStorageGB:40};
  assert.deepEqual(engine.settings,expected);
  const persisted=JSON.parse(await readFile(join(dir,'settings.json'),'utf8'));
  assert.deepEqual(validateSettings(persisted),expected);
  assert.ok(!Object.hasOwn(persisted,'settingsRevision'));
  assert.equal(engine.clips.size,1);
});

test('settings revisions expire on recorder restart and cannot be omitted',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'recordings-restart-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const engine=new MediaEngine({test:true,stateDir:dir,runDir:dir,recordingsDir:dir,bufferRoot:dir});
  const request=await connect(engine);
  const previous=await request('GET','media/status');
  const restarted=await connect(engine);
  const update={...previous.settings,maxStorageGB:15};
  await assert.rejects(restarted('POST','media/settings',update),{status:409});
  await assert.rejects(restarted('POST','media/settings',validateSettings(update)),/reload/i);
  assert.equal(engine.settings.maxStorageGB,220);
  const current=await restarted('GET','media/status');
  const invalid={...current.settings,autoOverwrite:'no'};
  await assert.rejects(restarted('POST','media/settings',invalid),/valid recording switches/);
  await restarted('POST','media/settings',{...current.settings,maxStorageGB:15});
  assert.equal(engine.settings.maxStorageGB,15);
});

test('Library groups clips by local day and ignores responses after the owner locks',async()=>{
  const $=fixture();
  let refresh;
  globalThis.setInterval=fn=>{refresh=fn;};
  const page=Array.from({length:4},(_,i)=>({
    id:String(i).padStart(32,'0'),name:'Test camera',mode:'events',categories:['person'],bytes:1024,previewAvailable:true,
    startedAt:new Date(2026,2,i===3?6:7,8,21-i).getTime(),endedAt:new Date(2026,2,i===3?6:7,8,21-i,9).getTime()
  }));
  let pending=null;
  const api=createRecordings({notice:assert.fail,request:async path=>{
    if(path==='media/status')return {storage:{clips:4,usedBytes:4096},settings:{recordingEnabled:true},
        categories:{person:'People'},cameras:[]};
    if(path==='media/clips?')return {clips:page.slice(0,2),nextCursor:page[1].id};
    if(path.endsWith('cursor='+page[1].id))return {clips:[page[1],page[2],page[2],page[3]],nextCursor:null};
    if(path==='media/clips?category=person')return new Promise(resolve=>pending=resolve);
    assert.fail('Unexpected endpoint '+path);
  }});
  await api.openLibrary();
  assert.equal($('clipGrid').querySelectorAll('.clipday').length,1);
  assert.equal($('clipGrid').querySelectorAll('.clipcard').length,2);
  const preview=$('clipGrid').querySelector('video');
  preview.src=preview.dataset.source;
  let reloads=0;
  preview.load=()=>reloads++;
  await $('loadMoreClips').onclick();
  assert.equal($('clipGrid').querySelector('video'),preview);
  assert.equal(preview.src,preview.dataset.source);
  assert.equal(reloads,0);
  assert.equal($('clipGrid').querySelectorAll('.clipday').length,2);
  assert.equal($('clipGrid').querySelectorAll('.clipcard').length,4);
  refresh();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('clipGrid').querySelectorAll('.clipcard').length,4);
  $('clipCategory').options[1].selected=true;
  const inFlight=$('clipCategory').onchange();
  api.reset();
  assert.equal(preview.src,undefined);
  assert.equal(reloads,1);
  pending({clips:page,nextCursor:null});
  await inFlight;
  assert.equal($('clipGrid').children.length,0);
  assert.equal($('recordingLibrary').hidden,true);
});

test('Previews scrolled far away release their video and load again on return',async()=>{
  const $=fixture();
  const observers=[];
  globalThis.IntersectionObserver=class{constructor(cb,options){observers.push({cb,options});}disconnect(){}observe(){}};
  const row={id:'0'.repeat(32),name:'Camera',mode:'events',categories:['person'],bytes:1,previewAvailable:true,
    startedAt:Date.now(),endedAt:Date.now()+1000};
  const api=createRecordings({notice:assert.fail,request:async path=>path==='media/status'
    ?{storage:{clips:1,usedBytes:1},settings:{recordingEnabled:true},categories:{person:'People'},cameras:[]}
    :{clips:[row],nextCursor:null}});
  await api.openLibrary();
  const target=$('clipGrid').querySelector('video');
  const removed=[];
  target.classList.remove=name=>removed.push(name);
  const nearby=observers.find(o=>o.options.rootMargin).cb;
  nearby([{target,isIntersecting:true}]);
  assert.equal(target.src,target.dataset.source);
  nearby([{target,isIntersecting:false}]);
  assert.equal(target.src,undefined);
  assert.deepEqual(removed,['previewplaying']);
  nearby([{target,isIntersecting:true}]);
  assert.equal(target.src,target.dataset.source);
});

test('Pagination respects midnight, concurrent deletion and a newer filter request',async t=>{
  const $=fixture();
  globalThis.confirm=()=>true;
  let now=new Date(2026,2,7,23,59).getTime();
  t.mock.method(Date,'now',()=>now);
  const rows=Array.from({length:4},(_,i)=>({id:String(i).padStart(32,'0'),name:'Camera '+i,
    mode:'events',categories:['person'],bytes:123,startedAt:now-i*10000,endedAt:now-i*10000+1000}));
  let send;
  const api=createRecordings({notice:assert.fail,request:async(path,method)=>{
    if(path==='media/status')return {storage:{clips:4,usedBytes:492},settings:{recordingEnabled:true},
      categories:{person:'People'},cameras:[]};
    if(method==='DELETE')return {};
    if(path.includes('cursor='))return new Promise(resolve=>send=resolve);
    if(path.includes('category='))return {clips:[rows[3]],nextCursor:null};
    return {clips:rows.slice(0,2),nextCursor:rows[1].id};
  }});
  const names=()=>$('clipGrid').querySelectorAll('h3').map(el=>el.textContent);
  await api.openLibrary();
  assert.match($('clipGrid').querySelector('.clipday').textContent,/^Today, /);
  now+=120000;
  const more=()=>$('loadMoreClips').onclick();
  const overnight=more();
  send({clips:[rows[2]],nextCursor:rows[2].id});
  await overnight;
  assert.match($('clipGrid').querySelector('.clipday').textContent,/^Yesterday, /);
  const deleting=more();
  await $('clipGrid').querySelector('.subtle').onclick();
  send({clips:[rows[0],rows[3]],nextCursor:rows[3].id});
  await deleting;
  assert.deepEqual(names(),['Camera 1','Camera 2','Camera 3']);
  const stale=more();
  $('clipCategory').options[1].selected=true;
  await $('clipCategory').onchange();
  send({clips:[rows[0]],nextCursor:null});
  await stale;
  assert.deepEqual(names(),['Camera 3']);
});

test('The viewer steps through every page, and deleting keeps the loaded list in place',async()=>{
  const $=fixture();
  globalThis.confirm=()=>true;
  $('clipVideo').play=async()=>{};
  const page=Array.from({length:3},(_,i)=>({id:String(i).padStart(32,'0'),name:'Camera '+i,mode:'events',
    categories:[],bytes:1024,startedAt:Date.now()-i*1000,endedAt:Date.now()-i*1000+500}));
  const calls=[];
  const api=createRecordings({notice:assert.fail,request:async(path,method='GET')=>{
    calls.push(method+' '+path);
    if(path==='media/status')return {storage:{clips:3,usedBytes:3072},settings:{recordingEnabled:true},categories:{},cameras:[]};
    if(method==='DELETE')return {ok:true};
    return path.includes('cursor=')?{clips:page.slice(2),nextCursor:null}:{clips:page.slice(0,2),nextCursor:page[1].id};
  }});
  await api.openLibrary();
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  $('clipGrid').querySelector('.clippreview').onclick();
  assert.equal($('newerClip').disabled,true);
  for(const name of ['Camera 1','Camera 2']){
    $('olderClip').onclick();
    await settle();
    assert.equal($('viewerTitle').textContent,name);
  }
  assert.equal($('olderClip').disabled,true);
  await $('viewerDelete').onclick();
  assert.equal($('clipViewer').open,false);
  assert.equal($('clipGrid').querySelectorAll('.clipcard').length,2);
  assert.match($('libraryStorage').textContent,/^2 clips/);
  assert.equal(calls.filter(call=>call==='GET media/status').length,1);
  $('clipDay').value='2026-03-08';
  await $('clipDay').onchange();
  const day=new URLSearchParams(calls.at(-1).split('?')[1]);
  assert.equal(Number(day.get('from')),new Date(2026,2,8).getTime());
  assert.equal(Number(day.get('until')),new Date(2026,2,9).getTime());
});

test('an auto-refreshed clip can be deleted without a negative storage count',async t=>{
  const $=fixture();
  const dir=await mkdtemp(join(tmpdir(),'recordings-repro-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const engine=new MediaEngine({test:true,stateDir:dir,runDir:dir,recordingsDir:dir});
  globalThis.confirm=()=>true;
  let poll;
  globalThis.setInterval=fn=>{poll=fn;};
  const ipc=await connect(engine);
  const requests=[];
  const request=(path,method='GET')=>{
    requests.push([method,path]);
    return ipc(method,path);
  };
  const api=createRecordings({notice:assert.fail,request});
  await api.openLibrary();
  const initial=$('libraryStorage').textContent;
  const pending=join(dir,'pending');
  await mkdir(pending);
  const payload='x'.repeat(8192);
  await writeFile(join(pending,'output.mp4'),payload);
  const now=Date.now();
  await engine.publishClip(pending,{id:'b'.repeat(32),name:'Synthetic camera',cameraId:'a'.repeat(64),
    bytes:payload.length,storageBytes:payload.length,startedAt:now-1000,endedAt:now,
    mode:'continuous',categories:[]});
  engine.problems.set('capture','Synthetic capture paused');
  poll();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('clipGrid').querySelectorAll('.clipcard').length,1);
  const afterPoll=$('libraryStorage').textContent;
  const warningAfterPoll=$('libraryStatus').textContent;
  await $('clipGrid').querySelector('.subtle').onclick();
  const afterDelete=$('libraryStorage').textContent;
  const actual=(await engine.status()).storage;
  assert.equal(initial,'0 clips · 0 KB used');
  assert.equal(actual.clips,0);
  assert.equal(actual.usedBytes,0);
  assert.equal(afterPoll,'1 clip · 8 KB used');
  assert.equal(warningAfterPoll,'Synthetic capture paused');
  assert.equal(afterDelete,'0 clips · 0 KB used');
  assert.deepEqual(requests,[
    ['GET','media/status'],['GET','media/clips?'],['GET','media/clips?'],['DELETE','media/clips/'+'b'.repeat(32)],
  ]);
});

test('a stale page cannot restore an already-deleted count, and restart can reset the revision',async t=>{
  const $=fixture();
  const dir=await mkdtemp(join(tmpdir(),'recordings-revision-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const engine=new MediaEngine({test:true,stateDir:dir,runDir:dir,recordingsDir:dir});
  const now=Date.now();
  const pending=join(dir,'pending');
  await mkdir(pending);
  const clip={id:'b'.repeat(32),name:'Synthetic camera',cameraId:'a'.repeat(64),bytes:1024,
    storageBytes:1024,startedAt:now-1000,endedAt:now,mode:'continuous',categories:[]};
  await writeFile(join(pending,'output.mp4'),'x'.repeat(1024));
  await engine.publishClip(pending,clip);
  globalThis.confirm=()=>true;
  let poll,hold=false,blocked=Promise.withResolvers(),release=Promise.withResolvers();
  globalThis.setInterval=fn=>{poll=fn;};
  let ipc=await connect(engine);
  const request=async(path,method='GET')=>{
    const result=await ipc(method,path);
    if(hold&&path==='media/clips?'){
      blocked.resolve();
      await release.promise;
    }
    return result;
  };
  const api=createRecordings({notice:assert.fail,request});
  await api.openLibrary();
  assert.equal($('libraryStorage').textContent,'1 clip · 1 KB used');
  hold=true;
  poll();
  await blocked.promise;
  await $('clipGrid').querySelector('.subtle').onclick();
  assert.equal($('libraryStorage').textContent,'0 clips · 0 KB used');
  hold=false;
  release.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('libraryStorage').textContent,'0 clips · 0 KB used');
  assert.equal($('clipGrid').querySelectorAll('.clipcard').length,0);
  engine.clips.set(clip.id,clip);
  engine.clipsRevision=0;
  ipc=await connect(engine);
  poll();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('libraryStorage').textContent,'1 clip · 1 KB used');
});

test('late DELETE from retired process cannot roll back newer totals',async t=>{
  const $=fixture();
  const dir=await mkdtemp(join(tmpdir(),'recordings-retired-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const engine=new MediaEngine({test:true,stateDir:dir,runDir:dir,recordingsDir:dir});
  const now=Date.now(), pending=join(dir,'pending');
  await mkdir(pending);
  async function record(id,bytes) {
    await writeFile(join(pending,'output.mp4'),'x'.repeat(bytes));
    await engine.publishClip(pending,{id:id.repeat(32),name:'Synthetic',cameraId:'a'.repeat(64),
      bytes,storageBytes:bytes,startedAt:now-1000,endedAt:now,mode:'continuous',categories:[]});
  }
  await record('b',1024);
  globalThis.confirm=()=>true;
  let poll;
  globalThis.setInterval=fn=>{poll=fn;};
  const listStarted=Promise.withResolvers(), listReady=Promise.withResolvers();
  const deleteArrived=Promise.withResolvers(), deleteReady=Promise.withResolvers();
  let ipc=await connect(engine), holdList=false, holdDelete=false;
  const request=async(path,method='GET')=>{
    if(holdList&&path==='media/clips?'){
      listStarted.resolve();
      await listReady.promise;
    }
    const result=await ipc(method,path);
    if(holdDelete&&method==='DELETE'){
      deleteArrived.resolve();
      await deleteReady.promise;
    }
    return result;
  };
  const api=createRecordings({notice:assert.fail,request});
  await api.openLibrary();
  assert.equal($('libraryStorage').textContent,'1 clip · 1 KB used');
  holdList=holdDelete=true;
  poll();
  await listStarted.promise;
  const deleting=$('clipGrid').querySelector('.subtle').onclick();
  await deleteArrived.promise;
  assert.equal(engine.clips.size,0);
  ipc=await connect(engine);
  await record('c',2048);
  listReady.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('libraryStorage').textContent,'1 clip · 2 KB used');
  deleteReady.resolve();
  await deleting;
  assert.equal($('clipGrid').querySelectorAll('.clipcard').length,1);
  assert.equal($('libraryStorage').textContent,'1 clip · 2 KB used');
});
test('late LIST from retired process cannot restore its old cards',async t=>{
  const $=fixture();
  const dir=await mkdtemp(join(tmpdir(),'recordings-retired-list-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const engine=new MediaEngine({test:true,stateDir:dir,runDir:dir,recordingsDir:dir});
  const now=Date.now(), pending=join(dir,'pending');
  await mkdir(pending);
  async function record(id) {
    await writeFile(join(pending,'output.mp4'),'x'.repeat(1024));
    await engine.publishClip(pending,{id:id.repeat(32),name:'Synthetic',cameraId:'a'.repeat(64),
      bytes:1024,storageBytes:1024,startedAt:now-1000,endedAt:now,mode:'continuous',categories:[]});
  }
  await record('b');
  globalThis.confirm=()=>true;
  let poll;
  globalThis.setInterval=fn=>{poll=fn;};
  const deleteStarted=Promise.withResolvers(), deleteReady=Promise.withResolvers();
  const listArrived=Promise.withResolvers(), listReady=Promise.withResolvers();
  let ipc=await connect(engine), holdList=false, holdDelete=false;
  const request=async(path,method='GET')=>{
    if(holdDelete&&method==='DELETE'){
      deleteStarted.resolve();
      await deleteReady.promise;
    }
    const result=await ipc(method,path);
    if(holdList&&path==='media/clips?'){
      listArrived.resolve();
      await listReady.promise;
    }
    return result;
  };
  const api=createRecordings({notice:assert.fail,request});
  await api.openLibrary();
  assert.equal($('clipGrid').querySelectorAll('.clipcard').length,1);
  await record('c');
  holdDelete=holdList=true;
  const deleting=$('clipGrid').querySelector('.subtle').onclick();
  await deleteStarted.promise;
  poll();
  await listArrived.promise;
  ipc=await connect(engine);
  await engine.removeClip('c'.repeat(32));
  deleteReady.resolve();
  await deleting;
  assert.equal($('libraryStorage').textContent,'0 clips · 0 KB used');
  assert.equal($('clipGrid').querySelectorAll('.clipcard').length,0);
  listReady.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('libraryStorage').textContent,'0 clips · 0 KB used');
  assert.equal($('clipGrid').querySelectorAll('.clipcard').length,0);
});
