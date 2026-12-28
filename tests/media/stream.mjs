/* Send real encoded video through the patched camera plugin, FFmpeg and MediaMTX, and decode what a recorder would get.
   Usage: node stream.mjs PLUGIN FFMPEG FFPROBE MEDIAMTX. check.sh prepares all four. Nothing leaves this computer. */
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {after, before, test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const [plugin, ffmpeg, ffprobe, mediamtx] = process.argv.slice(2).map(path => resolve(path));
const run = promisify(execFile);
const FPS = 15, SECONDS = 4;
const work = await mkdtemp(join(tmpdir(), 'starnest-media-'));
process.env.STARNEST_MEDIA_SOCKET = join(work, 'control.sock');
const load = path => import(pathToFileURL(join(plugin, 'dist', path)));
const [{default: Streamer}, {default: Transport}, {default: FFmpeg}, {CameraMedia}] = await Promise.all(
  ['camera/streamer.js', 'camera/streamtransport.js', 'camera/ffmpeg.js', 'starnest-camera-media.mjs'].map(load));

let port, server, control, wanted = true;
before(async () => {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  port = probe.address().port;
  probe.close();
  await writeFile(join(work, 'mediamtx.yml'), [
    'logLevel: warn', 'rtspTransports: [tcp]', `rtspAddress: 127.0.0.1:${port}`,
    'rtmp: no', 'hls: no', 'webrtc: no', 'srt: no', 'moq: no', 'paths: {all_others: {}}'].join('\n'));
  server = spawn(mediamtx, [join(work, 'mediamtx.yml')], {stdio: 'inherit'});
  // The recorder's side of the helper: it asks for the camera while a clip or feed needs it.
  control = http.createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify({wanted, rtspPort: port}));
  }).listen(process.env.STARNEST_MEDIA_SOCKET);
  await once(control, 'listening');
});
after(async () => {
  server?.kill();
  control?.close();
  await rm(work, {recursive: true, force: true});
});

// Encode one looping clip and split it into the complete frames a camera connection delivers.
async function frames(codec) {
  const file = join(work, 'clip.' + codec);
  await run(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=640x480:r=${FPS}`, '-t', SECONDS, '-pix_fmt', 'yuv420p',
    ...(codec === 'h264'
      ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-x264-params', 'sliced-threads=0', '-bsf:v', 'h264_metadata=aud=insert']
      : ['-c:v', 'libx265', '-preset', 'ultrafast', '-tune', 'zerolatency', '-x265-params', 'log-level=error:bframes=0', '-bsf:v', 'hevc_metadata=aud=insert']),
    '-g', FPS * 2, '-f', codec === 'h264' ? 'h264' : 'hevc', file].map(String));
  const {stdout} = await run('cat', [file], {encoding: 'buffer', maxBuffer: 1 << 26});
  const aud = Buffer.from(codec === 'h264' ? [0, 0, 0, 1, 9] : [0, 0, 0, 1, 0x46, 1]);
  const starts = [];
  for (let at = stdout.indexOf(aud); at >= 0; at = stdout.indexOf(aud, at + 1)) starts.push(at);
  assert.equal(starts.length, FPS * SECONDS);
  return starts.map((at, i) => ({data: stdout.subarray(at, starts[i + 1]), keyFrame: i % (FPS * 2) === 0}));
}

async function opus() {
  const {stdout} = await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=440:r=48000', '-t', '1', '-ac', '2', '-c:a', 'libopus',
    '-frame_duration', '20', '-page_duration', '20000', '-f', 'ogg', '-'], {encoding: 'buffer', maxBuffer: 1 << 22});
  const packets = [];
  for (let at = 0; at < stdout.length;) {
    const segments = stdout[at + 26], start = at + 27 + segments;
    const size = stdout.subarray(at + 27, start).reduce((sum, value) => sum + value, 0);
    packets.push(stdout.subarray(start, start + size));
    at = start + size;
  }
  return packets.slice(2, 50); // after the two Opus headers
}

class Camera extends Transport {
  constructor(codec, video, audio) {
    super({uuid: 'fixture'});
    this.video.codec = codec;
    this.audio.codec = 'opus';
    this.audio.sampleRate = 48000;
    this.audio.channels = 2;
    this.clip = {video, audio};
  }
  async doOpen() {
    this.setState(Transport.STATE.CONNECTED);
    this.setState(Transport.STATE.READY);
    const began = Date.now(), sent = {video: 0, audio: 0};
    this.feed = setInterval(() => {
      for (const [type, step] of [['video', 1000 / FPS], ['audio', 20]]) {
        for (; sent[type] * step <= Date.now() - began; sent[type]++) {
          const source = this.clip[type][sent[type] % this.clip[type].length];
          const frame = type === 'video' ? source : {data: source};
          this.emitMedia({type, codec: this[type].codec, ...frame, data: Buffer.from(frame.data), timestamp: began + sent[type] * step});
        }
      }
    }, 10);
    return true;
  }
  async doClose() {
    clearInterval(this.feed);
    this.setState(Transport.STATE.CLOSED);
  }
}

async function record(url, file) {
  // MediaMTX answers "not found" until the publisher has described its video.
  for (let attempt = 0; ; attempt++) {
    try {
      return await run(ffmpeg, ['-v', 'error', '-rtsp_transport', 'tcp', '-i', url, '-t', '4', '-c', 'copy', '-y', file], {timeout: 20000});
    } catch (error) {
      if (attempt === 20) throw error;
      await delay(500);
    }
  }
}

for (const [codec, audio] of [['h264', true], ['h264', false], ['h265', true]]) {
  test(`${codec} ${audio ? 'with' : 'without'} sound reaches the recorder as playable video`, {timeout: 60000}, async () => {
    wanted = true;
    const deviceData = {online: true, streaming_enabled: true, audio_enabled: audio, nest_google_device_uuid: 'fixture'};
    const transport = new Camera(codec, await frames(codec), await opus());
    const streamer = new Streamer('fixture', deviceData, {transport});
    const manager = new FFmpeg(ffmpeg);
    const camera = {uuid: 'fixture-' + codec + audio, deviceData, streamer, ffmpeg: manager,
      message: (_, type, data) => streamer.onMessage(type, data)};
    const media = new CameraMedia(camera);
    try {
      const file = join(work, codec + audio + '.mp4');
      await record(`rtsp://127.0.0.1:${port}/${media.id}`, file);
      const {stdout, stderr} = await run(ffprobe, ['-v', 'error', '-count_frames', '-show_entries',
        'stream=codec_type,codec_name,width,height,nb_read_frames', '-of', 'json', file]);
      assert.equal(stderr, '', 'The recording has decoding errors');
      const {streams} = JSON.parse(stdout);
      const video = streams.find(stream => stream.codec_type === 'video');
      assert.deepEqual([video.codec_name, video.width, video.height], ['h264', 640, 480]);
      assert.ok(Number(video.nb_read_frames) > FPS * 1.5, `Only ${video.nb_read_frames} frames arrived`);
      assert.deepEqual(streams.filter(stream => stream.codec_type === 'audio').map(stream => stream.codec_name), audio ? ['aac'] : []);
      console.log(`${codec}: ${video.nb_read_frames} frames decoded`);
      // Nobody needs the camera any more, so its connection must close.
      wanted = false;
      for (let i = 0; i < 60 && (media.running || streamer.hasActiveStreams()); i++) await delay(100);
      assert.equal(media.running, false);
      assert.equal(streamer.hasActiveStreams(), false);
    } finally {
      await media.stop();
      await streamer.stopEverything();
    }
  });
}
