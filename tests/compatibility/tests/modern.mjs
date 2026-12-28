// Test the plugin's opt-in branch. HAP, transport and tier delivery are doubles.
// The local publisher's codec arguments run against synthetic video, without sockets.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { fixture } from './plugin.mjs';

function verifyVideo(args, hevc) {
  // Replace the publisher's input/output transports only. Preserve the stream
  // selection, muting, codec and timing arguments from the installed adapter.
  const map = args.indexOf('-map'), format = args.lastIndexOf('-f');
  assert.ok(map >= 0 && format > map && args[format + 1] === 'rtsp');
  const options = args.slice(map, format);
  assert.ok(options.includes('-an'));
  assert.equal(options[options.indexOf('-c:v') + 1], hevc ? 'libx264' : 'copy');
  const run = (tool, params, input) => execFileSync(tool, ['-v', 'error', ...params], { input, timeout: 15000 });
  const source = run('ffmpeg', [
    '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=10', '-frames:v', '22', '-threads', '1',
    '-preset', 'ultrafast', '-bf', '0', '-c:v', hevc ? 'libx265' : 'libx264',
    ...(hevc ? ['-x265-params', 'pools=none:frame-threads=1:log-level=error'] : []),
    '-f', 'matroska', 'pipe:1',
  ]);
  const output = run('ffmpeg', ['-i', 'pipe:0', ...options, '-threads', '1', '-f', 'h264', 'pipe:1'], source);
  const { streams, frames } = JSON.parse(run('ffprobe', [
    '-threads', '1', '-show_entries', 'stream=codec_name:frame=key_frame', '-of', 'json', 'pipe:0',
  ], output));
  assert.deepEqual(streams, [{ codec_name: 'h264' }]);
  assert.equal(frames.length, 22);
  if (hevc) assert.equal(frames[20].key_frame, 1, 'Second recording segment needs a keyframe');
}

