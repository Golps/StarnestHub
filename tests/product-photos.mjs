import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {productPhotos} from '../portal/product-photos.mjs';

test('catalog only fetches exact manufacturer images; optional virtual artwork is local', async()=>{
  const catalog=JSON.parse(await readFile(new URL('../portal/device-catalog.json',import.meta.url)));
  const physical=catalog.filter(entry=>entry.photo);
  assert.equal(physical.length,28);
  assert.deepEqual(catalog.filter(entry=>!entry.photo).map(entry=>entry.key).sort(),['home-away','weather']);
  assert.equal(new Set(physical.map(entry=>entry.photo.sha256)).size,physical.length);
  for(const {photo} of physical){
    assert.equal(new URL(photo.url).origin,'https://lh3.googleusercontent.com');
    assert.match(photo.sha256,/^[a-f0-9]{64}$/);
    assert.ok(['jpeg','png'].includes(photo.format));
    const [x,y,w,h]=photo.view;
    assert.ok(w>0&&h>0&&x>=0&&y>=0&&x+w<=photo.size[0]&&y+h<=photo.size[1]);
    if(photo.outline)assert.match(photo.outline,/^[MLCQZ0-9 .,\-]+$/);
  }
});

test('downloads once, clips locally, persists across restarts and rejects changed bytes',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starnest-photo-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const bytes=Buffer.from('synthetic test fixture');
  const photo={url:'https://lh3.googleusercontent.com/example',format:'png',sha256:createHash('sha256').update(bytes).digest('hex'),size:[64,32],view:[0,0,64,32],outline:'M0 0L100 0L50 100Z'};
  let calls=0;
  const get=productPhotos(dir,async(url,opts)=>{
    calls++;assert.equal(String(url),photo.url);assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');return new Response(bytes);
  });
  const [first,second]=await Promise.all([get(photo),get(photo)]);
  assert.equal(first,second);assert.equal(calls,1);assert.ok(first.includes('clip-path='));
  const offline=productPhotos(dir,()=>{throw Error('offline');});
  assert.equal(await offline(photo),first);
  await writeFile(join(dir,photo.sha256),'damaged');
  let retries=0;
  const changed=productPhotos(dir,()=>{retries++;return new Response('different');});
  await assert.rejects(changed(photo),/source changed/);
  await assert.rejects(changed(photo),/temporarily unavailable/);assert.equal(retries,1);
  assert.equal(await get(photo),first);assert.equal(calls,2);
});
