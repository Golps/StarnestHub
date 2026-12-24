import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const maxBytes = 512 * 1024;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function download(photo, fetchImage) {
  const url = new URL(photo.url);
  if (url.origin !== 'https://lh3.googleusercontent.com' || url.username || url.password)
    throw new Error('Invalid product photo host');
  const response = await fetchImage(url, {redirect:'error', credentials:'omit', signal:AbortSignal.timeout(10000)});
  if (!response.ok || !response.body) throw new Error('Photo unavailable');
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > maxBytes) throw new Error('Photo too large');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (digest(bytes) !== photo.sha256) throw new Error('Photo source changed');
  return bytes;
}

// The original raster is fetched by the hub. The bundled catalog provides the
// framing and silhouette in percentages of the original image dimensions.
function cutout(photo, bytes) {
  const [w, h] = photo.size;
  const outline = photo.outline ? '<clipPath id="product"><path d="'+photo.outline+'"/></clipPath>' : '';
  const clip = photo.outline ? ' clip-path="url(#product)"' : '';
  const uri = 'data:image/'+photo.format+';base64,'+bytes.toString('base64');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+photo.view.join(' ')+'">'+outline+
    '<g transform="scale('+w/100+' '+h/100+')"><image'+clip+' width="100" height="100" preserveAspectRatio="none" href="'+uri+'"/></g></svg>';
}

export function productPhotos(directory, fetchImage = fetch) {
  const active = new Map();
  const retryAfter = new Map();

  async function load(photo) {
    const file = join(directory,photo.sha256);
    let bytes;
    try { bytes = await readFile(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!bytes || digest(bytes) !== photo.sha256) {
      bytes = await download(photo, fetchImage);
      await mkdir(directory,{recursive:true, mode:0o700});
      const temporary = file+'.'+randomUUID()+'.tmp';
      try {
        await writeFile(temporary,bytes,{mode:0o600});
        await rename(temporary,file);
      } finally { await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;}); }
    }
    return cutout(photo,bytes);
  }

  return async function get(photo) {
    const key = photo.sha256;
    if (Date.now() < (retryAfter.get(key) || 0)) throw new Error('Photo temporarily unavailable');
    if (!active.has(key)) {
      const pending = load(photo).catch(error=>{
        retryAfter.set(key,Date.now()+60_000);
        throw error;
      }).finally(()=>active.delete(key));
      active.set(key,pending);
    }
    return active.get(key);
  };
}
