import http from 'node:http';
export const socketPath = process.env.STARNEST_MEDIA_SOCKET || '/run/starnest-media/control.sock';
export const cameraId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const clipId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
export const categories = {
  person: 'People',
  vehicle: 'Vehicles',
  animal: 'Animals',
  'package-delivered': 'Packages delivered',
  'package-retrieved': 'Packages collected',
  doorbell: 'Doorbell rings',
  motion: 'All motion',
  sound: 'Sound',
  'dog-barking': 'Dogs barking',
  'person-talking': 'Talking',
  face: 'Faces',
  'unfamiliar-face': 'Unfamiliar faces',
  'door-open': 'Door opened',
  'door-close': 'Door closed',
  'baby-crying': 'Baby crying',
  'glass-break': 'Glass breaking',
  'smoke-alarm': 'Smoke alarm',
  'co-alarm': 'CO alarm',
};

export function normalCategories(values) {
  const result = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    if (Object.hasOwn(categories, value)) result.add(value);
    if (['animal-cat', 'animal-dog'].includes(value)) result.add('animal');
  }
  return [...result];
}

// Decoding the whole stream keeps a character that arrives in two parts intact.
export async function readJson(req, limit = 65536) {
  const fail = (status, message) => {
    throw Object.assign(Error(message), {status});
  };
  if (!(req.headers['content-type'] || '').startsWith('application/json')) fail(415, 'JSON required.');
  let text = '',
    value;
  req.setEncoding('utf8');
  for await (const chunk of req) {
    text += chunk;
    if (text.length > limit) fail(413, 'Request too large.');
  }
  try {
    value = JSON.parse(text);
  } catch {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Invalid request.');
  return value;
}

export function mediaRequest(path, method = 'GET', data, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {socketPath, path, method, headers: data === undefined ? {} : {'Content-Type': 'application/json'}},
      res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          body += chunk;
          if (body.length > 2 * 1024 * 1024) res.destroy(Error('Response too large'));
        });
        res.on('error', reject);
        res.on('end', () => {
          let result;
          try {
            result = JSON.parse(body);
          } catch {
            return reject(Error('Recording engine returned an invalid response'));
          }
          if (res.statusCode >= 400)
            return reject(
              Object.assign(Error(result.error || 'Recording engine unavailable'), {status: res.statusCode}),
            );
          resolve(result);
        });
      },
    );
    req.setTimeout(timeout, () => req.destroy(Error('Recording engine timed out')));
    req.on('error', reject);
    if (data !== undefined) req.write(JSON.stringify(data));
    req.end();
  });
}

export function validateSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Choose recording settings.');
  for (const key of ['rtspEnabled', 'recordingEnabled', 'autoOverwrite'])
    if (typeof value[key] !== 'boolean') throw Error('Choose valid recording switches.');
  if (!Number.isInteger(value.maxStorageGB) || value.maxStorageGB < 1 || value.maxStorageGB > 220)
    throw Error('Storage limit must be between 1 and 220 GB.');
  if (!Number.isInteger(value.retentionDays) || value.retentionDays < 0 || value.retentionDays > 90)
    throw Error('Maximum clip age must be 0 to 90 days; 0 keeps clips until the storage limit.');
  if (!Array.isArray(value.cameras) || value.cameras.length > 100) throw Error('Choose valid cameras.');
  const seen = new Set();
  const cameras = value.cameras.map(row => {
    if (
      !cameraId(row?.id) ||
      seen.has(row.id) ||
      typeof row.rtsp !== 'boolean' ||
      typeof row.record !== 'boolean' ||
      !['events', 'continuous'].includes(row.mode)
    )
      throw Error('Choose valid camera settings.');
    seen.add(row.id);
    if (!Array.isArray(row.categories) || row.categories.some(key => !Object.hasOwn(categories, key)))
      throw Error('Choose supported event categories.');
    const selected = [...new Set(row.categories)];
    if (row.record && row.mode === 'events' && !selected.length)
      throw Error('Choose at least one event category for event recording.');
    return {id: row.id, rtsp: row.rtsp, record: row.record, mode: row.mode, categories: selected};
  });
  return {
    rtspEnabled: value.rtspEnabled,
    recordingEnabled: value.recordingEnabled,
    autoOverwrite: value.autoOverwrite,
    maxStorageGB: value.maxStorageGB,
    retentionDays: value.retentionDays,
    cameras,
  };
}

export function byteRange(header, size) {
  if (!header) return {start: 0, end: size - 1, status: 200};
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  let end = match[1] ? (match[2] ? Number(match[2]) : size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start)
    return null;
  return {start, end: Math.min(end, size - 1), status: 206};
}
