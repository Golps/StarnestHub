// Runs inside the existing Nest camera. Only private local IPC and shared media outputs are used.
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mediaRequest, normalCategories} from './starnest-media-common.mjs';
const MESSAGE = 'Streamer.onMessage';
const EVENT_LIMIT = 100; // MediaEngine's per-request limit
const EVENT_WINDOW = 30000; // Match MediaEngine's rolling recording buffer.
export class CameraMedia {
  constructor(camera) {
    this.camera = camera;
    this.id = createHash('sha256')
      .update('starnest-device:' + camera.uuid)
      .digest('hex');
    this.attempt = 0;
    this.stopped = false;
    this.running = false;
    this.polling = false;
    this.retryAt = 0;
    this.delay = 2000;
    this.eventRows = new Map();
    this.timer = setInterval(() => this.tick(), 2000);
    this.timer.unref();
    void this.tick();
  }

  async tick() {
    if (this.stopped) return;
    // A slow recorder must not keep an obsolete publisher running after mute,
    // camera shutdown or a source change. Keep registration single-flight.
    const stale = this.running && (!this.available || !this.currentSource);
    if (this.polling) {
      if (stale) await this.stopSource();
      return;
    }
    this.polling = true;
    let owner;
    try {
      if (stale) await this.stopSource();
      if (this.stopped) return;
      owner = this.owner;
      const result = await mediaRequest('/internal/cameras/' + this.id, 'POST', {
        name: String(this.camera.deviceData?.description || 'Camera').slice(0, 160),
        model: String(this.camera.deviceData?.model || 'Camera').slice(0, 160),
        online: this.camera.deviceData?.online === true,
        canStart: this.available && Date.now() >= this.retryAt,
        status: this.running ? 'streaming' : 'idle',
      });
      if (this.stopped || this.owner !== owner) return;
      // HomeKitDevice skips identical event polls. Retry failed deliveries
      // after the recorder responds, without blocking publisher control.
      if (this.retryEvents && !this.eventsPending) void this.flushEvents();
      if (this.running) {
        if (!result.wanted || !this.available || !this.currentSource) await this.stopSource();
      } else if (result.wanted && Date.now() >= this.retryAt) await this.start(result.rtspPort);
    } catch {
      if (this.running && this.owner === owner) await this.stopSource();
    } finally {
      this.polling = false;
    }
  }

  async events(events) {
    if (this.stopped || !Array.isArray(events) || !events.length) return;
    // A poll can revise a classification while the prior POST is in flight.
    // A doorbell track ID may cover multiple presses. Only coalesce revisions
    // of the same episode, whose start stays fixed as its end advances.
    for (const e of events.slice(0, EVENT_LIMIT)) {
      if (!Number.isFinite(e?.start_time) || !Number.isFinite(e.end_time)) continue;
      const id = createHash('sha256').update(String(e.id)).digest('hex');
      const episode = id + ':' + e.start_time;
      const event = {
        id,
        start: e.start_time,
        end: e.end_time,
        categories: normalCategories(Array.isArray(e.types) ? e.types.filter(type => typeof type === 'string') : []),
      };
      const signature = JSON.stringify(event);
      const prior = this.eventRows.get(episode);
      if (prior?.signature === signature) continue;
      this.eventRows.delete(episode);
      this.eventRows.set(episode, {event, signature, sent: false, firstAttempt: prior?.firstAttempt});
      if (this.eventRows.size > EVENT_LIMIT) this.eventRows.delete(this.eventRows.keys().next().value);
    }
    if (this.eventsPending) {
      this.eventsChanged = true;
      return;
    }
    return this.flushEvents();
  }

