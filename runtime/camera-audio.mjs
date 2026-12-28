// Decode a WebRTC camera's Opus sound only for an output that plays or records it.
// Accfactory 0.4.4 decodes every packet on arrival. A camera with Apple Home recording
// switched on streams all day, so that work never stops on a small hub.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const FRAME_BYTES = 4; // 16-bit stereo, the format 0.4.4 promises its outputs
const packets = new WeakMap(); // retained packet -> size of the PCM it stands for
const decoders = new WeakMap(); // output -> its own decoder, because Opus frames build on each other

// The first byte of a packet gives its duration (RFC 6716, section 3.1).
export function pcmLength(packet) {
  if (!Buffer.isBuffer(packet) || packet.length === 0) return 0;
  const config = packet[0] >> 3;
  const code = packet[0] & 3;
  const samples = config < 12 ? [480, 960, 1920, 2880][config & 3]
    : config < 16 ? [480, 960][config & 1]
      : [120, 240, 480, 960][config & 3];
  const frames = code === 0 ? 1 : code < 3 ? 2 : packet.length > 1 ? packet[1] & 63 : 0;
  return samples * frames > 5760 ? 0 : samples * frames * FRAME_BYTES; // At most 120 ms.
}

// Keep a packet undecoded. An invalid one is dropped here, as a failed decode was.
export function retainOpus(packet) {
  const length = pcmLength(packet);
  if (length === 0) return undefined;
  const kept = Buffer.from(packet); // Do not hold on to the whole network datagram.
  packets.set(kept, length);
  return kept;
}

export function silence(data) {
  return Buffer.alloc(packets.get(data) ?? data.length);
}

export function pcmFor(output, data) {
  const length = packets.get(data);
  if (length === undefined) {
    // Already PCM, such as muted sound. Start afresh afterwards, so nothing from before a mute is heard.
    decoders.delete(output);
    return data;
  }
  let decoder = decoders.get(output);
  if (decoder === undefined) {
    const { Decoder } = require('@evan/opus'); // Installed with the plugin; loaded when sound is first used.
    decoders.set(output, decoder = new Decoder({ channels: 2, sample_rate: 48000 }));
  }
  try {
    const pcm = decoder.decode(data);
    if (pcm.length > 0) return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  } catch {
    decoders.delete(output);
  }
  return Buffer.alloc(length); // Keep the recording's sound and picture together.
}
