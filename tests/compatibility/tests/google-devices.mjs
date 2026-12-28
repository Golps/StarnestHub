// Model one migrated Nest Hello using a synthetic Protobuf cache and
// in-memory HomeGraph replies. Only the beta includes HomeGraph.
import assert from 'node:assert/strict';
import path, {join} from 'node:path';
import crypto from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {fixture} from './plugin.mjs';

// Supply decoded replies only at the gRPC boundary. The real client performs
// filtering, serial extraction, trait normalization, ID lookup and event parsing.
async function readGraph(dist, constants, utils, softwareVersion) {
  const entry = {
    type: 'action.devices.types.DOORBELL', displayName: 'Entry', hardware: {softwareVersion},
    id: {googleUuid: 'door', thirdPartyId: {idType: 'nest', id: 'DEVICE_1'}},
    attributes: {fields: {cameraStreamSupportedProtocols: {listValue: {values: [{stringValue: 'nexustalk'}]}}}},
  };
  const other = {...entry, id: {googleUuid: 'foreign', thirdPartyId: {idType: 'other', id: 'DEVICE_1'}}};
  const device = {uuid: {value: 'door'}, category: [
    {name: 'migration', traits: [{name: 'legacyCameraMigrationStatus', value: {text: 'succeeded'}}]},
    {name: 'deviceStatus', traits: [{name: 'online', value: {boolean: true}}]},
    {name: 'onOff', traits: [{name: 'onOff', value: {boolean: true}}]},
    {name: 'audioSettings', traits: [{name: 'microphoneEnabled', value: {boolean: false}}]},
    {name: 'cameraStream', traits: [{name: 'audioCommunicationType', value: {text: 'FDX'}}],
      attributes: {properties: [{name: 'cameraStreamSupportedProtocols', value: {array: {values: [{text: 'webrtc'}]}}}]}},
    {name: 'entitlement', traits: [{name: 'triggerCapabilities', value: {array: {values: [{text: 'motionSeen'}]}}}]},
  ]};
  const seconds = 1_800_000_000;
  const tracks = [seconds - 120, seconds - 2, seconds].map(time => ({
    trackId: 'same', startTime: {seconds: time}, eventTypes: ['EVENT_TYPE_DOORBELL'],
  }));
  const replies = {
    GetHomeGraph: {homes: [{uuid: 'home', devices: [other], rooms: [{uuid: 'room', devices: [entry]}]}]},
    GetTraits: {device: [device]},
    GetUserPreferences: {item: [{itemRef: {id: constants.GOOGLE_HOME_PREFERENCE_ITEM.TECHNICAL_INFORMATION,
      associatedId: device.uuid}, subtitle: 'Serial number: labdoor1'}]},
    ListTimelinePeriods: {periods: [{recorded: {session: {tracks}}}]},
  };
  const calls = [];
  class Transport {
    async command(prefix, service, method, values) {
      calls.push({method, values});
      return {status: 0, data: [replies[method]]};
    }
    release() {}
  }
  const HomeGraph = fixture(join(dist, 'api/homegraph.js'), 'HomeGraphAPI', {
    ...constants, ...utils, path, crypto, isDeepStrictEqual, GrpcTransport: Transport,
    Date: {now: () => (seconds + 1) * 1000},
    getProtoType: () => ({encode: () => ({finish: () => Buffer.alloc(0)})}),
  });
  const connection = 'fixture';
  const homegraph = {};
  const client = new HomeGraph({
    uuid: connection, discoveryOnly: true, getAccessToken: () => 'synthetic',
    onData({changes, source}) {
      for (const change of changes) {
        const key = utils.getResourceKey(connection, source, change.resourceId, change.kind);
        homegraph[key] = {...change, source, connection};
      }
    },
  });
  try {
    assert.equal(await client.connect(), true);
    const ids = await client.get('door', 'camera_ids');
    const events = await client.get('door', 'camera_events');
    await assert.rejects(client.get('foreign', 'camera_events'), /discovered device/);
    return {homegraph, ids, events, calls, seconds};
  } finally {
    client.disconnect();
  }
}

async function setup(plugin, beta, includeGraph = beta) {
  const dist = join(plugin, 'dist');
  const load = file => import(pathToFileURL(join(dist, file + '.js')));
  const constants = await load('consts');
  const utils = await load('utils');
  const devices = beta ? await load('devices') : {};
  const {default: HomeKitDevice} = await load('HomeKitDevice');
  const parser = beta ? fixture(join(dist,'config.js'), '{processConfig,resolveDeviceOptions}', {
    ...constants, ...utils, FFmpeg:class {}, chalk:{},
  }) : {};
  const camera = fixture(join(dist, 'plugins/camera.js'),
    beta ? '{processRawData, identifyDevice}' : '{processRawData}', {
      ...constants, ...utils, ...await load('translator'), ...devices, HomeKitDevice,
      WebRTC: class {}, NexusTalk: class {}, HKSV3: class {},
      resolveDeviceOptions: parser.resolveDeviceOptions,
    });
  function map(raw, config = {}, changed) {
    const options = {...config.options, ffmpeg: {valid: false}};
    const log = {error: (...args) => assert.fail(args.join(' '))};
    const parsed = beta ? parser.processConfig(structuredClone(config),log) : {...config,options};
    return Object.values(camera.processRawData(log, raw, parsed, undefined, changed));
  }
  const connection = 'fixture';
  const softwareVersion = 'rquartz-user 1.2.3';
  const source = beta ? constants.DATA_SOURCE.PROTOBUF : constants.DATA_SOURCE.GOOGLE;
  const protobuf = {
    STRUCTURE_1: {source, connection, kind: 'STRUCTURE', value: {}},
    DEVICE_1: {source, connection, kind: 'DEVICE', value: {
      device_info: {typeName: 'nest.resource.NestHelloResource', pairerId: {resourceId: 'STRUCTURE_1'}},
      device_identity: {serialNumber: 'LabDoor1', softwareVersion},
      label: {label: 'Entry'}, doorbell_indoor_chime_settings: {chimeType: 'MECHANICAL'},
      camera_migration_status: {state: {where: 'MIGRATED_TO_GOOGLE_HOME', progress: 'PROGRESS_COMPLETE'}},
      streaming_protocol: {supportedProtocols: ['PROTOCOL_WEBRTC']},
      liveness: {status: 'LIVENESS_DEVICE_STATUS_ONLINE'}, recording_toggle: {currentCameraState: 'CAMERA_ON'},
      microphone_settings: {enableMicrophone: false}, speaker_volume: {volume: 40},
      observation_trigger_capabilities: {videoEventTypes: {motion: {value: true}}},
    }},
  };
  if (!includeGraph) return {map, protobuf};
  const graph = constants.DATA_SOURCE.HOMEGRAPH;
  const home = utils.getResourceKey(connection, graph, 'home', 'STRUCTURE');
  const id = utils.getResourceKey(connection, graph, 'door');
  const result = await readGraph(dist, constants, utils, softwareVersion);
  const discover = raw => devices.discoverDevices(raw, new Map([['Doorbell', camera]]));
  return {map, protobuf, home, id, discover, ...result};
}

