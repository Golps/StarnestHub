import assert from 'node:assert/strict';
import {createPhotoSelection} from '../portal/public/photo-selection.js';

// A small event-driven DOM fixture. No product photo is downloaded.
class Element {
  constructor(tag){this.tag=tag;this.children=[];this.events={};this.dataset={};}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;}
  setAttribute(key,value){this[key]=value;}
  addEventListener(type,fn){this.events[type]=fn;}
  querySelectorAll(tag){return this.children.flatMap(c=>[...(c.tag===tag?[c]:[]),...c.querySelectorAll(tag)]);}
  querySelector(selector){return this.querySelectorAll(selector.split(':')[0]).find(n=>!selector.includes(':checked')||n.checked);}
  focus(){document.activeElement=this;}
  showModal(){this.open=true;}
  close(){this.open=false;this.events.close();}
}
const dialog=new Element('dialog');
globalThis.document={getElementById:()=>dialog,createElement:tag=>new Element(tag)};
const photoId='a'.repeat(64), photoKey='doorbell-hello';
const accessory={name:'Front entry',photoId,photoKey:'',photoOptions:[
  {key:photoKey,model:'Doorbell (1st gen, wired)',image:'/devices/doorbell-hello.svg'},
  {key:'doorbell-battery',model:'Doorbell (battery)',image:'/devices/doorbell-battery.svg'}
]};
let owner=false,failSave=true,refreshes=0;
const saves=[],notices=[];
const photos=createPhotoSelection({
  ensureOwner:async()=>{if(!owner)throw Error('Sign in to manage models.');},
  request:async(...args)=>{saves.push(args);if(failSave)throw Error('Refresh to check this accessory.');},
  refresh:async()=>{refreshes++;}, notify:v=>notices.push(v)
});
function trigger(item){
  const card=new Element('div');
  photos.appendTo(card,item);
  return card.children[0];
}
assert.equal(trigger({name:'Known model'}),undefined);
assert.equal(trigger({...accessory,photoOptions:[]}),undefined);
const choose=trigger(accessory);
assert.equal(choose.textContent,'Choose model');
await choose.onclick();
assert.ok(!dialog.open);
assert.equal(saves.length,0);
owner=true;
await choose.onclick();
assert.ok(dialog.open);
assert.equal(dialog.querySelectorAll('img').length,2);
const first=dialog.querySelector('input');
assert.equal(document.activeElement,first);
const submit=()=>dialog.querySelector('form').onsubmit({preventDefault(){}});
await submit();
assert.equal(saves.length,0);
first.checked=true;
first.onchange();
await submit();
assert.ok(dialog.open);
assert.equal(first.disabled,false);
failSave=false;
await Promise.all([submit(),submit()]);
assert.equal(saves.length,2);
assert.deepEqual(saves.at(-1),['photo-selection','POST',{photoId,photoKey}]);
assert.equal(refreshes,1);
assert.equal(dialog.open,false);
const change=trigger({...accessory,photoKey});
assert.equal(change.textContent,'Change model');
await change.onclick();
assert.equal(dialog.querySelector('input:checked').value,photoKey);
const clear=dialog.querySelectorAll('input').at(-1);
assert.equal(clear.value,'');
clear.checked=true;
clear.onchange();
await submit();
assert.deepEqual(saves.at(-1),['photo-selection','POST',{photoId,photoKey:''}]);
assert.equal(refreshes,2);
await change.onclick();
photos.reset();
assert.equal(dialog.open,false);
assert.equal(dialog.children.length,0);
const pending=choose.onclick();
photos.reset();
await pending;
assert.equal(dialog.open,false);
assert.equal(saves.length,3);
console.log('Owner-only model selection, retry, clearing and lock cleanup passed.');
