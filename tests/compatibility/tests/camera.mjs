// Execute the real camera, floodlight and standard HKSV code against in-memory
// HAP, transport and encoder doubles. A local FFmpeg generates a synthetic clip.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { compileFunction } from 'node:vm';

// The runner checks the pinned files before loading them. Replace only module
// linkage, leaving even private methods intact. This is not a security sandbox.
function fixture(file, name, bindings) {
  const source = readFileSync(file, 'utf8')
    .replace(/^import [^;]+;/gm, '')
    .replace(/^export \{[^;]+\} from [^;]+;/gm, '')
    .replace(/^export (?:default )?/gm, '');
  const load = compileFunction(source + '\nreturn ' + name + ';', Object.keys(bindings), { filename: file });
  return load(...Object.values(bindings));
}

const C = {
  Active: { ACTIVE: 1 }, HomeKitCameraActive: { ON: 1, OFF: 0 },
  RecordingAudioActive: { ENABLE: 1, DISABLE: 0 }, CameraOperatingModeIndicator: { ENABLE: 1, DISABLE: 0 },
  MotionDetected: 'MotionDetected', Brightness: 'Brightness', On: 'On', NightVision: 'NightVision',
};
class Service {
  constructor(UUID, subtype = 1) {
    this.UUID = UUID;
    this.subtype = subtype;
  }
  hidden = false;
  chars = new Map();
  setHiddenService(value) { this.hidden = value; }
  testCharacteristic(key) { return this.chars.has(key); }
  getCharacteristic(key) {
    assert.ok(key, 'unknown HAP characteristic');
    if (!this.chars.has(key)) this.chars.set(key, {});
    return this.chars.get(key);
  }
  updateCharacteristic(key, value) { this.getCharacteristic(key).value = value; }
}
class CameraController {
  constructor(options) {
    this.options = options;
    this.motionService = options.sensors?.motion;
    if (options.recording) {
      this.recordingManagement = {
        operatingModeService: new Service('mode'),
        recordingManagementService: new Service('record'),
      };
      this.recordingManagement.operatingModeService.updateCharacteristic(C.HomeKitCameraActive, C.HomeKitCameraActive.ON);
      this.recordingManagement.recordingManagementService.updateCharacteristic(C.RecordingAudioActive, C.RecordingAudioActive.DISABLE);
    }
  }
  updateMotionDetected(value) { this.motionService.updateCharacteristic(C.MotionDetected, value); }
}
class DoorbellController extends CameraController {}
const hap = {
  CameraController, DoorbellController, Characteristic: C,
  Service: { MotionSensor: { UUID: 'motion' }, Lightbulb: { UUID: 'light' } },
  VideoCodecType: { H264: 'h264' }, MediaContainerType: { FRAGMENTED_MP4: 'fmp4' },
  H264Profile: { BASELINE: 0, MAIN: 1, HIGH: 2 }, H264Level: { LEVEL3_1: 0, LEVEL3_2: 1, LEVEL4_0: 2 },
  SRTPCryptoSuites: { NONE: 2, AES_CM_128_HMAC_SHA1_80: 0 }, EventTriggerOption: { MOTION: 1, DOORBELL: 2 },
  AudioStreamingCodecType: { AAC_ELD: 'AAC-eld' }, AudioStreamingSamplerate: { KHZ_16: 16 },
  AudioRecordingCodecType: { AAC_LC: 'AAC-lc' }, AudioRecordingSamplerate: { KHZ_16: 16 },
  HDSProtocolSpecificErrorReason: { NORMAL: 0, CANCELLED: 3 },
  HDSProtocolError: class extends Error { constructor(code) { super('HDS ' + code); this.reason = code; } },
};
class Accessory {
  context = {};
  services = [];
  getService(type) { return this.services.find(service => service.UUID === type.UUID); }
  configureController(controller) { this.controller = controller; }
  removeController(controller) { assert.equal(controller, this.controller); this.controller = undefined; }
}
class HomeKitDevice extends EventEmitter {
  constructor(accessory, api, deviceData) {
    super();
    Object.assign(this, { accessory, hap: api.hap, deviceData, uuid: 'mock-camera' });
  }
  writes = [];
  historyLog = [];
  timers = new Map();
  addTimer(name, options) { this.timers.set(name, options); }
  hasTimer(name) { return this.timers.has(name); }
  removeTimer(name) { this.timers.delete(name); }
  postSetupDetail() {}
  addService(type, name, subtype) {
    let service = this.accessory.getService(type);
    if (!service) this.accessory.services.push(service = new Service(type.UUID, subtype));
    return service;
  }
  removeService(service) { this.accessory.services = this.accessory.services.filter(s => s !== service); }
  addCharacteristic(service, key, opts) { return Object.assign(service.getCharacteristic(key), opts); }
  removeCharacteristic(service, key) { service?.chars.delete(key); }
  history(service, { status }) { this.historyLog.push(status); }
  async set(command) { this.writes.push(command); }
  async message(namespace, action, message) {
    assert.equal(namespace, Streamer.MESSAGE);
    return this.streamer.receive(action, message);
  }
}
class WebRTC {}
class NexusTalk {}
class CameraMedia {
  batches = [];
  events(events) { this.batches.push(events); }
  async stop() { this.stopped = true; }
}