  async flushEvents() {
    this.eventsPending = true;
    try {
      do {
        this.eventsChanged = false;
        this.retryEvents = false;
        const now = Date.now();
        const batch = [...this.eventRows.values()].filter(row => !row.sent && (row.retryUntil ?? Infinity) >= now);
        if (!batch.length) break;
        try {
          const events = batch.map(row => {
            const event = row.firstAttempt === undefined ? row.event : {...row.event, firstAttempt: row.firstAttempt};
            // A revision may arrive while the first POST is in flight or
            // after it returned without a clip. Keep the same admission age.
            row.firstAttempt ??= now;
            return event;
          });
          await mediaRequest('/internal/events/' + this.id, 'POST', {events});
          // Replacements have their own row and still need to be sent.
          for (const row of batch) row.sent = true;
        } catch {
          // Do not extend the retry window on successive failures or future timestamps.
          for (const row of batch) {
            row.retryUntil ??= Math.min(row.event.end, now) + EVENT_WINDOW;
          }
          this.retryEvents = true;
        }
      } while (!this.stopped && this.eventsChanged);
    } finally {
      this.eventsPending = false;
    }
  }

  get audioEnabled() {
    return this.camera.deviceData?.audio_enabled === true && this.camera.deviceData?.has_microphone !== false;
  }

  get available() {
    const data = this.camera.deviceData;
    return data?.online === true && data.streaming_enabled === true && data.migrating !== true && !!this.camera.streamer;
  }

  get currentSource() {
    // 0.4.4 retires pipes without notifying the publisher on protocol changes.
    const video = this.source?.video;
    return this.owner?.streamer === this.camera.streamer && this.includeAudio === this.audioEnabled &&
      !video?.writableEnded && !video?.destroyed;
  }

