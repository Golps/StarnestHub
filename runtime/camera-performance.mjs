// Bounded, per-camera snapshot work. No credentials, images or identifiers are logged.
export function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function waitForSnapshot(promise, signal, timeoutMs) {
  let timer;
  try {
    return await abortable(Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); })]), signal);
  } finally { clearTimeout(timer); }
}

export class SnapshotRequests {
  #entries = new Map();
  #bytes = 0;
  constructor({ timeoutMs = 7000, reuseMs = 500, maxBytes = 4 * 1024 * 1024, maxEntries = 32 } = {}) {
    Object.assign(this, { timeoutMs, reuseMs, maxBytes, maxEntries });
  }
  async get(key, load) {
    const existing = this.#entries.get(key);
    if (existing?.pending) return existing.pending;
    if (existing?.image && Date.now() - existing.at < this.reuseMs) return existing.image;
    this.#remove(key);
    for (const [other, entry] of this.#entries) {
      if (!entry.pending && (Date.now() - entry.at >= this.reuseMs || this.#entries.size >= this.maxEntries)) this.#remove(other);
    }
    if (this.#entries.size >= this.maxEntries) throw new Error('Snapshot capacity reached');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Snapshot request timeout')), this.timeoutMs);
    const entry = {};
    this.#entries.set(key, entry);
    entry.pending = abortable(Promise.resolve().then(() => load(controller.signal)), controller.signal)
      .then(image => {
        if (Buffer.isBuffer(image) && image.length > 0 && image.length <= this.maxBytes) {
          while (this.#bytes + image.length > this.maxBytes) {
            const oldest = [...this.#entries].find(([id, e]) => id !== key && !e.pending && e.image);
            if (!oldest) break;
            this.#remove(oldest[0]);
          }
          entry.image = image; entry.at = Date.now(); this.#bytes += image.length;
        }
        return image;
      })
      .finally(() => {
        clearTimeout(timer); entry.pending = undefined;
        if (!entry.image) this.#remove(key);
      });
    return entry.pending;
  }
  #remove(key) {
    const entry = this.#entries.get(key);
    if (entry?.image) this.#bytes -= entry.image.length;
    this.#entries.delete(key);
  }
}
