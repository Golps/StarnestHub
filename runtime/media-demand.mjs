import {mediaRequest, cameraId} from './media-common.mjs';
const id = process.env.MTX_PATH || process.argv[2];
if (!cameraId(id)) process.exit(1);
let closing = false;
async function tick() {
  try {
    await mediaRequest('/internal/demand/' + id, 'POST', {});
  } catch {}
}
await tick();
const timer = setInterval(tick, 3000);
async function stop() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  try {
    await mediaRequest('/internal/demand/' + id, 'DELETE');
  } catch {}
  process.exit();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