export async function discoveredCameras(plugin, config, source) {
  const {map,protobuf,homegraph} = await setup(plugin,true,source === 'HomeGraph');
  assert.ok(['Protobuf','HomeGraph'].includes(source));
  return {source, rows:map(source === 'HomeGraph' ? homegraph : protobuf,config)};
}

export async function cameraDiscovery(plugin, beta, config) {
  const {map, protobuf, homegraph} = await setup(plugin, beta);
  return {protobuf: map(protobuf, config), homegraph: beta ? map(homegraph, config) : []};
}

export async function run({plugin, beta, check}) {
  const {map, protobuf, homegraph, home, id, discover, calls, ids, events, seconds} = await setup(plugin, beta);
  await check('google.discovery', beta ? 'Resolve migrated camera ownership and scope event reads to the discovered doorbell'
    : 'Resolve a migrated camera when its own Protobuf structure arrives', () => {
    // A late parent must re-evaluate its own camera without remapping unrelated devices.
    assert.deepEqual(map(protobuf, {}, new Map([['unrelated', {}]])), []);
    const [door] = map(protobuf, {}, new Map([['STRUCTURE_1', {}]]));
    assert.equal(door.full, true);
    assert.equal(door.data.nest_google_device_uuid, 'DEVICE_1');
    if (beta) {
      assert.deepEqual(calls.map(c => c.method), ['GetHomeGraph', 'GetTraits', 'GetUserPreferences', 'ListTimelinePeriods']);
      assert.deepEqual(calls[1].values.deviceIds, [{uuid: 'door'}]);
      assert.equal(ids.googleDeviceId, 'door');
      assert.equal(ids.streamingDeviceId, door.data.nest_google_device_uuid);
      assert.equal(calls[3].values.request.deviceId, 'door');
      assert.deepEqual(events.map(e => [e.id, e.types, e.start_time]), [
        ['same', ['doorbell'], seconds * 1000], ['same', ['doorbell'], (seconds - 2) * 1000],
      ]);
    }
  });
  await check('google.camera-mapping', 'Migrated doorbell retains serial, WebRTC, mute and device overrides', () => {
    for (const raw of beta ? [protobuf, homegraph] : [protobuf]) {
      for (const modernCamera of [true, false]) {
        const rows = map(raw, {options: {modernCamera: !modernCamera, exclude: true},
          devices: [{serialNumber: 'LabDoor1', exclude: false, motionCooldown: 17, modernCamera}]});
        assert.equal(rows.length, 1);
        const [{full, data}] = rows;
        assert.equal(full, true);
        assert.equal(data.serialNumber, 'LABDOOR1');
        assert.equal(data.type, 'Doorbell');
        assert.equal(data.model, 'Doorbell (1st gen, wired)');
        assert.equal(data.excluded, false);
        assert.equal(data.motionCooldown, 17);
        assert.equal(data.modernCamera, beta ? modernCamera : undefined);
        assert.deepEqual(data.streaming_protocols, ['PROTOCOL_WEBRTC']);
        assert.equal(data.online, true);
        assert.equal(data.migrating, false);
        assert.equal(data.streaming_enabled, true);
        assert.equal(data.audio_enabled, false);
        assert.equal(data.has_motion_detection, true);
      }
    }
    if (beta) {
      const identities = discover({...protobuf, ...homegraph});
      assert.equal(identities.length, 1);
      assert.equal(identities[0].serialNumber, 'LABDOOR1');
    }
  });
  await check('google.camera-scope', 'Incomplete or unrelated cache entries cannot qualify a camera for migration', () => {
    const incomplete = structuredClone(protobuf);
    delete incomplete.DEVICE_1.value.microphone_settings;
    assert.equal(map(incomplete)[0].full, false);
    delete incomplete.STRUCTURE_1;
    assert.deepEqual(map(incomplete), []);
    if (beta) {
      const foreign = structuredClone(homegraph);
      foreign[home].connection = 'other';
      assert.deepEqual(map(foreign), []);
      delete homegraph[id].value['audioSettings.microphoneEnabled'];
      assert.equal(discover(homegraph).length, 1);
      assert.equal(map(homegraph)[0].full, false);
    }
  });
}
