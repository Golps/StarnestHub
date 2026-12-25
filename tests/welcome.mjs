import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {serveWelcome} from '../portal/welcome.mjs';

const get=(port,host,options={})=>new Promise((resolve,reject)=>http.request({host:'127.0.0.1',port,path:'/',...options,headers:{Host:host}},async res=>{
  let text='';for await(const part of res)text+=part;
  resolve({status:res.statusCode,headers:res.headers,text});
}).on('error',reject).end());

// The first-start page owns the port until the installation is done.
const busy=http.createServer((req,res)=>res.end('installing')).listen(0,'0.0.0.0');await once(busy,'listening');
const {port}=busy.address();
const server=serveWelcome({knownHost:name=>name==='192.0.2.8',port,retry:20});
assert.equal((await get(port,'starnest.local')).text,'installing');
busy.closeAllConnections();busy.close();await once(server,'listening');
let page=await get(port,'starnest.local');
assert.equal(page.status,200);assert.match(page.text,/href="https:\/\/starnest\.local\/"/);
assert.equal(page.headers['set-cookie'],undefined);
assert.match((await get(port,'192.0.2.8')).text,/href="https:\/\/192\.0\.2\.8\/"/);
page=await get(port,'"><script>evil.example');
assert.match(page.text,/href="https:\/\/starnest\.local\/"/);assert.doesNotMatch(page.text,/evil/);
page=await get(port,'starnest.local',{path:'/api/bootstrap'});
assert.equal(page.status,302);assert.equal(page.headers.location,'/');
assert.equal((await get(port,'starnest.local',{method:'POST'})).status,405);
// This address is not a valid URL. It once stopped the whole portal.
assert.equal((await get(port,'starnest.local',{path:'//'})).status,302);
assert.equal((await get(port,'starnest.local')).status,200);
server.close();server.closeAllConnections();
console.log('Welcome page waits for the port, links to the hub it was opened on and has no API.');
