import {readRebuildable, writeState} from './state-file.mjs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {accessorySummary, deviceImage} from './accessories.mjs';
const serialPrefix = '00000030-',
  infoPrefix = '0000003E-';
export async function deviceInventory({stateDir, api, fail}) {
  const file = join(stateDir, 'devices.json');
  const records = new Map();
  let saving = Promise.resolve(),
    applying = false;
  for (const record of await readRebuildable(file, []))
    if (/^[a-f0-9]{64}$/.test(record?.id) && typeof record.serial === 'string') records.set(record.id, record);
  function save() {
    saving = saving.catch(() => {}).then(() => writeState(file, JSON.stringify([...records.values()])));
    return saving;
  }

  // Older configurations key the overrides by serial number. Show those choices
  // so the overview keeps working, but never save over a format we don't write.
  function savedOverrides({devices}) {
    if (Array.isArray(devices)) return devices;
    if (!devices || typeof devices !== 'object') return [];
    return Object.entries(devices).map(([serialNumber, row]) => ({...row, serialNumber}));
  }

  function editableOverrides({devices}) {
    if (devices === undefined || devices === null) return [];
    if (!Array.isArray(devices))
      fail(409, 'Your device settings are saved in an older format that cannot be changed here. Nothing was changed.');
    return devices;
  }

  function findOverride(overrides, serial) {
    return overrides.find(row => typeof row?.serialNumber === 'string' && row.serialNumber.toUpperCase() === serial.toUpperCase());
  }

  function selection(device, config, override) {
    const controls = {};
    if (device.capabilities?.motion) controls.motion = override?.starnestExposeMotion === true;
    if (device.capabilities?.light) controls.light = override?.starnestExposeLight === true;
    if (device.capabilities?.humidity) controls.humidity = override?.humiditySensor === true;
    return {
      controls,
      homekitEnabled:
        override?.exclude === false ? true : override?.exclude === true ? false : config.options?.exclude !== true,
    };
  }

  async function list(accessories, configs) {
    const config = configs[0] || {};
    const overrides = savedOverrides(config);
    let changed = false;
    for (const accessory of accessories) {
      if (accessory.plugin && accessory.plugin !== 'homebridge-nest-accfactory') continue;
      const info = accessory.services?.find(s =>
        String(s.UUID || '')
          .toUpperCase()
          .startsWith(infoPrefix),
      );
      const serial = info?.characteristics?.find(c =>
        String(c.UUID || '')
          .toUpperCase()
          .startsWith(serialPrefix),
      )?.value;
      if (typeof serial !== 'string' || !serial.length || serial.length > 256) continue;
      const id = createHash('sha256')
        .update('starnest-device:' + String(accessory.UUID || serial))
        .digest('hex');
      const summary = accessorySummary(accessory);
      const capabilities = {
        motion: [17, 18].includes(accessory.category),
        light: /floodlight/i.test(summary.model),
        humidity: /thermostat/i.test(summary.model) && !/^heat link/i.test(summary.model),
      };
      const record = {id, serial, ...summary, capabilities};
      if (JSON.stringify(records.get(id)) !== JSON.stringify(record)) {
        records.set(id, record);
        changed = true;
      }
    }
    if (changed) await save();
    return [...records.values()].map(({serial, ...device}) => {
      const override = findOverride(overrides, serial);
      const presence = /^Home\/Away(?: ·|$)/i.test(device.model);
      return {
        ...device,
        image: presence ? '/devices/home-away.png' : deviceImage(device.model),
        model: presence ? 'Home/Away · Presence sensor' : device.model,
        ...selection(device, config, override),
      };
    });
  }

  async function apply(selections, token) {
    if (!Array.isArray(selections) || !selections.length || selections.length > 500)
      fail(400, 'Choose at least one device change.');
    if (applying) fail(409, 'Device changes are already being applied.');
    const seen = new Set();
    for (const item of selections) {
      if (
        !item ||
        typeof item.id !== 'string' ||
        !records.has(item.id) ||
        typeof item.enabled !== 'boolean' ||
        seen.has(item.id)
      )
        fail(400, 'The device selection is invalid. Refresh and try again.');
      if (item.options !== undefined) {
        if (!item.options || typeof item.options !== 'object' || Array.isArray(item.options))
          fail(400, 'Choose valid device options.');
        for (const [key, value] of Object.entries(item.options)) {
          if (
            !['motion', 'light', 'humidity'].includes(key) ||
            !records.get(item.id).capabilities?.[key] ||
            typeof value !== 'boolean'
          )
            fail(400, 'This device does not support the selected option.');
        }
      }
      seen.add(item.id);
    }
    applying = true;
    try {
      const blocks = await api('/config-editor/plugin/homebridge-nest-accfactory', 'GET', undefined, token);
      if (!Array.isArray(blocks) || blocks.length !== 1)
        fail(409, 'This device selection requires one configured Nest integration.');
      const config = structuredClone(blocks[0]);
      config.devices = editableOverrides(config);
      for (const item of selections) {
        const device = records.get(item.id);
        const {serial} = device;
        let override = findOverride(config.devices, serial);
        // A switch in an older dashboard must not re-share a hidden camera
        // or undo another control. Compare only what the owner saw.
        if (!isDeepStrictEqual(item.previous, selection(device, config, override)))
          fail(409, 'Reload the page to see the latest device choices, then try again.');
        if (!override) {
          override = {serialNumber: serial};
          config.devices.push(override);
        }
        override.exclude = !item.enabled;
        for (const [key, value] of Object.entries(item.options || {})) {
          const fields = {motion: 'starnestExposeMotion', light: 'starnestExposeLight', humidity: 'humiditySensor'};
          override[fields[key]] = value;
        }
      }
      await api('/config-editor/plugin/homebridge-nest-accfactory', 'POST', [config], token);
      try {
        await api('/server/restart', 'PUT', {}, token);
        return {
          ok: true,
          restarting: true,
          message: 'Saved. The bridge is restarting to apply your HomeKit selections.',
        };
      } catch {
        return {ok: true, restarting: false, message: 'Selections saved. Restart the bridge to apply them.'};
      }
    } finally {
      applying = false;
    }
  }
  return {list, apply};
}
