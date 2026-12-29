import fs from 'node:fs'
import assert from 'node:assert/strict'
// Minimal DOM and controlled clock for the dashboard module. No network or real devices.
class E {
 constructor(id=''){Object.assign(this,{id,hidden:false,dataset:{},parentElement:{hidden:false},children:[],value:'',elements:{username:{value:''},password:{}},classList:{remove(){},add(){},toggle(){}}})}
 get options(){return this.children}
 get selectedOptions(){return this.children.filter(o=>o.selected)}
 append(...nodes){this.children.push(...nodes)} replaceChildren(...nodes){this.children=nodes}
 setAttribute(){} removeAttribute(){} addEventListener(name,fn){this['on'+name]??=fn} after(){} insertBefore(){} focus(){} reset(){} pause(){} load(){} querySelectorAll(){return []}
 closest(){return new E()} querySelector(){return new E()} click(){return this.onclick?.()} close(){this.open=false} showModal(){this.open=true}
}
let nodes=new Map(),timers={},owner=false,setup=true,provider=null,requests=[]
for(let m of fs.readFileSync('portal/public/index.html','utf8').matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)){
 let el=new E(m[1]);el.hidden=m[0].includes(' hidden');nodes.set(m[1],el)
}
const $=id=>nodes.get(id)
globalThis.document=Object.assign(new E(),{body:new E(),getElementById:$,createElement:()=>new E(),createElementNS:()=>new E(),createTextNode:t=>t})
globalThis.Option=class{constructor(text,value){Object.assign(this,{text,value})}}
globalThis.location={hostname:'starnest.local'}
globalThis.window=Object.assign(new E(),{isSecureContext:true,PublicKeyCredential:class{}})
Object.defineProperty(navigator,"credentials",{value:{create(){},get(){}}})
globalThis.IntersectionObserver=class{disconnect(){}observe(){}}
globalThis.matchMedia=()=>new E()
globalThis.setInterval=(f,n)=>{timers[n]=f};globalThis.setTimeout=()=>0
const settle=()=>new Promise(resolve=>setImmediate(resolve))
const clips=Array.from({length:60},(_,i)=>({id:String(i).padStart(32,'0'),startedAt:1700000000000-i,endedAt:1700000010000-i,mode:'continuous',name:'fixture',bytes:10,categories:[]}))
globalThis.fetch=async url=>{
 requests.push(url)
 if(url==='/api/setup'){setup=false;owner=true}
 if(url==='/api/video-security/lock'){owner=false}
 const s={locked:!owner,providers:{icloud:false,google:false,"security-key":false},credentials:[],passwordFallback:true,rpID:"starnest.local",passkeyAddress:"https://starnest.local",expiresAt:Date.now()+900000}
 const routes={
 "update-progress":null,bootstrap:{setup,passwordRequired:true},"video-security/status":s,setup:s,"video-security/lock":s,
 settings:{passwordRequired:provider!=='existing',ownerAuthenticated:owner,hasPasskeys:false},
 status:{provider,bridge:'up',accountSaved:!!provider,accessories:provider?[{name:"Example doorbell",model:"Fixture",managedByGoogle:provider==="sdm",id:'a'.repeat(64)}]:[]},
 pairing:{pin:'00000000',isPaired:false},
 "media/status":{storage:{clips:60,usedBytes:600},settings:{recordingEnabled:true},categories:{},cameras:[]},
 "media/clips?":{clips:clips.slice(0,30),nextCursor:clips[29].id},
 ["media/clips?cursor="+clips[29].id]:{clips:clips.slice(30),nextCursor:null}}
 const data=routes[url.slice(5)]
 if(data===undefined)throw Error("missing fixture "+url)
 return {ok:true,status:200,json:async()=>data}
}
await import('../portal/public/app.js');await settle()
assert.equal($('localLoginFields').hidden,false)
assert.equal($('repeatPassword').hidden,false)
const answers={username:'owner',password:'synthetic-password',repeat:'mistyped'}
globalThis.FormData=class{get(name){return answers[name]}}
const submit=async()=>{$('loginform').onsubmit({preventDefault(){},currentTarget:$('loginform')});await settle();await settle()}
await submit()
assert.match($('notice').textContent,/don’t match/)
assert.equal(setup,true)
answers.repeat=answers.password;await submit()
assert.equal(setup,false)
assert.equal($('dashboard').hidden,false)
assert.equal($('recordingsButton').hidden,true)
provider='sdm';await $('refresh').click()
assert.equal($('recordingsButton').hidden,true)
assert.equal($('deviceFilters').parentElement.hidden,true)
provider='existing';await $('refresh').click()
assert.equal($('recordingsButton').hidden,false)
assert.equal($('deviceFilters').parentElement.hidden,false)
await $('pairButton').click();assert.equal($('pairing').hidden,false);
await $('settingsButton').click();await $('videoSecurityButton').click();await $('lockVideosNow').click();await settle()
$('closeSettings').click()
assert.equal($('dashboard').hidden,false)
assert.equal($('pairing').hidden,true)
assert.equal($('pairing').children.length,0)
owner=true
await $('recordingsButton').click();await settle()
let counts=[$('clipGrid').children.length]
await $('loadMoreClips').click();await settle();counts.push($('clipGrid').children.length)
timers[15000]();await settle();counts.push($('clipGrid').children.length)
assert.deepEqual(counts,[30,60,60])
await $('refreshClips').click();await settle()
assert.equal($('clipGrid').children.length,30)
const before=requests.length;timers[15000]();await settle();assert.equal(requests.length,before+1)
console.log('Owner lock clears pairing, provider controls and library pagination passed.')

// A switch carries the settings the owner saw. If both the save and the status
// refresh fail, the next switch must not silently retry the unconfirmed edit.
const {createDeviceControls}=await import('../portal/public/device-controls.js')
const panel=new E(), edits=[]
const controls=createDeviceControls({
 container:panel,status:new E(),filters:new E(),notify(){},setReconnecting(){},
 async save([edit]){edits.push(edit);throw Error('Lost response')},
 async refresh(){throw Error('Offline')}
})
const settings={homekitEnabled:true,controls:{motion:false,light:false}}
const id='c'.repeat(64)
controls.render([{id,name:'Fixture',capabilities:{motion:true,light:true},...settings}])
function findSwitch(element,key){
 if(element.dataset?.control===id+'-'+key)return element
 for(const child of element.children||[]){
   const input=findSwitch(child,key)
   if(input)return input
 }
}
for(const key of ['light','motion']){
 const input=findSwitch(panel,key)
 assert.equal(input.checked,false)
 input.checked=true
 input.onchange()
 await settle()
 assert.equal(controls.busy,false)
 assert.equal(findSwitch(panel,key).checked,false)
 assert.deepEqual(edits.at(-1),{id,enabled:true,options:{motion:false,light:false,[key]:true},previous:settings})
}
