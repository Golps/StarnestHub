import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';

// The runner checks the pinned files before loading them. Replace only module
// linkage, leaving even private methods intact. This is not a security sandbox.
export function fixture(file, name, bindings) {
  const source = readFileSync(file, 'utf8')
    .replace(/^import [^;]+;/gm, '')
    .replace(/^export \{[^;]+\} from [^;]+;/gm, '')
    .replace(/^export (?:default )?/gm, '');
  const load = compileFunction(source + '\nreturn ' + name + ';', Object.keys(bindings), { filename: file });
  return load(...Object.values(bindings));
}
