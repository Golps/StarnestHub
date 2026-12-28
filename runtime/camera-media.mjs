// Runs inside the existing Nest camera. Only private local IPC and shared media outputs are used.
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mediaRequest, normalCategories} from './starnest-media-common.mjs';
const MESSAGE = 'Streamer.onMessage';
const EVENT_LIMIT = 100; // MediaEngine's per-request limit
export class CameraMedia {
  constructor(camera) {
    this.camera = camera;
    this.id = createHash('sha256')
      .update('starnest-device:' + camera.uuid)
      .digest('hex');
    this.session = 'starnest-media-' + this.id;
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
    if (this.stopped || this.polling) return;
    this.polling = true;
    try {
      const result = await mediaRequest('/internal/cameras/' + this.id, 'POST', {
        name: String(this.camera.deviceData?.description || 'Camera').slice(0, 160),
        model: String(this.camera.deviceData?.model || 'Camera').slice(0, 160),
        online: this.camera.deviceData?.online === true,
        status: this.running ? 'streaming' : 'idle',
      });
      const wanted = result.wanted && this.available;
      if (this.running && (!wanted || !this.currentSource)) await this.stopSource();
      if (wanted && !this.running && Date.now() >= this.retryAt) await this.start(result.rtspPort);
    } catch {
      if (this.running) await this.stopSource();
    } finally {
      this.polling = false;
    }
  }

  async events(events) {
    if (this.stopped || !Array.isArray(events) || !events.length) return;
    // A poll can revise a classification while the prior POST is in flight.
    // Keep only the latest sanitized revision per ID, including recent acknowledgements.
    for (const e of events.slice(0, EVENT_LIMIT)) {
      if (!Number.isFinite(e?.start_time) || !Number.isFinite(e.end_time)) continue;
      const id = createHash('sha256').update(String(e.id)).digest('hex');
      const event = {
        id,
        start: e.start_time,
        end: e.end_time,
        categories: normalCategories(Array.isArray(e.types) ? e.types.filter(type => typeof type === 'string') : []),
      };
      const signature = JSON.stringify(event);
      if (this.eventRows.get(id)?.signature === signature) continue;
      this.eventRows.delete(id);
      this.eventRows.set(id, {event, signature, sent: false});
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
        const batch = [...this.eventRows.values()].filter(row => !row.sent);
        if (!batch.length) break;
        try {
          await mediaRequest('/internal/events/' + this.id, 'POST', {events: batch.map(row => row.event)});
          // Replacements have their own row and still need to be sent.
          for (const row of batch) row.sent = true;
        } catch {
          // Retry unsent rows only when another update arrives.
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
    const url = input?.url;
    if (input?.type !== 'rtp' || !/^rtsp:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{24}$/.test(url))
      throw Error('Invalid local camera input');
    const codecs = this.camera.streamer.codecs;
    // The input's SDP omits the picture size, and copied video cannot be published
    // without it. Audio can arrive first, so allow time for the first keyframe.
    const args = [
      '-hide_banner', '-loglevel', 'error', '-probesize', '1000000', '-analyzeduration', '3000000',
      '-fflags', '+discardcorrupt+genpts', '-rtsp_transport', 'tcp', '-i', url, '-map', '0:v:0',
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
    return [this.camera.ffmpeg.start({id, args})];
  }

  async start(port) {
    if (this.stopped || this.running || !this.available || !Number.isInteger(port) || port < 1 || port > 65535) return;
    this.running = true;
    this.includeAudio = this.audioEnabled;
    const owner = {streamer: this.camera.streamer, controller: new AbortController()};
    this.owner = owner;
    try {
      const source = await this.camera.message(MESSAGE, 'start-live', {
        sessionID: this.session,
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
        await source?.stop?.();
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
    if (owner.streamer !== this.camera.streamer) return;
    try {
      await this.camera.message(MESSAGE, 'stop-live', {sessionID: this.session});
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
