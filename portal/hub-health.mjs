import {X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';

// Written once a minute by scripts/check-connectivity.py.
const defaultPath = '/run/starnest-connectivity/health.json';
const conditions = new Set([
  'online', 'no-interface', 'link-unavailable', 'link-down', 'no-route', 'gateway-unreachable',
  'dns-unavailable', 'google-unreachable', 'probe-unavailable', 'bridge-disabled', 'bridge-inactive',
  'bridge-unresponsive', 'bridge-status-unavailable', 'google-signin-needed', 'google-refresh-failing',
  'google-access-denied', 'google-devices-waiting',
]);
const stale = 5 * 60;

export async function hubHealth({path = process.env.STARNEST_HEALTH_PATH || defaultPath, now = Date.now()} = {}) {
  try {
    const {condition, checked, since} = JSON.parse(await readFile(path, 'utf8'));
    const age = now / 1000 - checked;
    // The clock can jump forward after a restart without a battery-backed clock.
    if (!conditions.has(condition) || !(age > -60 && age < stale)) return null;
    return {condition, since: Number.isFinite(since) ? since * 1000 : null};
  } catch { return null; /* Older hubs and a stopped monitor report nothing. */ }
}

// Devices trust the hub's authority, or the certificate itself on hubs that keep their first one.
// Behind the certificate, some hubs show another that keeps devices connected until it expires,
// because they trusted the hub before it had an authority.
export function certificateDetails(portal, trusted = portal) {
  const expiry = pem => Date.parse(new X509Certificate(pem).validTo);
  const previous = String(portal).split(/(?=-----BEGIN CERTIFICATE-----)/).filter(Boolean)[1];
  return {expires: expiry(portal), trustExpires: expiry(trusted), previousExpires: previous ? expiry(previous) : null,
    fingerprint: new X509Certificate(trusted).fingerprint256};
}

// Written by scripts/update.py. The portal restarts during an update, so the
// outcome has to come from a file.
export async function updateProgress({path = process.env.STARNEST_UPDATE_STATUS || '/run/starnest-update/status.json', now = Date.now()} = {}) {
  try {
    const {state, message, time} = JSON.parse(await readFile(path, 'utf8'));
    if (!['working', 'done', 'failed', 'current'].includes(state) || typeof message !== 'string' || now / 1000 - time > 3600) return null;
    return {state, message: message.slice(0, 400)};
  } catch { return null; }
}
