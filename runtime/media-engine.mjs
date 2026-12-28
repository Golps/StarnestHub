import {
  mkdir,
  readFile,
  writeFile,
  rename,
  readdir,
  stat,
  lstat,
  unlink,
  copyFile,
  rm,
  statfs,
  open,
} from 'node:fs/promises';
import {join, basename, resolve, dirname} from 'node:path';
import {spawn} from 'node:child_process';
import {constants} from 'node:fs';
import {randomBytes, X509Certificate} from 'node:crypto';
import {networkInterfaces} from 'node:os';
import {cameraId, clipId, categories, normalCategories, validateSettings} from './media-common.mjs';
export const defaults = {
  rtspEnabled: false,
  recordingEnabled: false,
  autoOverwrite: true,
  maxStorageGB: 220,
  retentionDays: 0,
  cameras: [],
};
const GB = 1000000000,
  MiB = 1024 * 1024;
const bufferBudget = 40 * MiB;
const storageReserve = 5 * GB;
const maxJobBytes = 256 * MiB;
const storageLimit = 'Storage limit reached. Recording is paused.';
const awaitingRecovery = 'A recording is awaiting recovery. Check storage and restart the recorder.';
const demandLifetime = 10_000;
const maxDemandLeases = 8;
const savedFragments = 'A clip could not be finished. Its saved pieces are removed after 7 days.';
const fragmentLifetime = 7 * 86400000;
const remuxRetryDelay = 10000;
const remuxAttempts = 3;
const extras = ['.jpg', '.preview.mp4'];
const registrationTimeout = 15000;

function cameraStatus(camera) {
  return camera && Date.now() - camera.lastSeen < registrationTimeout ? camera.status : 'waiting';
}

function eventCategories(settings, id) {
  const row = settings.cameras.find(c => c.id === id);
  return settings.recordingEnabled && row?.record && row.mode === 'events' ? row.categories : [];
}

function validClip(row, id = row?.id) {
  return (
    row?.id === id && clipId(id) && cameraId(row.cameraId) &&
    Number.isSafeInteger(row.bytes) && row.bytes > 0 &&
    Number.isFinite(row.startedAt) && row.startedAt >= 0 &&
    Number.isFinite(row.endedAt) && row.endedAt >= row.startedAt && row.endedAt <= 8.64e15
  );
}

