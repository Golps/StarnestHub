// Runs inside the existing Nest camera. Only private local IPC and shared media outputs are used.
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mediaRequest, normalCategories} from './starnest-media-common.mjs';
const MESSAGE = 'Streamer.onMessage';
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
    this.eventSignature = '';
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
      if (
        result.wanted &&
        this.camera.deviceData?.streaming_enabled !== false &&
        this.camera.deviceData?.online === true &&
        this.camera.streamer &&
        !this.running &&
        Date.now() >= this.retryAt
      )
        await this.start(result.rtspPort);
      if ((!result.wanted || this.camera.deviceData?.online !== true) && this.running) await this.stopSource();
    } catch {
      if (this.running) await this.stopSource();
    } finally {
      this.polling = false;
    }
  }

  async events(events) {
    if (this.eventsPending || this.stopped || !Array.isArray(events) || !events.length) return;
    const safe = events
      .slice(0, 100)
      .filter(e => Number.isFinite(e.start_time) && Number.isFinite(e.end_time))
      .map(e => ({
        id: createHash('sha256').update(String(e.id)).digest('hex'),
        start: e.start_time,
        end: e.end_time,
        categories: normalCategories(e.types),
      }));
    const signature = JSON.stringify(safe);
    if (this.eventSignature === signature) return;
    this.eventsPending = true;
    try {
      await mediaRequest('/internal/events/' + this.id, 'POST', {events: safe});
      this.eventSignature = signature;
    } catch {
    } finally {
      this.eventsPending = false;
    }
  }

  async start(port) {
    if (this.stopped || this.running || !Number.isInteger(port)) return;
    this.running = true;
    try {
      const source = await this.camera.message(MESSAGE, 'start-live', {
        sessionID: this.session,
        options: {includeAudio: this.camera.deviceData.audio_enabled === true, waitForReady: 5000},
      });
      if (this.stopped || !this.running) {
        await this.stopSource();
        return;
      }
      if (!source?.video) throw Error('Source unavailable');
      const codec = this.camera.streamer?.codecs?.audio;
      const hasAudio =
        this.camera.deviceData.audio_enabled === true &&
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
      args.push('-f', 'rtsp', '-rtsp_transport', 'tcp', 'rtsp://127.0.0.1:' + port + '/' + this.id);
      const child = spawn('/usr/local/bin/ffmpeg', args, {stdio: ['pipe', 'ignore', 'ignore', 'pipe']});
      this.child = child;
      this.source = source;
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
      this.steadyTimer = setTimeout(() => {
        this.delay = 2000;
      }, 20000);
      this.steadyTimer.unref();
    } catch {
      await this.failed();
    }
  }

  async failed() {
    if (!this.running) return;
    this.retryAt = Date.now() + this.delay;
    this.delay = Math.min(this.delay * 2, 30000);
    await this.stopSource();
  }

  async stopSource() {
    this.running = false;
    clearTimeout(this.steadyTimer);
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
    try {
      await this.camera.message(MESSAGE, 'stop-live', {sessionID: this.session});
    } catch {}
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    await this.stopSource();
  }
}
