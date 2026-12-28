import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {chmod, unlink, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {MediaEngine} from './media-engine.mjs';
import {socketPath, cameraId, byteRange, readJson} from './media-common.mjs';
const engine = await new MediaEngine({
  stateDir: process.env.STARNEST_MEDIA_STATE,
  recordingsDir: process.env.STARNEST_RECORDINGS_DIR,
  runDir: process.env.STARNEST_MEDIA_RUN,
  binary: process.env.STARNEST_MEDIAMTX,
  ffmpeg: process.env.STARNEST_FFMPEG,
  nodeBinary: process.execPath,
  demandScript: new URL('./media-demand.mjs', import.meta.url).pathname,
  port: Number(process.env.STARNEST_RTSP_PORT || 8554),
  test: process.env.STARNEST_MEDIA_TEST === '1',
  bufferRoot: process.env.STARNEST_MEDIA_BUFFER,
}).init();
const body = req => readJson(req, 131072);
// The portal edits a complete settings snapshot. Bind its revision to that
// exact object, even if a status response is delayed across another save.
// configure() replaces the object on commit and serializes competing writes.
const revisions = new WeakMap();
function settingsRevision(settings) {
  if (!revisions.has(settings)) revisions.set(settings, randomUUID());
  return revisions.get(settings);
}
function withRevision(status) {
  return {...status, settings: {...status.settings, settingsRevision: settingsRevision(status.settings)}};
}
const libraryInstance = randomUUID();
const librarySummary = () => ({
  instance: libraryInstance,
  revision: engine.clipsRevision,
  clips: engine.clips.size,
  usedBytes: engine.clipBytes(),
  error: engine.error,
});
const server = http.createServer(async (req, res) => {
  const reply = (data, status = 200) => {
    res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(data));
  };
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (path === '/status' && req.method === 'GET') return reply(withRevision(await engine.status()));
    if (path === '/settings' && req.method === 'POST') {
      const next = await body(req);
      if (next.settingsRevision !== settingsRevision(engine.settings))
        return reply({error: 'Video settings changed. Reload the page and review your changes before saving.'}, 409);
      return reply(withRevision(await engine.configure(next)));
    }
    if (path === '/rtsp-certificate' && req.method === 'GET') return reply(await engine.certificate());
    if (path === '/rtsp-credentials' && req.method === 'GET') return reply(engine.credentials);
    if (path === '/clips' && req.method === 'GET')
      return reply({
        ...engine.list({
          camera: url.searchParams.get('camera') || undefined,
          category: url.searchParams.getAll('category'),
          cursor: url.searchParams.get('cursor') || undefined,
          ...Object.fromEntries(
            ['from', 'until']
              .filter(key => url.searchParams.has(key))
              .map(key => [key, Number(url.searchParams.get(key))]),
          ),
        }),
        summary: librarySummary(),
      });
    let match = /^\/internal\/cameras\/([a-f0-9]{64})$/.exec(path);
    if (match && req.method === 'POST') return reply(engine.register(match[1], await body(req)));
    match = /^\/internal\/events\/([a-f0-9]{64})$/.exec(path);
    if (match && req.method === 'POST') {
      const data = await body(req);
      await engine.events(match[1], data.events);
      return reply({ok: true});
    }
    match = /^\/internal\/demand\/([a-f0-9]{64})\/([a-f0-9]{32})\/([a-f0-9]{32})$/.exec(path);
    if (match && req.method === 'POST') {
      if (match[2] !== engine.demandGeneration) return reply({error: 'MediaMTX process retired'}, 410);
      if (!engine.cameras.has(match[1])) return reply({error: 'Camera not ready'}, 404);
      if (!engine.renewDemand(match[1], match[2], match[3])) return reply({error: 'Stream demand unavailable'}, 409);
      return reply({ok: true});
    }
    if (match && req.method === 'DELETE') {
      engine.releaseDemand(match[1], match[2], match[3]);
      return reply({ok: true});
    }
    match = /^\/clips\/([a-f0-9]{32})\/thumbnail$/.exec(path);
    if (match && req.method === 'GET') {
      if (!engine.clips.has(match[1])) return reply({error: 'Clip not found'}, 404);
      const image = await readFile(join(engine.recordingsDir, match[1] + '.jpg'));
      res.writeHead(200, {'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'Content-Length': image.length});
      return res.end(image);
    }
    match = /^\/clips\/([a-f0-9]{32})(\/(?:video|preview))?$/.exec(path);
    if (match && match[2] && ['GET', 'HEAD'].includes(req.method)) {
      const file = await engine.openClip(match[1], match[2] === '/preview');
      const range = byteRange(req.headers.range, file.size);
      if (!range) {
        await file.handle.close();
        res.writeHead(416, {'Content-Range': 'bytes */' + file.size});
        return res.end();
      }
      const headers = {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'bytes',
        'Content-Length': range.end - range.start + 1,
        'Content-Disposition':
          (url.searchParams.get('download') === '1' ? 'attachment' : 'inline') +
          '; filename="starnest-' +
          match[1] +
          '.mp4"',
      };
      if (range.status === 206) headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + file.size;
      res.writeHead(range.status, headers);
      if (req.method === 'HEAD') {
        await file.handle.close();
        return res.end();
      }
      await pipeline(file.handle.createReadStream({start: range.start, end: range.end, autoClose: true}), res);
      return;
    }
    if (match && !match[2] && req.method === 'DELETE') {
      await engine.removeClip(match[1]);
      return reply({ok: true, summary: librarySummary()});
    }
    reply({error: 'Not found'}, 404);
  } catch (error) {
    if (!res.headersSent)
      reply(
        {error: error.code ? 'Recording engine could not complete this request.' : error.message},
        error.status || 400,
      );
    else res.destroy();
  }
});
server.requestTimeout = 30000;
server.headersTimeout = 10000;
try {
  await unlink(socketPath);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
server.listen(socketPath, async () => {
  await chmod(socketPath, 0o660);
  console.log('Starnest recording engine ready.');
});
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  await engine.close();
  process.exit();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