export async function runModern({ beta, check, dist, hap, create, change, detect, motion }) {
  class Controller extends hap.CameraController {
    updateSourceState(state) { this.state = state; }
  }
  const api = {
    ...hap, CameraController: Controller, HAPLibraryVersion: () => '2.4.0',
    CameraVideoQuality: { HIGH: 'high', MEDIUM: 'medium', LOW: 'low' },
    CameraSensorIntent: { MAIN: 'main' }, uuid: { generate: seed => seed },
    Service: { ...hap.Service, CameraGlobalOperatingMode: { UUID: 'global' },
      CameraBufferManagement: class {}, CameraClientCertificateManagement: class {}, CameraKeyManagement: class {} },
  };
  const camera = (settings = {}, capabilities = {}, overrides = {}) => create(
    { serialNumber: 'TEST123', ...settings }, undefined, { ...api, ...overrides }, {
      supportsDecoder: codec => codec === 'hevc', supportsDemuxer: format => format === 'hevc',
      getVideoEncoderOptions: codec => codec === 'hevc' ? { codec: 'libx265' } : undefined, ...capabilities,
    });
  const enabled = { modernCamera: true };
  await check('modern.controller', 'Require explicit opt-in and HAP, microphone, HEVC, Opus and talkback support', async () => {
    for (const fallback of [
      camera(), camera({ modernCamera: 'true' }), camera({ modernCamera: false, hksv3: true }),
      camera({ ...enabled, has_microphone: false }), camera(enabled, { supportsEncoder: () => false }),
      camera(enabled, { supportsTalkback: () => false }), camera(enabled, { getVideoEncoderOptions: () => undefined }),
      camera(enabled, {}, { CameraSensorIntent: undefined }),
      camera(enabled, {}, { HAPLibraryVersion: () => '2.4.0-beta.1' }),
    ]) {
      assert.equal(fallback.controller.options.cameraCapabilities, undefined);
      assert.equal(fallback.controller.options.recording.options.video.type, 'h264');
      await fallback.onRemove();
    }
    const selected = camera(enabled);
    const { cameraCapabilities, recording } = selected.controller.options;
    assert.equal(selected.controller.motionService, selected.motionService);
    assert.equal(selected.motionService.hidden, true);
    if (beta) {
      assert.equal(recording, undefined);
      assert.equal(selected.video.videoCodec, 'hevc');
      assert.equal(selected.video.audioCodec, 'opus');
      assert.equal(cameraCapabilities.recording.prebuffer, 4000);
      const [sensor] = cameraCapabilities.videoSensors;
      assert.equal(sensor.uuid, 'Nest camera sensor TEST123');
      assert.deepEqual(sensor.tiers.map(t => [t.quality, t.use]), [['high', 'both'], ['medium', 'view'], ['low', 'view']]);
    } else {
      assert.equal(cameraCapabilities, undefined);
      assert.equal(recording.options.video.type, 'h264');
    }
    await selected.onRemove();
  });

  await check('modern.privacy', 'Route an active tier, reject a withdrawn start and retire listeners on removal', async () => {
    const selected = camera(enabled);
    const { controller, starnestMedia } = selected;
    await change(selected, {});
    const { streamer } = selected;
    if (beta) {
      assert.equal(controller.state, 'available');
      assert.equal(streamer.transport.allowHEVC, true);
      assert.equal(controller.listenerCount('recording-started'), 1);
      const { videoSensors, streaming } = controller.options.cameraCapabilities;
      const pending = Promise.withResolvers();
      const failures = [], frames = [], calls = [];
      const stopped = [];
      const output = name => ({
        start(manager, options) { options.onData(options.tier.id); },
        stop() { stopped.push(name); },
      });
      streamer.onMessage = (action, { options }) => {
        calls.push({ action, options });
        return calls.length === 1 ? output('high') : pending.promise;
      };
      function request(tier) {
        let release;
        streaming.delegate.tierDemandStarted({
          tier: { ...tier, sound: false }, write: id => frames.push(id),
          defer: cleanup => { release = cleanup; }, fail: error => failures.push(error),
        }, new AbortController().signal);
        return release;
      }
      const [high, medium] = videoSensors[0].tiers;
      const releaseHigh = request(high);
      const releaseMedium = request(medium);
      // HAP withdraws the second request while it opens. Keep the high tier.
      releaseMedium();
      pending.resolve(output('medium'));
      await setImmediate();
      assert.deepEqual(calls.map(({ action, options }) => [action, options.includeAudio, options.signal.aborted]),
        [['start-live', false, false], ['start-live', false, true]]);
      assert.deepEqual({ frames, stopped, failures }, { frames: [high.id], stopped: ['medium'], failures: [] });
      releaseHigh();
      assert.equal(calls[0].options.signal.aborted, true);
    }
    await change(selected, { streaming_enabled: false, events: [detect()] });
    assert.equal(motion(selected), false);
    if (beta) {
      assert.equal(controller.state, 'away');
      assert.ok(!starnestMedia.batches.some(events => events?.length), 'Disabled camera forwarded events');
    }
    await selected.onRemove();
    assert.equal(streamer.retired, true);
    assert.equal(starnestMedia.stopped, true);
    assert.deepEqual(controller.eventNames(), []);
  });

  await check('modern.publisher', 'Decode 22 local H.264 frames after opt-in and preserve the recording boundary', async () => {
    const selected = camera(enabled);
    await change(selected, {});
    let args;
    const spawn = (_, command) => {
      args = command;
      return Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdio: [null, null, null, new PassThrough()] });
    };
    const Media = fixture(join(dist, 'starnest-camera-media.mjs'), 'CameraMedia', { spawn });
    const publisher = { camera: selected, includeAudio: false };
    if (beta) {
      // A handle can arrive before WebRTC has settled on HEVC.
      selected.streamer.codecs.video = 'h264';
      selected.ffmpeg.start = request => { args = request.args; };
      const input = { type: 'rtp', url: 'rtsp://127.0.0.1:8554/0123456789abcdef01234567' };
      Media.prototype.startPublisher.call(publisher, { id: 'test', input }, 'unused');
    } else {
      Media.prototype.startPipes.call(publisher, { video: new PassThrough() }, 'unused');
    }
    verifyVideo(args, beta);
    await selected.onRemove();
  });
}
