// Only the disposable MediaEngine copy imports this module. No global patching.
import {EventEmitter} from 'node:events';
import {spawn as realSpawn} from 'node:child_process';
import {readFile as realReadFile} from 'node:fs/promises';
import {dirname} from 'node:path';
export * from 'node:fs/promises';

export const process = {env: {}};
export const networkInterfaces = () => ({
  lo: [{family:'IPv4', internal:true, cidr:'127.0.0.1/8'}],
  lab: [
    {family:'IPv4', internal:false, cidr:'192.0.2.10/24'},
    {family:'IPv6', internal:false, cidr:'2001:db8::10/64'},
  ],
});
export const statfs = async () => ({type:0x01021994, bsize:4096, bavail:3_000_000});
export const readFile = (path, ...args) =>
  path === '/proc/meminfo' ? 'MemAvailable: 524288 kB' : realReadFile(path, ...args);

export function spawn(binary, args, opts) {
  if (binary === 'mock-mediamtx') {
    const proc = new EventEmitter();
    proc.env = opts.env;
    proc.kill = () => { queueMicrotask(() => proc.emit('exit', 0)); return true; };
    return proc;
  }
  if (binary !== 'ffmpeg') throw new Error('Unexpected recorder command');
  return realSpawn(binary, ['-nostdin', ...args], {...opts, cwd:dirname(args.at(-1))});
}
