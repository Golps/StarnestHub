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

export function certificateDetails(pem) {
  const certificate = new X509Certificate(pem);
  return {expires: certificate.validToDate?.getTime() ?? Date.parse(certificate.validTo),
    fingerprint: certificate.fingerprint256};
}
