import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createRecordings} from '../portal/public/recordings.js';
import {validateSettings} from '../runtime/media-common.mjs';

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