// Generate a 4 s GOP and a partial second GOP in memory. Only fixture bytes
// reach the delegates. No process uses Accfactory's configured binary/path.
function syntheticClip() {
  const data = execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=yellow:size=1280x720:rate=30',
    '-frames:v', '124', '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0', '-g', '120', '-threads', '1',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof+skip_trailer', '-f', 'mp4', 'pipe:1',
  ], { timeout: 15000 });
  const parts = [];
  let start = 0;
  for (let offset = 0; offset < data.length;) {
    const size = data.readUInt32BE(offset);
    const type = data.toString('ascii', offset + 4, offset + 8);
    assert.ok(size >= 8 && offset + size <= data.length, 'Invalid fixture box');
    offset += size;
    if (type === 'moov' || type === 'mdat') {
      parts.push(data.subarray(start, offset));
      start = offset;
    }
  }
  assert.equal(start, data.length);
  assert.equal(parts.length, 3);
  return parts;
}

function verifyClip(parts) {
  const result = execFileSync('ffprobe', [
    '-v', 'error', '-threads', '1', '-protocol_whitelist', 'pipe', '-count_frames',
    '-show_entries', 'stream=codec_name,nb_read_frames,width,height', '-of', 'json', 'pipe:0',
  ], { input: Buffer.concat(parts), timeout: 15000, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result).streams, [
    { codec_name: 'h264', width: 1280, height: 720, nb_read_frames: '124' },
  ]);
}

class FFmpeg extends EventEmitter {
  static SESSION_EVENT = { COMPLETE: 'complete' };
  supportsEncoder() { return true; }
  supportsTalkback() { return true; }
  getH264EncoderOptions() { return { codec: 'libx264', inputArguments: [], filter: 'null' }; }
  start({ inputs, args }) {
    this.args = args;
    this.inputs = inputs;
    const handle = { stdout: new EventEmitter(), active: true, stop() { this.active = false; } };
    const bytes = Buffer.concat(this.segments);
    queueMicrotask(() => {
      handle.stdout.emit('data', bytes.subarray(0, 5));
      handle.stdout.emit('data', bytes.subarray(5));
    });
    this.handle = handle;
    return handle;
  }
}
class Streamer {
  static MESSAGE = 'Streamer.onMessage';
  static MESSAGE_TYPE = { START_BUFFER: 'start-buffer', STOP_BUFFER: 'stop-buffer', START_RECORD: 'start-record', STOP_RECORD: 'stop-record' };
  constructor(uuid, data, { transport }) {
    this.transport = transport;
    this.calls = [];
    this.buffering = false;
    this.codecs = { audio: 'aac' };
  }
  isBuffering() { return this.buffering; }
  async stopEverything() { this.retired = true; }
  captureFrame() { return undefined; }
  receive(action, message) {
    this.calls.push({ action, ...message });
    if (action === 'start-buffer') this.buffering = true;
    else if (action === 'stop-buffer') this.buffering = false;
    else if (action === 'start-record') {
      // Select the shape by request contract, never by success/failure.
      const segments = this.segments;
      this.output = message.options.signal ? {
        start(manager, args) { this.args = args; },
        async *fragments() { yield* segments; },
        async stop() { this.stopped = true; },
      } : { video: 'mock-input' };
      return this.output;
    } else assert.equal(action, 'stop-record');
  }
}

