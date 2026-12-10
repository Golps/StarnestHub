import http from 'node:http';
import {deviceImage} from './accessories.mjs';
import {pipeline} from 'node:stream/promises';
import {mediaRequest,socketPath} from '../runtime/media-common.mjs';
export async function mediaRoute(req,res,path,token){
 // Called only after the portal's subnet, Host, session and Origin checks.
 const route=path.slice('/api/media'.length)||'/status';
 if(!/^\/(?:status|settings|rtsp-credentials|rtsp-certificate|clips(?:\/[a-f0-9]{32}(?:\/(?:video|thumbnail|preview))?)?)$/.test(route))return false;
 if(route.endsWith('/video')||route.endsWith('/thumbnail')||route.endsWith('/preview')){
  if(!['GET','HEAD'].includes(req.method))throw Object.assign(Error('Method not allowed'),{status:405});
  const original=new URL(req.url,'https://localhost');const query=original.searchParams.get('download')==='1'?'?download=1':'';
  await new Promise((resolve,reject)=>{
   const upstream=http.request({socketPath,path:route+query,method:req.method,headers:req.headers.range?{Range:req.headers.range}:{}},incoming=>{
    const headers={};for(const key of ['content-type','content-length','content-range','accept-ranges','content-disposition'])if(incoming.headers[key])headers[key]=incoming.headers[key];
    res.writeHead(incoming.statusCode,headers);pipeline(incoming,res).then(resolve,reject);
   });upstream.setTimeout(20000,()=>upstream.destroy(Error('Recording engine timed out')));upstream.on('error',reject);res.once('close',()=>upstream.destroy());upstream.end();
  });return true;
 }
 let data;if(['POST','PUT'].includes(req.method)){
  if(!(req.headers['content-type']||'').startsWith('application/json'))throw Object.assign(Error('JSON required'),{status:415});
  let text='';for await(const chunk of req){text+=chunk;if(text.length>65536)throw Object.assign(Error('Request too large'),{status:413});}
  try{data=JSON.parse(text);}catch{throw Object.assign(Error('Invalid JSON'),{status:400});}
 }
 const original=new URL(req.url,'https://localhost');const query=route==='/clips'?original.search:'';
 const result=await mediaRequest(route+query,req.method,data);
 if(Array.isArray(result.cameras))result.cameras=result.cameras.map(camera=>({...camera,image:deviceImage(camera.model)}));
 res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(result));return true;
}
