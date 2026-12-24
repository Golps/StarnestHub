import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {requestGuard,limitConnections} from '../portal/request-limits.mjs';
let time=0;const guard=requestGuard({now:()=>time,maxPeers:2,maxActive:2,perPeer:1,burst:2,perMinute:2});
const req=ip=>({socket:{remoteAddress:ip}});const res=()=>Object.assign(new EventEmitter(),{setHeader(){}});
let a=res(),b=res();guard(req('a'),a);assert.throws(()=>guard(req('a'),res()),e=>e.status===429);guard(req('b'),b);assert.throws(()=>guard(req('c'),res()),e=>e.status===429);
a.emit('finish');a.emit('close');guard(req('a'),a=res());a.emit('close');assert.throws(()=>guard(req('a'),res()),e=>e.status===429);b.emit('close');time=61000;guard(req('c'),res());
// Owner requests hand their token back, so only strangers run out.
const shared=requestGuard({now:()=>0,burst:2,perMinute:2});const send=owner=>{const response=res();shared(req('a'),response);if(owner)shared.refund(req('a'));response.emit('close');};
for(let n=0;n<20;n++)send(true);send(false);send(false);assert.throws(()=>send(false),e=>e.status===429);
const server=new EventEmitter();limitConnections(server,{total:2,perPeer:1});const sock=ip=>Object.assign(new EventEmitter(),{remoteAddress:ip,destroy(){this.destroyed=true;}});const x=sock('a'),y=sock('a');server.emit('connection',x);server.emit('connection',y);assert.equal(y.destroyed,true);x.emit('close');const z=sock('a');server.emit('connection',z);assert.equal(z.destroyed,undefined);
console.log('Connection, active request, burst and peer limits reject excess load and recover after release/expiry.');
