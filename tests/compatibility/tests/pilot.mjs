import {isDeepStrictEqual} from 'node:util';

// Offline preview only. No file, transport, restart or persistence API. Callers
// supply the pinned plugin's isolated connection check and a fresh mapper view.
const supported = pkg => pkg?.name === 'homebridge-nest-accfactory' && pkg.version === '1.0.0-beta.27';
const serial = value => typeof value === 'string' ? value.trim().toUpperCase() : '';
const cameraTypes = new Set(['Camera', 'Doorbell', 'FloodlightCamera']);

// Discovery alone can identify a camera before privacy or transport data arrives.
// Compare operational snapshots, keyed exactly as the plugin seeds HomeKit UUIDs.
function cameras(rows) {
  const bySerial = new Map();
  if (!Array.isArray(rows) || !rows.length) return;
  for (const row of rows) {
    const data = row?.data;
    const id = serial(data?.serialNumber);
    if (!id || data.serialNumber.toUpperCase() !== id || bySerial.has(id) || row.full !== true || !cameraTypes.has(data.type) ||
        data.online !== true || data.migrating !== false ||
        !Array.isArray(data.streaming_protocols) || !data.streaming_protocols.includes('PROTOCOL_WEBRTC') ||
        !flags.every(key => typeof data[key] === 'boolean')) return;
    bySerial.set(id, data);
  }
  return bySerial;
}

const flags = ['excluded', 'streaming_enabled', 'audio_enabled', 'has_microphone', 'has_speaker', 'has_motion_detection'];
export function compareCameras(current, candidate) {
  const before = cameras(current), after = cameras(candidate);
  if (!before || !after || before.size !== after.size) return false;
  for (const [id, data] of before) {
    const next = after.get(id);
    if (next?.type !== data.type || flags.some(key => next[key] !== data[key])) return false;
  }
  return true;
}

function overrides(config) {
  const rows = config.devices === undefined ? [] : config.devices;
  if (!Array.isArray(rows)) return;
  const ids = Array.from(rows, row => serial(row?.serialNumber));
  if (ids.includes('') || new Set(ids).size !== ids.length) return;
  return rows;
}

// Restrict the rehearsal to one existing Accfactory Google connection. A new
// Device Access installation, mixed accounts or old keyed overrides stay put.
function singleConfig(platforms) {
  if (!Array.isArray(platforms) || platforms.some(p => p?.platform === 'homebridge-google-nest-sdm')) return;
  const configs = platforms.filter(p => p?.platform === 'NestAccfactory');
  if (configs.length === 1) return configs[0];
}

export async function previewGoogleHome(input, probes) {
  const {pkg, platforms, handoff, current, useHomeGraph:requested} = input;
  if (!supported(pkg)) return {status:'unsupported'};
  const config = singleConfig(platforms);
  const account = config?.accounts?.[0];
  if (!Array.isArray(config?.accounts) || config.accounts.length !== 1 ||
      !['google','googlehome'].includes(account?.type) || account.exclude === true || account.fieldTest === true ||
      (account.useHomeGraph !== undefined && typeof account.useHomeGraph !== 'boolean') ||
      typeof account.name !== 'string' || !account.name.trim() || !overrides(config) ||
      ['nest','google','googleAuth','access_token'].some(key => Object.hasOwn(config,key)))
    return {status:'configuration'};

  // A renewal inherits its route. A first SSO connection defaults to Protobuf.
  const useHomeGraph = requested === undefined
    ? account.type === 'googlehome' && account.useHomeGraph === true : requested;

  // Keep the helper's two fields together. Never copy over a cookie, an SDM
  // client secret or a routing choice from the supplied sign-in result.
  if (typeof useHomeGraph !== 'boolean' || !handoff || typeof handoff.refreshToken !== 'string' ||
      typeof handoff.deviceId !== 'string' || Object.keys(handoff).some(k => !['refreshToken','deviceId'].includes(k)))
    return {status:'handoff'};
  const before = structuredClone(current);
  if (!cameras(before)) return {status:'inventory'};
  // Never accept an old result after a privacy change or a replacement
  // account. Compare the inputs at both asynchronous boundaries.
  const original = structuredClone(config);
  const supplied = structuredClone(handoff);
  const stillCurrent = () => supported(input.pkg) && input.useHomeGraph === requested &&
    isDeepStrictEqual(input.handoff, supplied) && isDeepStrictEqual(singleConfig(input.platforms), original) &&
    compareCameras(before, input.current);
  const candidate = structuredClone(config);
  const source = useHomeGraph ? 'HomeGraph' : 'Protobuf';
  try {
    const credentials = probes.accountCredentials('googlehome', handoff);
    const replacement = {name:account.name, type:'googlehome', ...credentials, useHomeGraph};
    candidate.accounts = [replacement];
    if (await probes.testConnection({...replacement}) !== 'success') return {status:'authorization'};
    if (!stillCurrent()) return {status:'stale'};
    const result = await probes.discover(candidate);
    if (!stillCurrent()) return {status:'stale'};
    if (result?.source !== source || !compareCameras(before, result.rows)) return {status:'inventory'};
    return {status:'matched', source, cameras:before.length};
  } catch {
    // No upstream error text or credential-bearing config in the public result.
    return {status:'unverified'};
  }
}

// A single synthetic camera on an isolated config copy. The real controller
// must still qualify HAP, HEVC and audio support. Never toggle the global mode.
export function previewModernCamera({pkg, config, current, serialNumber, enabled, apple}) {
  if (!supported(pkg) || config?.platform !== 'NestAccfactory' || typeof enabled !== 'boolean') return;
  // The plugin can probe the encoder but cannot see every Apple client.
  // These are declared OS major versions, never inferred from the hub.
  const ready = list => Array.isArray(list) && list.length > 0 &&
    [...list].every(major => Number.isInteger(major) && major >= 27);
  if (enabled && (!ready(apple?.hubs) || !ready(apple?.viewers))) return;
  const id = serial(serialNumber);
  const camera = cameras(current)?.get(id);
  if (!camera || (enabled && (camera.excluded || !camera.has_microphone))) return;
  const rows = overrides(config);
  if (!rows) return;
  const devices = structuredClone(rows);
  let row = devices.find(device => serial(device.serialNumber) === id);
  if (enabled && row?.exclude === true) return;
  if (!row) {
    row = {serialNumber:id};
    devices.push(row);
  }
  row.modernCamera = enabled;
  return devices;
}