  // Beta.27 owns the RTP receiver and tracks each FFmpeg handle until it
  // finishes. Supply only the local publisher command, never a second login.
  startPublisher({id, input}, destination) {
    // Beta.27 serves its media over local RTSP. Later versions pipe NUT into the process.
    const url = input?.url, piped = url === undefined && Number.isFinite(input?.leadSeconds);
    if (!piped && (input?.type !== 'rtp' || !/^rtsp:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{24}$/.test(url)))
      throw Error('Invalid local camera input');
    const {streamer} = this.camera;
    // Later versions carry only Opus sound and name just the video codec.
    const codecs = streamer.codecs ?? {video: streamer.videoCodec, audio: 'opus'};
    // The input's SDP omits the picture size, and copied video cannot be published
    // without it. Audio can arrive first, so allow time for the first keyframe.
    const args = [
      '-hide_banner', '-loglevel', 'error', '-probesize', '1000000', '-analyzeduration', '3000000',
      '-fflags', '+discardcorrupt+genpts', ...(piped ? ['-f', 'nut', '-i', 'pipe:0'] : ['-rtsp_transport', 'tcp', '-i', url]),
      '-map', '0:v:0',
    ];
    // In modern mode WebRTC can still be negotiating HEVC when the handle arrives.
    if (codecs.video === 'h265' || this.camera.video?.videoCodec === 'hevc')
      // Keep the camera's frame rate, and a keyframe for each two-second recording segment.
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-bf', '0',
        '-fps_mode', 'passthrough', '-force_key_frames', 'expr:gte(t,n_forced*2)');
    else args.push('-c:v', 'copy');
    if (this.includeAudio && codecs.audio)
      args.push('-map', '0:a:0?', '-c:a', 'libfdk_aac', '-ar', '16000', '-ac', '1', '-b:a', '32k');
    else args.push('-an');
    args.push('-f', 'rtsp', '-rtsp_transport', 'tcp', destination);
    return [this.camera.ffmpeg.start({id, args, ...(piped ? {media: input} : {})})];
  }

  async start(port) {
    // 0.4.4 resets its shared timeline when its last live pipe closes. Let
    // any cancelled cold start finish releasing that pipe before reacquiring.
    if (this.acquiring) await this.acquiring.promise;
    if (this.stopped || this.running || !this.available || !Number.isInteger(port) || port < 1 || port > 65535) return;
    this.acquiring = Promise.withResolvers();
    this.running = true;
    this.includeAudio = this.audioEnabled;
    // Each acquisition owns a separate live output. The recording path and
    // camera identity stay stable across retries.
    this.session = 'starnest-media-' + this.id + '-' + ++this.attempt;
    const owner = {streamer: this.camera.streamer, controller: new AbortController(), sessionID: this.session};
    this.owner = owner;
    try {
      const source = await this.camera.message(MESSAGE, 'start-live', {
        sessionID: owner.sessionID,
        options: {
          includeAudio: this.includeAudio,
          waitForReady: 5000,
          signal: owner.controller.signal,
          onClose: () => {
            if (this.owner === owner) void this.failed();
          },
        },
      });
      if (this.owner !== owner) {
        if (source?.stop) await source.stop();
        // 0.4.4 can register its pipes after our first stop-live. Retire
        // only that attempt, even if a replacement has already started.
        else if (source?.video)
          await this.camera.message(MESSAGE, 'stop-live', {sessionID: owner.sessionID});
        return;
      }
      this.source = source;
      // Camera state can change while a cold live source is being acquired.
      if (!this.available || !this.currentSource) return await this.stopSource();
      const destination = 'rtsp://127.0.0.1:' + port + '/' + this.id;
      if (typeof source?.start === 'function' && typeof source.stop === 'function') {
        source.start({startLive: settings => this.startPublisher(settings, destination)}, {});
      } else {
        this.startPipes(source, destination);
      }
      this.steadyTimer = setTimeout(() => {
        this.delay = 2000;
      }, 20000);
      this.steadyTimer.unref();
    } catch {
      if (this.owner === owner) await this.failed();
    } finally {
      this.acquiring.resolve();
      this.acquiring = undefined;
    }
  }

  startPipes(source, destination) {
    if (!source?.video) throw Error('Source unavailable');
    const codec = this.camera.streamer?.codecs?.audio;
    const hasAudio =
      this.includeAudio &&
      source.audio &&
      ['pcm', 'aac'].includes(String(codec).toLowerCase());
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-use_wallclock_as_timestamps',
      '1',
      '-fflags',
      '+discardcorrupt+genpts',
      '-probesize',
      '131072',
      '-analyzeduration',
      '1000000',
      '-f',
      'h264',
      '-i',
      'pipe:0',
    ];
    if (hasAudio)
      args.push(
        ...(String(codec).toLowerCase() === 'pcm'
          ? ['-thread_queue_size', '256', '-f', 's16le', '-ar', '48000', '-ac', '2', '-i', 'pipe:3']
          : ['-thread_queue_size', '256', '-f', 'aac', '-i', 'pipe:3']),
      );
    args.push('-map', '0:v:0', '-c:v', 'copy');
    if (hasAudio) args.push('-map', '1:a:0', '-c:a', 'libfdk_aac', '-ar', '16000', '-ac', '1', '-b:a', '32k');
    else args.push('-an');
    args.push('-f', 'rtsp', '-rtsp_transport', 'tcp', destination);
    const child = spawn('/usr/local/bin/ffmpeg', args, {stdio: ['pipe', 'ignore', 'ignore', 'pipe']});
    this.child = child;
    child.stdin.on('error', () => {});
    child.stdio[3].on('error', () => {});
    source.video.pipe(child.stdin);
    if (hasAudio) source.audio.pipe(child.stdio[3]);
    child.once('error', () => {
      if (this.child === child) void this.failed();
    });
    child.once('exit', () => {
      if (this.child === child) void this.failed();
    });
    if (!hasAudio) source.audio?.resume();
  }

  async failed() {
    if (!this.running) return;
    this.retryAt = Date.now() + this.delay;
    this.delay = Math.min(this.delay * 2, 30000);
    await this.stopSource();
  }

  async stopSource() {
    if (!this.running) return;
    this.running = false;
    const owner = this.owner;
    this.owner = undefined;
    clearTimeout(this.steadyTimer);
    if (this.source?.stop) {
      const source = this.source;
      this.source = undefined;
      try {
        await source.stop();
      } catch {}
      return;
    }
    if (!this.source) owner.controller.abort();
    if (this.source) {
      this.source.video?.unpipe();
      this.source.audio?.unpipe();
      this.source = undefined;
    }
    const child = this.child;
    this.child = undefined;
    if (child && !child.killed) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      }, 3000);
      timer.unref();
    }
    // A queued start can run on the replacement streamer. Stop this exact
    // attempt through the same dispatcher even when the owner has changed.
    try {
      await this.camera.message(MESSAGE, 'stop-live', {sessionID: owner.sessionID});
    } catch {}
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.eventRows.clear();
    clearInterval(this.timer);
    await this.stopSource();
  }
}
