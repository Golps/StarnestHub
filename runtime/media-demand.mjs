import {mediaRequest, cameraId} from './media-common.mjs';
import {randomBytes} from 'node:crypto';
const id = process.env.MTX_PATH || process.argv[2];
const generation = process.env.STARNEST_MTX_GENERATION;
if (!cameraId(id) || !/^[a-f0-9]{32}$/.test(generation ?? '')) process.exit(1);
const path = '/internal/demand/' + id + '/' + generation + '/' + randomBytes(16).toString('hex');

let closing = false;
let heartbeat;
function tick() {
  if (closing || heartbeat) return;
  heartbeat = mediaRequest(path, 'POST').catch(error => {
    if (error.status !== 410 || closing) return;
    // A crash can leave an external command running after MediaMTX exits.
    // The recorder already cleared this generation's leases.
    closing = true;
    clearInterval(timer);
    process.exit();
  }).finally(() => { heartbeat = undefined; });
}
const timer = setInterval(tick, 3000);
async function stop() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  try {
    await heartbeat;
    await mediaRequest(path, 'DELETE');
  } catch {}
  process.exit();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
tick();
