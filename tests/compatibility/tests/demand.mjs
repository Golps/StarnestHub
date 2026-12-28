import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setImmediate} from 'node:timers/promises';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

async function source(file) {
  const text = await readFile(file, 'utf8');
  return text.replace(/^import [^;]+;\s*$/gm, '');
}

// Run the real IPC handler and the MediaMTX worker without sockets, child
// processes or real timers. Fixtures own all state and control request order.
export async function demandFixture(starnest, engine, id) {
  const runtime = join(starnest, 'runtime');
  const {cameraId, readJson} = await import(pathToFileURL(join(runtime, 'media-common.mjs')));
  const serverPath = join(runtime, 'media-server.mjs');
  let handle;
  const server = (await source(serverPath)).replaceAll('import.meta.url', JSON.stringify(pathToFileURL(serverPath).href));
  const serverProcess = new EventEmitter();
  serverProcess.env = {};
  serverProcess.execPath = '/synthetic/node';
  await new AsyncFunction('http', 'MediaEngine', 'process', 'unlink', 'socketPath', 'readJson', 'randomUUID', server)(
    {createServer(handler) { handle = handler; return {listen() {}}; }},
    class { init() { return engine; } },
    serverProcess, async () => {}, '/synthetic/socket', readJson, randomUUID,
  );

  async function request(path, method) {
    let status;
    await handle({url: path, method}, {writeHead(code) { status = code; }, end() {}});
    return status;
  }

  const worker = await source(join(runtime, 'media-demand.mjs'));
  async function startWorker(intercept = async (_method, send) => send()) {
    const process = new EventEmitter();
    process.env = {...engine.child.env, MTX_PATH:id};
    let exited = false;
    process.exit = () => { exited = true; };
    let heartbeat;
    let path, status;
    const run = new AsyncFunction('process', 'cameraId', 'randomBytes', 'setInterval', 'clearInterval', 'mediaRequest', worker);
    await run(process, cameraId, randomBytes,
      fn => { heartbeat = fn; }, () => { heartbeat = undefined; },
      async (url, method) => {
        path = url;
        return intercept(method, async () => {
          status = await request(url, method);
          if (status >= 400) throw Object.assign(Error('Synthetic request failed'), {status});
          return status;
        });
      });
    await setImmediate();
    return {
      get path() { return path; },
      get status() { return status; },
      get exited() { return exited; },
      heartbeat: async () => { heartbeat?.(); await setImmediate(); },
      stop: () => process.listeners('SIGINT')[0](),
    };
  }
  return {request, startWorker};
}