async function optionalFile(path) {
  try {
    const info = await lstat(path);
    if (!info.isFile()) throw Error('Invalid recording file');
    return info;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// Only physical media sizes may drive automatic deletion. Old sidecars and
// replayed markers can have missing, stale or corrupt storage totals.
async function measureClip(dir, row, names) {
  const video = await lstat(join(dir, row.id + '.mp4'));
  if (!video.isFile() || video.size !== row.bytes) throw Error('Incomplete recording');
  row.storageBytes = video.size;
  row.previewAvailable = false;
  for (const suffix of extras) {
    const name = row.id + suffix;
    if (names && !names.has(name)) continue;
    const info = await optionalFile(join(dir, name));
    if (!info) continue;
    row.storageBytes += info.size;
    if (suffix === '.preview.mp4') row.previewAvailable = info.size > 0;
  }
  if (!Number.isSafeInteger(row.storageBytes)) throw Error('Invalid recording size');
  if (!Array.isArray(row.categories)) row.categories = [];
}

export function segmentTime(name) {
  const match = /^(\d{10,})-(\d{6})\.mp4$/.exec(name);
  return match ? Number(match[1]) * 1000 + Number(match[2]) / 1000 : NaN;
}

export function selectedCategories(selected, observed) {
  return normalCategories(observed).filter(value => selected.includes(value));
}

export async function atomicJSON(file, value) {
  const tmp = file + '.tmp';
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', {mode: 0o600, flush: true});
  await rename(tmp, file);
}

function localNetworks() {
  return [
    '127.0.0.1/32',
    ...Object.values(networkInterfaces())
      .flat()
      .filter(i => i.family === 'IPv4' && !i.internal && i.cidr)
      .map(i => i.cidr),
  ];
}

export function mtxConfig({
  settings,
  cameras,
  credentials,
  bufferRoot,
  port,
  nodeBinary,
  demandScript,
  tlsPort = 8322,
  tlsKey = '/etc/starnest-media/tls/key.pem',
  tlsCert = '/etc/starnest-media/tls/cert.pem',
}) {
  const paths = {},
    readers = [];
  for (const camera of cameras) {
    const row = settings.cameras.find(c => c.id === camera.id);
    if (!row) continue;
    const record = settings.recordingEnabled && row.record;
    const rtsp = settings.rtspEnabled && row.rtsp;
    if (!record && !rtsp) continue;
    if (rtsp) readers.push({action: 'read', path: camera.id});
    paths[camera.id] = {
      source: 'publisher',
      overridePublisher: false,
      record,
      recordPath: join(bufferRoot, '%path', '%s-%f'),
      recordFormat: 'fmp4',
      recordPartDuration: '200ms',
      recordMaxPartSize: '1M',
      recordSegmentDuration: '2s',
      recordDeleteAfter: '30s',
      runOnDemand: rtsp ? nodeBinary + ' ' + demandScript + ' ' + camera.id : '',
      runOnDemandStartTimeout: '30s',
      runOnDemandCloseAfter: '5s',
    };
  }
  const users = [{user: 'any', ips: ['127.0.0.1/32'], permissions: [{action: 'publish'}]}];
  if (readers.length)
    users.push({user: credentials.username, pass: credentials.password, ips: localNetworks(), permissions: readers});
  return {
    logLevel: 'error',
    logDestinations: ['stdout'],
    readTimeout: '15s',
    writeTimeout: '15s',
    writeQueueSize: 256,
    authMethod: 'internal',
    authInternalUsers: users,
    api: false,
    metrics: false,
    pprof: false,
    playback: false,
    rtsp: true,
    rtspAddress: '127.0.0.1:' + port,
    rtspEncryption: readers.length ? 'optional' : 'no',
    rtspsAddress: '0.0.0.0:' + tlsPort,
    rtspServerKey: tlsKey,
    rtspServerCert: tlsCert,
    rtspTransports: ['tcp'],
    rtmp: false,
    hls: false,
    webrtc: false,
    srt: false,
    moq: false,
    paths,
  };
}

export class MediaEngine {
  constructor({
    stateDir = '/var/lib/starnest-media',
    recordingsDir = '/var/lib/starnest-recordings',
    runDir = '/run/starnest-media',
    binary = '/opt/starnest/vendor/bin/mediamtx',
    ffmpeg = '/usr/local/bin/ffmpeg',
    nodeBinary = '/opt/homebridge/bin/node',
    demandScript = '/opt/starnest/runtime/media-demand.mjs',
    port = 8554,
    tlsPort = 8322,
    tlsKey = '/etc/starnest-media/tls/key.pem',
    tlsCert = '/etc/starnest-media/tls/cert.pem',
    test = false,
    bufferRoot,
  } = {}) {
    Object.assign(this, {
      stateDir,
      recordingsDir,
      runDir,
      binary,
      ffmpeg,
      nodeBinary,
      demandScript,
      port,
      tlsPort,
      tlsKey,
      tlsCert,
      test,
    });
    this.bufferRoot = bufferRoot || join(runDir, 'buffer');
    this.pendingRoot = join(recordingsDir, '.pending');
    this.settings = structuredClone(defaults);
    this.cameras = new Map();
    this.clips = new Map();
    this.jobs = new Map();
    this.leftovers = new Map();
    this.continuousCutoffs = new Map();
    this.admitting = new Set();
    this.eventBatches = new Map();
    this.eventEnabledAt = new Map();
    this.seen = new Map();
    this.demand = new Map();
    this.child = null;
    this.childStarted = 0;
    this.signature = '';
    this.mtxPending = Promise.resolve();
    this.problems = new Map();
    this.pauseUntil = 0;
    this.closed = false;
    this.ticking = false;
    this.pruning = false;
    this.remuxing = false;
    this.catalogDirty = false;
    this.settingsSaving = false;
    this.clipsRevision = 0;
    this.storageFull = false;
    this.availableMemory = Infinity;
    this.lastAdmission = 0;
  }

  // Each kind of problem ends by itself, so a repaired one never stays on screen.
  get error() {
    return [...this.problems.values()].at(-1) || '';
  }

  async ensureVault() {
    if (this.test || process.env.STARNEST_RECORDINGS_ENCRYPTED !== '1') return;
    const [volume, parent] = await Promise.all([stat(this.recordingsDir), stat(dirname(this.recordingsDir))]);
    if (volume.dev === parent.dev) throw Error('Encrypted recording storage is not mounted.');
  }

  async init() {
    await this.ensureVault();
    let missingSettings = false;
    for (const dir of [this.stateDir, this.recordingsDir, this.runDir, this.bufferRoot, this.pendingRoot])
      await mkdir(dir, {recursive: true, mode: 0o700});
    try {
      const saved = JSON.parse(await readFile(join(this.stateDir, 'settings.json'), 'utf8'));
      this.settings = validateSettings(saved);
      // Older settings have no known cutoff. If the private metadata is
      // present but invalid, do not admit pre-start revisions for that key.
      const fallback = Object.hasOwn(saved, 'eventEnabledAt') ? Date.now() : 0;
      for (const {id} of this.settings.cameras) {
        for (const category of eventCategories(this.settings, id)) {
          const key = id + ':' + category;
          const value = saved.eventEnabledAt?.[key];
          this.eventEnabledAt.set(key, Number.isSafeInteger(value) && value >= 0 ? value : fallback);
        }
      }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      missingSettings = true;
    }
    if (!this.test && process.env.STARNEST_RECORDINGS_ENCRYPTED !== '1' && this.settings.recordingEnabled) {
      this.settings.recordingEnabled = false;
      this.problems.set('vault', 'Recording paused: encrypted storage is not available.');
    }
    try {
      this.credentials = JSON.parse(await readFile(join(this.stateDir, 'rtsp-auth.json'), 'utf8'));
      if (typeof this.credentials.password !== 'string' || this.credentials.password.length < 24)
        throw Error('Invalid RTSP authentication state');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      this.credentials = {username: 'starnest', password: randomBytes(24).toString('base64url')};
      await atomicJSON(join(this.stateDir, 'rtsp-auth.json'), this.credentials);
    }
    try {
      for (const row of JSON.parse(await readFile(join(this.stateDir, 'cameras.json'), 'utf8')))
        if (cameraId(row.id)) this.cameras.set(row.id, {...row, lastSeen: 0, online: false, status: 'waiting'});
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    const files = await readdir(this.recordingsDir);
    const names = new Set(files);
    const indexes = files.filter(file => /^[a-f0-9]{32}\.json$/.test(file));
    const readIndex = async file => {
      const id = file.slice(0, 32);
      const video = join(this.recordingsDir, id + '.mp4');
      try {
        const row = JSON.parse(await readFile(join(this.recordingsDir, file), 'utf8'));
        if (!validClip(row, id)) return;
        await measureClip(this.recordingsDir, row, names);
        return row;
      } catch (error) {
        if (error.code === 'ENOENT' && error.path === video) await this.deleteFiles(id);
      }
    };
    // Limit concurrent reads on small hubs and retain directory order for ties.
    for (let i = 0; i < indexes.length; i += 8) {
      const batch = await Promise.all(indexes.slice(i, i + 8).map(readIndex));
      for (const row of batch) if (row) this.clips.set(row.id, row);
    }
    // The vault can outlast the separate settings file. Never grant permission
    // to erase existing clips or pending captures from installation defaults.
    const pending = await readdir(this.pendingRoot);
    if (missingSettings && (files.some(name => /^[a-f0-9]{32}\.mp4$/.test(name)) || pending.some(clipId)))
      this.settings.autoOverwrite = false;
    // Replay only fully prepared recordings. Failed publication is recoverable
    // even if the process exited after moving the video but before its index.
    for (const id of pending) {
      if (!clipId(id)) continue;
      const dir = join(this.pendingRoot, id);
      if (!(await lstat(dir)).isDirectory()) continue;
      const marker = join(dir, 'ready.json');
      if (!this.clips.has(id) && (await this.resumeJob(dir, id))) continue;
      if (this.clips.has(id)) {
        // A completed publication moved its original out of the staging area.
        // A second original with this ID needs manual recovery.
        if ((await readdir(dir)).includes('output.mp4')) {
          this.problems.set('recovery', awaitingRecovery);
          continue;
        }
      } else {
        try {
          const row = JSON.parse(await readFile(marker, 'utf8'));
          if (!validClip(row, id)) throw Error('Invalid marker');
          await this.publishClip(dir, row);
        } catch (error) {
          // An unfinished marker can leave a completed original behind. Keep it
          // for inspection without publishing an unverified video.
          const files = await readdir(dir, {withFileTypes: true});
          if (error.code !== 'ENOENT' || error.path !== marker ||
              files.some(file => file.isFile() && file.name === 'output.mp4')) {
            this.problems.set('recovery', awaitingRecovery);
            continue;
          }
          const {parts, bytes} = await this.savedParts(dir);
          if (parts.length) {
            this.keepLeftover({id, parts, bytes});
            continue;
          }
        }
      }
      await rm(dir, {recursive: true, force: true});
    }
    // Older orphaned media has no trusted index. Preserve it for manual recovery.
    for (const name of names) {
      const match = /^([a-f0-9]{32})\.mp4$/.exec(name);
      if (match && !this.clips.has(match[1])) {
        this.problems.set('recovery', 'Unindexed recordings found. Ask the hub administrator to check storage.');
        break;
      }
    }
    this.timer = setInterval(() => void this.tick(), 1000);
    this.timer.unref();
    return this;
  }

  cameraRows() {
    return [...this.cameras.values()].map(camera => ({
      id: camera.id,
      name: camera.name,
      model: camera.model,
      online: camera.online,
      available: Date.now() - camera.lastSeen < registrationTimeout,
      status: cameraStatus(camera),
      categories: [...(camera.categories || [])],
    }));
  }

  // Published metadata is immutable. Publication and deletion advance the
  // revision, while startup loads the existing rows without publishing them.
  #library;
  #clipIndex() {
    const revision = this.clipsRevision, count = this.clips.size;
    if (this.#library?.revision !== revision || this.#library.count !== count) this.#library = {revision, count};
    return this.#library;
  }

  #clipStorage() {
    const index = this.#clipIndex();
    if (index.storage) return index.storage;
    let bytes = 0, earliestEnd = Infinity;
    for (const clip of this.clips.values()) {
      bytes += clip.storageBytes || clip.bytes;
      if (clip.endedAt < earliestEnd) earliestEnd = clip.endedAt;
    }
    index.storage = {bytes, earliestEnd};
    return index.storage;
  }

  clipBytes() {
    return this.#clipStorage().bytes;
  }

  jobBytes() {
    return [...this.jobs.values(), ...this.leftovers.values()].reduce((n, row) => n + row.bytes, 0);
  }

  async status() {
    await this.ensureVault();
    const fs = await statfs(this.recordingsDir);
    return {
      settings: this.settings,
      cameras: this.cameraRows(),
      categories,
      engine: {running: !!this.child, error: this.error, paused: Date.now() < this.pauseUntil || this.storageFull},
      storage: {
        encryptedAtRest: process.env.STARNEST_RECORDINGS_ENCRYPTED === '1',
        usedBytes: this.clipBytes(),
        freeBytes: fs.bavail * fs.bsize,
        limitBytes: this.settings.maxStorageGB * GB,
        reservedBytes: storageReserve,
        clips: this.clips.size,
      },
      rtspPort: this.tlsPort,
      rtspScheme: 'rtsps',
      rtspHost: 'starnest.local',
    };
  }

  async certificate() {
    const pem = await readFile(this.tlsCert, 'utf8');
    const cert = new X509Certificate(pem);
    return {pem, fingerprint: cert.fingerprint256, expires: cert.validTo};
  }

  async configure(value) {
    if (this.settingsSaving) throw Object.assign(Error('Settings are already being saved'), {status: 409});
    this.settingsSaving = true;
    try {
      await this.ensureVault();
      const next = validateSettings(value);
      if (next.rtspEnabled && !this.test) {
        await this.certificate();
        await readFile(this.tlsKey);
      }
      if (next.recordingEnabled && !this.test && process.env.STARNEST_RECORDINGS_ENCRYPTED !== '1')
        throw Error('Set up encrypted recording storage before enabling recording.');
      for (const row of next.cameras) if (!this.cameras.has(row.id)) throw Error('Refresh and choose a known camera.');
      const fs = await statfs(this.bufferRoot);
      if (next.recordingEnabled && !this.test && Number(fs.type) !== 0x01021994)
        throw Error('Memory-backed recording buffer is unavailable.');
      // A rejected IPC request can arrive again after recording is re-enabled.
      // Remember when each current category became eligible for retries.
      const enabled = new Map();
      const newlyEnabled = [];
      for (const row of next.cameras) {
        if (!next.recordingEnabled || !row.record || row.mode !== 'events') continue;
        const prior = eventCategories(this.settings, row.id);
        for (const key of row.categories) {
          const id = row.id + ':' + key;
          if (prior.includes(key)) enabled.set(id, this.eventEnabledAt.get(id) ?? 0);
          else newlyEnabled.push(id);
        }
      }
      const savePolicy = () => atomicJSON(join(this.stateDir, 'settings.json'),
        {...next, eventEnabledAt: Object.fromEntries(enabled)});
      // Missing cutoffs in this private map use startup time if the recorder
      // restarts before the new permissions can be fully checkpointed.
      await savePolicy();
      const cutoff = Date.now();
      for (const id of newlyEnabled) enabled.set(id, cutoff);
      this.eventEnabledAt = enabled;
      this.settings = next;
      for (const id of this.continuousCutoffs.keys())
        if (!next.recordingEnabled || !next.cameras.some(row => row.id === id && row.record && row.mode === 'continuous'))
          this.continuousCutoffs.delete(id);
      this.problems.delete('vault');
      // A delayed batch can only lose permissions. Turning recording back on
      // must not turn a request queued before the opt-out into a new clip.
      for (const [id, queue] of this.eventBatches) {
        const allowed = eventCategories(next, id);
        for (const pending of queue.pending)
          for (const key of pending) if (!allowed.includes(key)) pending.delete(key);
      }
      for (const job of [...this.jobs.values(), ...this.admitting]) {
        if (job.finalizing || job.retiredAt !== undefined) continue;
        const row = next.cameras.find(c => c.id === job.cameraId);
        if (next.recordingEnabled && row?.record && row.mode === job.mode &&
            job.categories.every(key => row.categories.includes(key))) continue;
        // Keep completed parts, but a later opt-in must never revive this job.
        job.retiredAt = cutoff;
        job.endAt = Math.min(job.endAt, cutoff);
      }
      for (const id of this.demand.keys())
        if (!next.rtspEnabled || !next.cameras.some(c => c.id === id && c.rtsp)) this.demand.delete(id);
      // An active tick can skip a second tick, and catalog I/O can fail before
      // it reaches MediaMTX. Reconcile any live reader permissions directly.
      if (this.child || this.ticking) await this.restartMTX();
      try {
        if (newlyEnabled.length) await savePolicy();
        this.problems.delete('policy');
      } catch {
        // Settings already committed. Startup will ignore older revisions
        // for categories whose activation timestamp could not be written.
        this.problems.set('policy', 'Settings saved. A recorder restart may skip earlier event updates.');
      }
      await this.tick();
      return await this.status();
    } finally {
      this.settingsSaving = false;
    }
  }

  register(id, row) {
    if (
      !cameraId(id) ||
      typeof row.name !== 'string' ||
      typeof row.model !== 'string' ||
      typeof row.online !== 'boolean' ||
      (row.canStart !== undefined && typeof row.canStart !== 'boolean') ||
      !['idle', 'streaming'].includes(row.status)
    )
      throw Error('Invalid camera registration');
    const old = this.cameras.get(id);
    const camera = {
      id,
      name: row.name.slice(0, 160),
      model: row.model.slice(0, 160),
      online: row.online,
      status: row.status,
      lastSeen: Date.now(),
      categories: old?.categories || [],
    };
    if (!old || old.name !== camera.name || old.model !== camera.model) this.catalogDirty = true;
    this.cameras.set(id, camera);
    const chosen = this.settings.cameras.find(r => r.id === id);
    let wanted =
      Date.now() >= this.pauseUntil &&
      !!this.child &&
      !!chosen &&
      ((this.settings.recordingEnabled && chosen.record && !this.storageFull) ||
        (this.settings.rtspEnabled && chosen.rtsp && !!this.activeDemand(id)));
    if (wanted && row.status !== 'streaming') {
      // Only a camera able to start may consume the shared slot. Older helpers report online alone.
      if (!row.online || row.canStart === false) wanted = false;
      else if (this.availableMemory < 50 * MiB || Date.now() - this.lastAdmission < 2000) {
        wanted = false;
        camera.status = 'capacity';
      } else this.lastAdmission = Date.now();
    }
    return {wanted, rtspPort: this.port};
  }

  activeDemand(id) {
    const leases = this.demand.get(id);
    if (!leases) return;
    const now = performance.now();
    for (const [owner, expiry] of leases) if (expiry <= now) leases.delete(owner);
    if (!leases.size) {
      this.demand.delete(id);
      return;
    }
    return leases;
  }

  renewDemand(id, generation, owner) {
    if (!this.child || generation !== this.demandGeneration || !this.settings.rtspEnabled ||
        !this.settings.cameras.some(camera => camera.id === id && camera.rtsp)) return false;
    const leases = this.activeDemand(id) ?? new Map();
    if (!leases.has(owner) && leases.size >= maxDemandLeases) return false;
    leases.set(owner, performance.now() + demandLifetime);
    this.demand.set(id, leases);
    return true;
  }

  releaseDemand(id, generation, owner) {
    if (generation !== this.demandGeneration) return;
    const leases = this.activeDemand(id);
    if (leases?.delete(owner) && !leases.size) this.demand.delete(id);
  }

  clearDemand() {
    this.demandGeneration = undefined;
    this.demand.clear();
  }

  async events(id, events) {
    if (!this.cameras.has(id) || !Array.isArray(events) || events.length > 100) throw Error('Invalid event data');
    // An IPC timeout does not cancel disk I/O. A retry or reclassification must
    // see the result of the previous admission, without blocking other cameras.
    const queue = this.eventBatches.get(id) || {tail: Promise.resolve(), pending: new Set()};
    // One active request and one retry. CameraMedia keeps later revisions
    // for retry so blocked disk I/O cannot build an unbounded queue.
    if (queue.pending.size >= 2) throw Object.assign(Error('Camera event processing is busy'), {status: 409});
    const allowed = new Set(eventCategories(this.settings, id));
    queue.pending.add(allowed);
    const batch = queue.tail.then(() => this.recordEvents(id, events, allowed));
    queue.tail = batch.catch(() => {});
    this.eventBatches.set(id, queue);
    try {
      await batch;
    } finally {
      queue.pending.delete(allowed);
      if (!queue.pending.size) this.eventBatches.delete(id);
    }
  }

  async recordEvents(id, events, allowed) {
    const camera = this.cameras.get(id);
    const now = Date.now();
    // Upstream history is newest first. Start with the oldest press so a
    // later detection can extend the job without losing its pre-roll.
    const ordered = events
      .filter(event => cameraId(event?.id) && Number.isFinite(event.start) && Number.isFinite(event.end))
      .sort((a, b) => a.start - b.start);
    for (const event of ordered) {
      if (this.closed) return;
      const chosen = this.settings.cameras.find(c => c.id === id);
      const observed = normalCategories(event.categories);
      for (const type of observed)
        if (!camera.categories.includes(type)) {
          camera.categories.push(type);
          this.catalogDirty = true;
        }
      if (
        this.storageFull ||
        !this.settings.recordingEnabled ||
        !chosen?.record ||
        chosen.mode !== 'events' ||
        now < this.pauseUntil
      )
        continue;
      const selected = selectedCategories(chosen.categories, observed).filter(key =>
        allowed.has(key) && (event.firstAttempt === undefined ||
          event.firstAttempt > (this.eventEnabledAt.get(id + ':' + key) ?? 0)));
      if (!selected.length || event.end < now - 30000 || event.start > now + 5000) continue;
      const key = id + ':' + event.id + ':' + event.start + ':' + [...selected].sort().join(',');
      const previous = this.seen.get(key);
      if (previous && previous.end >= event.end) continue;
      const job = [...this.jobs.values()].find(
        j =>
          j.cameraId === id &&
          j.mode === 'events' &&
          !j.finalizeAttempts && !j.sealed &&
          j.retiredAt === undefined &&
          event.end >= j.startAt &&
          event.start <= j.endAt + 1000 &&
          now - j.createdAt < 120000,
      );
      const startAt = Math.max(event.start - 8000, now - 30000);
      const receipt = {end: event.end, at: now};
      this.seen.set(key, receipt);
      if (job) {
        job.startAt = Math.min(job.startAt, startAt);
        job.eventAt = Math.min(job.eventAt, event.start);
        job.endAt = Math.min(job.createdAt + 120000, Math.max(job.endAt, Math.min(event.end, now) + 8000));
        job.categories = [...new Set([...job.categories, ...selected])];
      } else {
        let created;
        try {
          created = await this.createJob(id, {
            mode: 'events', startAt, endAt: Math.min(event.end, now) + 8000,
            categories: selected, eventAt: event.start,
          });
        } finally {
          // Failed storage I/O must not cause a retry to look like a duplicate.
          if (!created && this.seen.get(key) === receipt) this.seen.delete(key);
        }
      }
    }
  }

  // Fragments keep their capture time in their names. A segment normally lasts
  // until the next one starts, but a gap must not stretch it.
  async savedParts(dir) {
    const parts = [];
    let bytes = 0;
    for (const file of (await readdir(dir)).sort()) {
      const at = segmentTime(file);
      const info = Number.isFinite(at) && (await lstat(join(dir, file)));
      if (!info || !info.isFile() || !info.size) continue;
      if (parts.length) parts.at(-1).end = Math.min(parts.at(-1).end, at);
      parts.push({file, at, end: at + 4000});
      bytes += info.size;
    }
    return {parts, bytes};
  }

  // What a restart needs to finish this clip from its saved fragments.
  async saveJob(job) {
    const row = {cameraId: job.cameraId, mode: job.mode, startAt: job.startAt, categories: job.categories, eventAt: job.eventAt};
    const signature = JSON.stringify(row);
    if (job.saved === signature) return;
    await atomicJSON(join(this.pendingRoot, job.id, 'job.json'), row);
    job.saved = signature;
  }

  async resumeJob(dir, id) {
    let row;
    try {
      await lstat(join(dir, 'ready.json'));
      return false; // The clip is complete and only needs publishing.
    } catch (error) {
      if (error.code !== 'ENOENT') return false;
    }
    try {
      row = JSON.parse(await readFile(join(dir, 'job.json'), 'utf8'));
    } catch {
      return false;
    }
    if (!cameraId(row?.cameraId) || !['events', 'continuous'].includes(row.mode) ||
        !Number.isFinite(row.startAt) || !Array.isArray(row.categories)) return false;
    const {parts, bytes} = await this.savedParts(dir);
    if (!parts.length) return false;
    // The capture is over. Assemble what was saved without extending it.
    this.jobs.set(id, {
      id, cameraId: row.cameraId, mode: row.mode, startAt: row.startAt, endAt: parts.at(-1).end,
      categories: normalCategories(row.categories), eventAt: row.eventAt, createdAt: Date.now(),
      parts, names: new Set(parts.map(part => part.file)), bytes, sealed: true,
    });
    return true;
  }

  keepLeftover({id, parts, bytes}) {
    this.leftovers.set(id, {bytes, expires: parts.at(-1).at + fragmentLifetime});
    this.problems.set('fragments', savedFragments);
  }

  async expireLeftovers() {
    for (const [id, row] of this.leftovers) {
      if (Date.now() < row.expires) continue;
      await rm(join(this.pendingRoot, id), {recursive: true, force: true});
      this.leftovers.delete(id);
    }
    if (!this.leftovers.size) this.problems.delete('fragments');
  }

  async createJob(id, {mode, startAt, endAt, categories: labels, eventAt}) {
    if (this.jobs.size + this.admitting.size >= 24) return;
    const job = {
      id: randomBytes(16).toString('hex'),
      cameraId: id,
      mode,
      startAt,
      endAt,
      categories: labels,
      createdAt: Date.now(),
      eventAt,
      parts: [],
      names: new Set(),
      bytes: 0,
    };
    const eligible = () => !this.closed && job.retiredAt === undefined && Date.now() >= this.pauseUntil &&
      !this.storageFull && this.settings.recordingEnabled &&
      this.settings.cameras.some(c => c.id === id && c.record && c.mode === mode);
    if (!eligible()) return;
    // Reserve a slot across disk I/O. A permissions change can retire this job
    // before it starts, whereas an unrelated storage edit must not drop it.
    this.admitting.add(job);
    try {
      await this.ensureVault();
      const fs = await statfs(this.recordingsDir);
      if (!eligible()) return;
      if ((!this.settings.autoOverwrite && this.clipBytes() >= this.settings.maxStorageGB * GB) ||
          fs.bavail * fs.bsize < storageReserve) {
        this.problems.set('storage', storageLimit);
        return;
      }
      await mkdir(join(this.pendingRoot, job.id), {mode: 0o700});
      if (!eligible()) {
        await this.discard(job);
        return;
      }
      try {
        await this.saveJob(job);
      } catch (error) {
        await this.discard(job).catch(() => {});
        throw error;
      }
      if (!eligible()) {
        await this.discard(job);
        return;
      }
      this.jobs.set(job.id, job);
      return job;
    } finally {
      this.admitting.delete(job);
    }
  }

  async segments(id) {
    const dir = join(this.bufferRoot, id);
    let files;
    try {
      files = await readdir(dir);
    } catch {
      return [];
    }
    const rows = [];
    for (const file of files) {
      const at = segmentTime(file);
      if (!Number.isFinite(at)) continue;
      try {
        const info = await lstat(join(dir, file));
        if (info.isFile() && !info.isSymbolicLink())
          rows.push({file, at, bytes: info.size, modified: info.mtimeMs, path: join(dir, file)});
      } catch {}
    }
    rows.sort((a, b) => a.at - b.at);
    return rows.map((r, i) => ({
      ...r,
      end: rows[i + 1]?.at || r.at + 4000,
      closed: i < rows.length - 1 || (cameraStatus(this.cameras.get(id)) !== 'streaming' && Date.now() - r.modified > 3000),
    }));
  }

  async collect(job, segments) {
    await this.ensureVault();
    if (job.finalizeAttempts || job.sealed) return;
    // A later detection can add an activity or more pre-roll. Failing to note
    // that must not stop the capture itself.
    await this.saveJob(job).catch(() => {});
    for (const segment of segments) {
      if (!segment.closed || segment.end <= job.startAt || segment.at >= job.endAt || job.names.has(segment.file))
        continue;
      const fs = await statfs(this.recordingsDir);
      if (job.retiredAt !== undefined && segment.end > job.retiredAt) continue;
      const total = this.clipBytes() + this.jobBytes();
      const full = fs.bavail * fs.bsize < storageReserve + segment.bytes ||
        total + segment.bytes > this.settings.maxStorageGB * GB;
      if (full || job.bytes + segment.bytes > maxJobBytes) {
        await this.seal(job, full);
        return;
      }
      const target = join(this.pendingRoot, job.id, segment.file);
      const temporary = target + '.copying';
      try {
        await copyFile(segment.path, temporary);
        if (job.retiredAt !== undefined && segment.end > job.retiredAt) {
          await unlink(temporary);
          continue;
        }
        await rename(temporary, target);
        if (job.retiredAt !== undefined && segment.end > job.retiredAt) {
          await unlink(target);
          continue;
        }
        job.names.add(segment.file);
        job.parts.push({file: segment.file, at: segment.at, end: segment.end});
        job.bytes += segment.bytes;
      } catch (e) {
        await rm(temporary, {force: true}).catch(() => {});
        if (e.code === 'ENOSPC' || e.code === 'EDQUOT') {
          await this.seal(job, true);
          return;
        }
        if (e.code !== 'ENOENT') throw e;
      }
    }
  }

  async seal(job, full) {
    if (full) {
      this.storageFull = true;
      this.problems.set('storage', storageLimit);
    }
    if (!job.parts.length) return this.discard(job);
    // Save the authorized prefix once. A later event revision or continuous
    // capture must not extend this clip or copy the same fragments again.
    job.sealed = job.limited = true;
    job.endAt = job.parts.reduce((end, part) => Math.max(end, part.end), 0);
    if (job.mode === 'continuous')
      this.continuousCutoffs.set(job.cameraId, Math.max(this.continuousCutoffs.get(job.cameraId) ?? 0, job.endAt));
  }

  async discard(job) {
    await this.ensureVault();
    this.jobs.delete(job.id);
    await rm(join(this.pendingRoot, job.id), {recursive: true, force: true});
  }

  async publishClip(dir, row) {
    await this.ensureVault();
    if (!validClip(row)) throw Error('Invalid recording');
    for (const suffix of ['.mp4', ...extras]) {
      const source = join(dir, 'output' + suffix);
      const info = await optionalFile(source);
      if (!info) continue; // Optional, or already moved before an interruption.
      if (suffix === '.mp4' && info.size !== row.bytes) throw Error('Incomplete recording');
      const target = join(this.recordingsDir, row.id + suffix);
      if (await optionalFile(target)) throw Error('Conflicting recording');
      await rename(source, target);
    }
    await measureClip(this.recordingsDir, row);
    await atomicJSON(join(this.recordingsDir, row.id + '.json'), row);
    this.clips.set(row.id, row);
    this.clipsRevision++;
  }

  async finalize(job) {
    try {
      await this.ensureVault();
    } catch {
      this.problems.set('clip', 'Encrypted recording storage is not mounted.');
      return;
    }
    if (this.closed || job.finalizing || this.remuxing || Date.now() < (job.retryAt ?? 0)) return;
    job.finalizing = true;
    this.remuxing = true;
    const dir = join(this.pendingRoot, job.id);
    const working = join(dir, 'working.mp4');
    let complete = false;
    job.finalizeAttempts = (job.finalizeAttempts ?? 0) + 1;
    try {
      if (job.sealed) {
        const fs = await statfs(this.recordingsDir);
        // Stream copy needs temporary space for another copy of the media,
        // plus room for container metadata. Leave the physical reserve free.
        if (fs.bavail * fs.bsize < storageReserve + job.bytes + MiB) {
          job.finalizeAttempts--;
          job.retryAt = Date.now() + remuxRetryDelay;
          this.problems.set('clip', 'Saved recording fragments are waiting for space to assemble the clip.');
          return;
        }
      }
      if (!job.parts.length) {
        this.problems.set('clip', 'An event arrived without buffered video; no empty clip was saved.');
        await this.discard(job);
        return;
      }
      job.parts.sort((a, b) => a.at - b.at);
      try {
        await this.checkParts(dir, job.parts);
      } catch (error) {
        if (job.finalizeAttempts < remuxAttempts || job.parts.length === 1) throw error;
        // A fragment that is still damaged on the last attempt must not hold
        // back the rest of the clip. Leave out only what cannot be read.
        const readable = [];
        for (const part of job.parts) {
          try {
            // FFmpeg ignores a cut-off end unless something follows it.
            await this.checkParts(dir, [part, part]);
            readable.push(part);
          } catch {}
        }
        if (!readable.length || readable.length === job.parts.length) throw error;
        await this.checkParts(dir, readable);
        job.parts = readable;
      }
      const output = join(dir, 'output.mp4');
      await this.ffmpegRun([
        '-hide_banner',
        '-loglevel',
        'error',
        '-abort_on',
        'empty_output',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        join(dir, 'parts.txt'),
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        '-y',
        working,
      ]);
      const info = await stat(working);
      if (!info.size) throw Error('Empty clip');
      await rename(working, output);
      complete = true;
      const row = {
        id: job.id,
        cameraId: job.cameraId,
        name: this.cameras.get(job.cameraId)?.name || 'Camera',
        startedAt: job.parts[0].at,
        endedAt: job.parts.at(-1).end,
        categories: job.categories,
        mode: job.mode,
        bytes: info.size,
        partialPreRoll: job.parts[0].at > job.startAt + 2000,
        eventOffsetSeconds: Number.isFinite(job.eventAt) ? Math.max(0, (job.eventAt - job.parts[0].at) / 1000) : 0,
      };
      // The original is complete. Recovery must not depend on optional FFmpeg
      // work finishing before a shutdown. Promote only finished derivatives.
      await atomicJSON(join(dir, 'ready.json'), row);
      // Use the available scratch space for the original when capture was limited.
      if (!job.limited) {
        try {
          await this.ffmpegRun([
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            String(Math.max(0, Math.min((row.endedAt - row.startedAt) / 1000 - 1, row.eventOffsetSeconds + 1))),
            '-i',
            output,
            '-frames:v',
            '1',
            '-vf',
            'scale=480:-2',
            '-q:v',
            '4',
            '-y',
            join(dir, 'working.jpg'),
          ]);
          await rename(join(dir, 'working.jpg'), join(dir, 'output.jpg'));
        } catch {}
        const previewStart = Math.max(0, Math.min((row.endedAt - row.startedAt) / 1000 - 1, row.eventOffsetSeconds));
        try {
          await this.ffmpegRun([
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            String(previewStart),
            '-i',
            output,
            '-t',
            '8',
            '-vf',
            'fps=6,scale=320:-2',
            '-an',
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-crf',
            '30',
            '-movflags',
            '+faststart',
            '-y',
            join(dir, 'working.preview.mp4'),
          ]);
          await rename(join(dir, 'working.preview.mp4'), join(dir, 'output.preview.mp4'));
        } catch {}
      }
      await this.publishClip(dir, row);
      this.problems.delete('clip');
      await this.discard(job);
    } catch {
      if (complete) {
        this.jobs.delete(job.id);
        this.problems.set('recovery', awaitingRecovery);
      } else if (job.parts.length) {
        await rm(working, {force: true}).catch(() => {});
        if (job.finalizeAttempts < remuxAttempts) {
          job.retryAt = Date.now() + remuxRetryDelay;
          this.problems.set('clip', 'A clip could not be finalized. Its saved fragments will be retried.');
        } else {
          this.jobs.delete(job.id);
          this.problems.delete('clip');
          this.keepLeftover(job);
        }
      }
    } finally {
      job.finalizing = false;
      this.remuxing = false;
    }
  }

  // FFmpeg can report success after a demux error, leaving only a playable
  // prefix. Read every part strictly before joining them. The null output has no
  // timestamp rules, so a late burst of frames is not mistaken for damage.
  async checkParts(dir, parts) {
    const list = join(dir, 'parts.txt');
    await writeFile(list, parts.map(part => "file '" + part.file + "'").join('\n') + '\n', {mode: 0o600});
    await this.ffmpegRun(['-hide_banner', '-loglevel', 'error', '-xerror', '-abort_on', 'empty_output',
      '-f', 'concat', '-safe', '1', '-i', list, '-c', 'copy', '-f', 'null', '/dev/null']);
  }

  ffmpegRun(args) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.ffmpeg, args, {stdio: 'ignore'});
      const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
      child.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', code => {
        clearTimeout(timer);
        code === 0 ? resolve() : reject(Error('Video processing failed'));
      });
    });
  }

  #ownerDeletes = 0;

  async prune() {
    await this.ensureVault();
    if (this.pruning) return;
    this.pruning = true;
    try {
      // A manual deletion can free enough space by itself. Its revision is
      // committed only after all files are removed, so track work in flight too.
      const settings = this.settings;
      let revision = this.clipsRevision;
      const current = () => !this.closed && !this.remuxing && this.#ownerDeletes === 0 && this.clipsRevision === revision &&
        this.settings === settings && settings.autoOverwrite;
      if (!current() || !this.clips.size) return;
      const fs = await statfs(this.recordingsDir);
      if (!current()) return;
      let free = fs.bavail * fs.bsize;
      const {bytes, earliestEnd} = this.#clipStorage();
      let total = bytes + this.jobBytes();
      if (!Number.isSafeInteger(total) || total < 0 || !Number.isFinite(free) || free < 0)
        throw Error('Invalid storage accounting');
      const keep = end =>
        !(settings.retentionDays > 0 && end <= Date.now() - settings.retentionDays * 86400000) &&
        total < settings.maxStorageGB * GB - maxJobBytes && free > storageReserve + maxJobBytes;
      // Most ticks have nothing to evict. Sort only when a limit can apply,
      // preserving the original oldest-first tie order for actual deletion.
      if (keep(earliestEnd)) return;
      const rows = [...this.clips.values()].sort((a, b) => a.startedAt - b.startedAt);
      for (const row of rows) {
        if (keep(row.endedAt)) break;
        await this.ensureVault();
        if (!current()) break;
        await this.#eraseClip(row.id);
        // A concurrent owner deletion or publication invalidates this snapshot.
        revision++;
        if (!current()) break;
        total -= row.storageBytes || row.bytes;
        free += row.storageBytes || row.bytes;
      }
    } finally {
      this.pruning = false;
    }
  }

  // The index goes after the video, so an interrupted deletion is finished at the next start.
  async deleteFiles(id) {
    for (const suffix of ['.mp4', ...extras, '.json'])
      await rm(join(this.recordingsDir, id + suffix), {force: true});
  }

  async removeClip(id) {
    this.#ownerDeletes++;
    try {
      await this.ensureVault();
      return await this.#eraseClip(id);
    } finally {
      this.#ownerDeletes--;
    }
  }

  async #eraseClip(id) {
    if (!clipId(id) || !this.clips.has(id)) throw Object.assign(Error('Clip not found'), {status: 404});
    const row = this.clips.get(id);
    await this.deleteFiles(id);
    this.clips.delete(id);
    this.clipsRevision++;
    this.problems.delete('storage');
    return row;
  }

  list({camera, category, cursor, from, until, limit = 30} = {}) {
    if ([from, until].some(time => time !== undefined && !Number.isSafeInteger(time)))
      throw Error('Invalid day filter');
    if (camera && !cameraId(camera)) throw Error('Invalid camera filter');
    const selected = Array.isArray(category) ? category : category ? [category] : [];
    if (selected.length > 20 || selected.some(key => !Object.hasOwn(categories, key) && key !== 'continuous'))
      throw Error('Invalid category filter');
    // Keep only the latest view, shared across pages and refreshes. Filter
    // before sorting so browsing a single day stays cheap on the first read.
    const index = this.#clipIndex();
    const filter = JSON.stringify([camera, selected, from, until]);
    if (index.filter !== filter) {
      const rows = [...this.clips.values()].filter(
        c =>
          (!camera || c.cameraId === camera) &&
          !(c.startedAt < from) &&
          !(c.startedAt >= until) &&
          (!selected.length ||
            selected.some(key => (key === 'continuous' ? c.mode === 'continuous' : c.categories.includes(key)))),
      );
      rows.sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));
      index.rows = rows;
      index.filter = filter;
    }
    const start = cursor ? index.rows.indexOf(this.clips.get(cursor)) + 1 : 0;
    if (cursor && !start) return {clips: [], nextCursor: null, revision: this.clipsRevision};
    const page = index.rows.slice(start, start + Math.min(limit, 50));
    const nextCursor = start + page.length < index.rows.length ? page.at(-1)?.id ?? null : null;
    return {clips: page, nextCursor, revision: this.clipsRevision};
  }

  async openClip(id, preview = false) {
    await this.ensureVault();
    if (!clipId(id) || !this.clips.has(id)) throw Object.assign(Error('Clip not found'), {status: 404});
    const path = join(this.recordingsDir, id + (preview ? '.preview.mp4' : '.mp4'));
    const entry = await lstat(path);
    if (!entry.isFile() || entry.isSymbolicLink()) throw Error('Invalid clip');
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    return {handle, size: entry.size};
  }

  restartMTX() {
    // A settings save and the maintenance timer must never launch two servers.
    const update = this.mtxPending.then(() => this.applyMTX());
    this.mtxPending = update.catch(() => {
      this.problems.set('engine', 'The streaming engine could not apply the settings. It will retry.');
    });
    return update;
  }

  async stopMTX() {
    this.clearDemand();
    if (this.child) {
      const child = this.child;
      this.child = null;
      child.kill('SIGINT');
      await new Promise(resolve => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  async applyMTX() {
    if (this.closed || Date.now() < this.pauseUntil) {
      this.signature = '';
      return this.stopMTX();
    }
    const settings = this.settings;
    let config;
    try {
      config = mtxConfig({
        settings,
        cameras: this.cameraRows(),
        credentials: this.credentials,
        bufferRoot: this.bufferRoot,
        port: this.port,
        nodeBinary: this.nodeBinary,
        demandScript: this.demandScript,
        tlsPort: this.tlsPort,
        tlsKey: this.tlsKey,
        tlsCert: this.tlsCert,
      });
    } catch (error) {
      // Never retain previous read permissions when policy generation fails.
      await this.stopMTX();
      throw error;
    }
    const signature = JSON.stringify(config);
    if (signature === this.signature && this.child) return;
    await this.stopMTX();
    this.signature = signature;
    if (!Object.keys(config.paths).length || this.closed || this.settings !== settings || Date.now() < this.pauseUntil)
      return;
    await atomicJSON(join(this.runDir, 'mediamtx.json'), config);
    if (this.closed || this.settings !== settings || Date.now() < this.pauseUntil) return;
    // MediaMTX passes its environment to runOnDemand helpers. Invalidate
    // delayed requests from all previous instances when it stops.
    const generation = randomBytes(16).toString('hex');
    const child = spawn(this.binary, [join(this.runDir, 'mediamtx.json')], {
      stdio: 'ignore',
      env: {...process.env, TZ: 'UTC', STARNEST_MTX_GENERATION: generation},
    });
    this.child = child;
    this.demandGeneration = generation;
    this.childStarted = Date.now();
    const failed = () => {
      if (this.child !== child || this.closed) return;
      this.child = null;
      this.clearDemand();
      this.signature = '';
      this.problems.set('engine', 'The streaming engine stopped; reconnecting.');
      this.pauseUntil = Date.now() + 5000;
    };
    child.once('exit', failed);
    child.once('error', failed);
  }

  async tick() {
    if (this.closed || this.ticking) return;
    this.ticking = true;
    let drain;
    try {
      await this.ensureVault();
      if (this.catalogDirty) {
        // Registrations and new event categories can arrive while the
        // snapshot is being written. Leave their dirty flag set for next tick.
        this.catalogDirty = false;
        try {
          await atomicJSON(
            join(this.stateDir, 'cameras.json'),
            this.cameraRows().map(({id, name, model, categories}) => ({id, name, model, categories})),
          );
        } catch (error) {
          this.catalogDirty = true;
          throw error;
        }
      }
      for (const [key, event] of this.seen) if (Date.now() - event.at > 300000) this.seen.delete(key);
      if (this.seen.size > 5000) this.seen.clear();
      let bufferBytes = 0;
      const all = new Map();
      for (const camera of this.cameras.values()) {
        const rows = await this.segments(camera.id);
        all.set(camera.id, rows);
        bufferBytes += rows.reduce((n, s) => n + s.bytes, 0);
      }
      let available = Infinity;
      try {
        const data = await readFile('/proc/meminfo', 'utf8');
        available = Number(/MemAvailable:\s+(\d+)/.exec(data)?.[1]) * 1024;
      } catch {}
      this.availableMemory = available;
      if (bufferBytes > bufferBudget || available < 24 * MiB) {
        this.problems.set('memory', 'Recording paused to protect HomeKit: memory buffer limit reached.');
        this.pauseUntil = Date.now() + 15000;
        await this.restartMTX();
        // First stop the producer. Retain completed parts until already
        // authorized jobs have copied them, then free the memory even on error.
        drain = all;
      }
      if (Date.now() >= this.pauseUntil) {
        this.problems.delete('memory');
        await this.restartMTX();
      }
      if (!this.child ? this.signature : Date.now() - this.childStarted > 10000) this.problems.delete('engine');
      await this.expireLeftovers();
      await this.prune();
      const disk = await statfs(this.recordingsDir);
      const used = this.clipBytes() + this.jobBytes();
      this.storageFull =
        disk.bavail * disk.bsize < storageReserve ||
        (!this.settings.autoOverwrite && used >= this.settings.maxStorageGB * GB - maxJobBytes);
      if (this.storageFull) this.problems.set('storage', storageLimit);
      else this.problems.delete('storage');
      for (const row of this.settings.cameras) {
        if (!this.settings.recordingEnabled || !row.record) continue;
        if (
          row.mode === 'continuous' &&
          !this.storageFull &&
          Date.now() >= this.pauseUntil &&
          cameraStatus(this.cameras.get(row.id)) === 'streaming' &&
          ![...this.jobs.values()].some(j => j.cameraId === row.id && j.retiredAt === undefined && j.endAt > Date.now())
        ) {
          const startAt = Math.max(
            Date.now() - 10000,
            this.continuousCutoffs.get(row.id) ?? 0,
            ...[...this.jobs.values()].filter(j => j.cameraId === row.id).map(j => j.endAt),
          );
          await this.createJob(row.id, {mode: 'continuous', startAt, endAt: startAt + 60000, categories: []});
        }
      }
      let collectionError;
      for (const job of this.jobs.values()) {
        const segments = all.get(job.cameraId) || [];
        try {
          await this.collect(job, segments);
        } catch (error) {
          // Draining frees every camera's buffer. Give the other jobs a
          // chance to copy their parts even when one camera's copy fails.
          collectionError = error;
          continue;
        }
        const overdue = Date.now() - job.endAt;
        if (!job.sealed && overdue <= 6000) continue;
        // The last segment can still look open when the six-second grace
        // expires. Allow one registration timeout for a lost publisher.
        const tail = segments.at(-1);
        if (!job.sealed && !job.finalizeAttempts && tail && !tail.closed && tail.at < job.endAt && tail.end > job.startAt &&
            overdue < registrationTimeout && (job.retiredAt === undefined || tail.end <= job.retiredAt)) continue;
        if (job.retiredAt !== undefined && !job.parts.length) {
          await this.discard(job);
          continue;
        }
        if (!this.remuxing && Date.now() >= (job.retryAt ?? 0))
          void this.finalize(job).catch(() =>
            this.problems.set('clip', 'A clip could not be finalized. Check storage.'),
          );
      }
      if (collectionError) throw collectionError;
      this.problems.delete('tick');
    } catch {
      this.problems.set('tick', 'Recording engine encountered an error; it will retry.');
    } finally {
      if (drain) {
        for (const rows of drain.values()) {
          for (const row of rows) if (row.closed) await unlink(row.path).catch(() => {});
        }
      }
      this.ticking = false;
    }
  }

  async close() {
    this.closed = true;
    this.clearDemand();
    clearInterval(this.timer);
    if (this.child) this.child.kill('SIGINT');
    // The next startup publishes completed clips and finishes saved fragments.
    // A copy may still be settling when shutdown starts.
  }
}