export async function run({ plugin, beta, check }) {
  const dist = path.join(plugin, 'dist');
  const constants = await import(pathToFileURL(path.join(dist, 'consts.js')));
  const { DEVICE_TYPE, TIMERS } = constants;
  const bindings = {
    ...constants, EventEmitter, path, isDeepStrictEqual, HomeKitDevice, FFmpeg, Streamer,
    WebRTC, NexusTalk, CameraMedia, HKSV3: class {},
    fs: { existsSync: () => true, readFileSync: file => Buffer.from(path.basename(file)) },
  };
  if (beta) bindings.HKSV = fixture(path.join(dist, 'camera/hksv.js'), 'HKSV', bindings);
  const Camera = fixture(path.join(dist, 'plugins/camera.js'), 'NestCamera', bindings);
  const Floodlight = fixture(path.join(dist, 'plugins/floodlight.js'), 'NestFloodlight', { ...bindings, NestCamera: Camera });
  function create(overrides = {}, Type = Camera) {
    const camera = new Type(new Accessory(), { hap }, {
      type: Type.TYPE, description: 'Test', model: 'Test wired', nest_google_device_uuid: 'camera-id',
      online: true, streaming_enabled: true, has_motion_detection: true, motion_detection_enabled: true,
      has_microphone: true, audio_enabled: false, has_speaker: true, has_light: Type === Floodlight,
      light_brightness: 30, light_enabled: false, streaming_protocols: ['PROTOCOL_WEBRTC'],
      maxStreams: 2, motionCooldown: 5, ffmpeg: { binary: 'stub', valid: true }, ...overrides,
    });
    // HomeKitDevice invokes the camera base and the floodlight subclass hooks.
    Camera.prototype.onAdd.call(camera);
    if (Type === Floodlight) camera.onAdd();
    return camera;
  }
  async function change(camera, delta) {
    const next = { ...camera.deviceData, ...delta };
    await camera.onUpdate(next);
    camera.deviceData = next;
  }
  const detect = (types = ['motion']) => ({ id: 'event', types, start_time: Date.now() - 500, end_time: Date.now() });
  const motion = camera => camera.motionService.getCharacteristic(C.MotionDetected).value;

  const visibility = 'Unpatched beta exposes the extra motion service by default';
  await check('camera.motion', 'Motion tile is opt-in and the internal HKSV sensor stays active', async () => {
    for (const flag of [true, false, undefined]) {
      const camera = create({ starnestExposeMotion: flag });
      assert.equal(camera.controller.motionService, camera.motionService);
      assert.equal(camera.motionService.getCharacteristic(C.Active).value, true);
      if (flag !== true && camera.motionService.hidden === false) assert.fail(visibility);
      assert.equal(camera.motionService.hidden, !flag);
    }
  }, beta ? visibility : undefined);

  const light = 'Unpatched beta exposes the light whenever the camera has a floodlight';
  await check('camera.light-opt-in', 'Disable a cached floodlight control without removing the camera', async () => {
    const camera = create({ starnestExposeLight: true }, Floodlight);
    const controller = camera.controller;
    assert.ok(camera.lightService);
    camera.deviceData.starnestExposeLight = false;
    camera.onAdd();
    assert.equal(camera.accessory.controller, controller);
    if (camera.lightService && camera.accessory.getService(hap.Service.Lightbulb)) assert.fail(light);
    assert.equal(camera.accessory.getService(hap.Service.Lightbulb), undefined);
    assert.equal(create({}, Floodlight).lightService, undefined);
  }, beta ? light : undefined);

  await check('camera.light-writes', 'Enabled floodlight routes power and 10% brightness writes only when supported', async () => {
    const camera = create({ starnestExposeLight: true }, Floodlight);
    const brightness = camera.lightService.getCharacteristic(C.Brightness);
    assert.equal(brightness.props.minStep, 10);
    await brightness.onSet(30);
    await brightness.onSet(70);
    await camera.lightService.getCharacteristic(C.On).onSet(true);
    assert.deepEqual(camera.writes, [{ uuid: 'camera-id', light_brightness: 70 }, { uuid: 'camera-id', light_enabled: true }]);
    assert.equal(create({ has_light: false, starnestExposeLight: true }, Floodlight).lightService, undefined);
  });

  await check('camera.privacy', 'Disable camera, suppress motion and serve only the off image', async () => {
    const camera = create();
    const service = camera.controller.recordingManagement.operatingModeService;
    await service.getCharacteristic(C.HomeKitCameraActive).onSet(C.HomeKitCameraActive.OFF);
    assert.deepEqual(camera.writes, [{ uuid: 'camera-id', streaming_enabled: false }]);
    await change(camera, { streaming_enabled: false, events: [detect()] });
    assert.equal(motion(camera), false);
    const replies = [];
    await camera.handleSnapshotRequest({}, (...args) => replies.push(args));
    assert.deepEqual(replies, [[null, Buffer.from(constants.RESOURCE_IMAGES.CAMERA_OFF)]]);
  });

  await check('camera.indicators', 'Night vision and status LED route version-specific writes', async () => {
    const camera = create(beta
      ? { night_vision_mode: 'auto', status_led_brightness: 'auto' }
      : { has_irled: true, irled_enabled: true, has_statusled: true, statusled_brightness: 0 });
    const operating = camera.controller.recordingManagement.operatingModeService;
    for (const key of [C.NightVision, C.CameraOperatingModeIndicator]) {
      const characteristic = operating.getCharacteristic(key);
      assert.ok(await characteristic.onGet());
      await characteristic.onSet(true); // No redundant write for existing settings.
      await characteristic.onSet(false);
    }
    const fields = beta
      ? [{ night_vision_mode: 'off' }, { status_led_brightness: 'low' }]
      : [{ irled_enabled: 'always_off' }, { statusled_brightness: 1 }];
    assert.deepEqual(camera.writes, fields.map(field => ({ uuid: 'camera-id', ...field })));
  });

  await check('camera.snapshot', 'Snapshot callback completes once on upstream success or failure', async () => {
    const camera = create();
    const replies = [];
    const snapshot = () => camera.handleSnapshotRequest({}, (...args) => replies.push(args));
    camera.get = async () => ({ camera_snapshot: Buffer.from('synthetic') });
    await snapshot();
    assert.deepEqual(replies, [[null, Buffer.from('synthetic')]]);
    camera.get = async () => { throw Error('fixture outage'); };
    await snapshot();
    assert.equal(replies.length, 2);
    assert.ok(replies[1][0] instanceof Error);
    assert.equal(replies[1][1], undefined);
  });

  await check('camera.transfer', 'Retire NexusTalk and select WebRTC after transfer while keeping the controller', async () => {
    const camera = create({ streaming_protocols: ['PROTOCOL_NEXUSTALK'] });
    const controller = camera.controller;
    await change(camera, {});
    const old = camera.streamer;
    assert.ok(old.transport instanceof NexusTalk);
    await change(camera, { migrating: true });
    assert.equal(old.retired, true);
    assert.equal(camera.streamer, undefined);
    await change(camera, { migrating: false, streaming_protocols: ['PROTOCOL_NEXUSTALK', 'PROTOCOL_WEBRTC'] });
    assert.ok(camera.streamer.transport instanceof WebRTC);
    assert.equal(camera.controller, controller);
  });

  const hook = 'Unpatched beta does not attach Starnest CameraMedia to the camera lifecycle';
  await check('camera.events', 'Forward classified events to the media hook and stop it on removal', async () => {
    const camera = create();
    const events = [detect(['person', 'motion']), detect(['vehicle'])];
    await change(camera, { events });
    assert.equal(motion(camera), true);
    const receiver = camera.starnestMedia;
    if (receiver === undefined) assert.fail(hook);
    assert.deepEqual(receiver.batches, [events]);
    await camera.onRemove();
    assert.equal(receiver.stopped, true);
    assert.equal(camera.starnestMedia, undefined);
  }, beta ? hook : undefined);

  await check('hksv.controller', 'Camera and doorbell advertise H.264, motion, 4 s prebuffer and fragmented MP4', async () => {
    assert.equal(create({ ffmpeg: { valid: false } }).controller.options.recording, undefined);
    for (const [type, expected] of [[DEVICE_TYPE.CAMERA, CameraController], [DEVICE_TYPE.DOORBELL, DoorbellController]]) {
      const camera = create({ type });
      assert.equal(camera.controller.constructor, expected);
      const options = camera.controller.options.recording.options;
      assert.equal(options.video.type, hap.VideoCodecType.H264);
      assert.ok(options.video.resolutions.some(([w, h, fps]) => w === 1280 && h === 720 && fps === 30));
      assert.equal(options.prebufferLength, 4000);
      assert.deepEqual(options.overrideEventTriggerOptions, [1, 2]);
      assert.deepEqual(options.mediaContainerConfiguration, [{ type: 'fmp4', fragmentLength: 4000 }]);
      assert.equal(camera.controller.options.sensors.motion, camera.motionService);
    }
  });

  await check('hksv.motion', 'Ignore unrelated events, trigger once, clear on cooldown and gate idle requests', async () => {
    const camera = create({ starnestExposeMotion: false });
    await change(camera, { events: [detect(['animal'])] });
    assert.equal(motion(camera), false);
    const delegate = camera.controller.options.recording.delegate;
    const idle = delegate.handleRecordingStreamRequest(1).next();
    if (beta) await assert.rejects(idle, error => error instanceof hap.HDSProtocolError && error.reason === 3);
    else assert.equal((await idle).done, true);
    assert.deepEqual(camera.streamer.calls, []);
    const events = [detect()];
    await change(camera, { events });
    await change(camera, { events });
    assert.equal(motion(camera), true);
    assert.deepEqual(camera.historyLog, [1]);
    const timer = TIMERS.MOTION_COOLDOWN.name;
    assert.ok(camera.hasTimer(timer));
    await camera.onTimer({ timer, ...camera.timers.get(timer).message });
    assert.equal(motion(camera), false);
    assert.deepEqual(camera.historyLog, [1, 0]);
  });

  await check('hksv.fragments', 'Recording delegate buffers, delivers 124 decodable H.264 frames and closes', async () => {
    const camera = create();
    await change(camera, { events: [detect()] });
    const delegate = camera.controller.options.recording.delegate;
    delegate.updateRecordingConfiguration({ videoCodec: {
      resolution: [1280, 720, 30], parameters: { profile: 1, level: 1, bitRate: 1200, iFrameInterval: 4000 },
    } });
    await delegate.updateRecordingActive(true);
    const segments = syntheticClip();
    const output = [];
    // Old FFmpeg delivers a byte stream, beta emits complete fragments.
    camera.streamer.segments = camera.ffmpeg.segments = segments;
    const recording = delegate.handleRecordingStreamRequest(21);
    let timeout;
    const expired = new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error('recording fragment timed out')), 2000);
    });
    try {
      for (const data of segments) {
        const chunk = await Promise.race([recording.next(), expired]);
        assert.deepEqual(chunk, { done: false, value: { data, isLast: false } });
        output.push(chunk.value.data);
      }
    } finally {
      clearTimeout(timeout);
    }
    const streamer = camera.streamer;
    assert.equal(streamer.calls[1].options.includeAudio, false);
    assert.equal(streamer.calls[1].sessionID, 21);
    if (beta) {
      assert.equal(streamer.output.args.video.width, 1280);
      assert.equal(streamer.output.args.includeAudio, false);
    } else {
      assert.equal((await camera.ffmpeg.inputs)[0], 'mock-input');
      assert.ok(!camera.ffmpeg.args.includes('-probesize'), 'live probing leaked into HKSV');
    }
    await delegate.closeRecordingStream(21, hap.HDSProtocolSpecificErrorReason.NORMAL);
    assert.equal((await recording.next()).done, true);
    assert.equal(beta ? streamer.output.stopped : !camera.ffmpeg.handle.active, true);
    await delegate.updateRecordingActive(false);
    assert.deepEqual(streamer.calls.map(c => c.action), ['start-buffer', 'start-record', 'stop-record', 'stop-buffer']);
    assert.equal(streamer.calls[2].sessionID, 21);
    verifyClip(output);
  });
}
