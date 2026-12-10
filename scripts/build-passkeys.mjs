// Rebuild the vendored verifier from pinned public npm inputs. Does not read account state.
import {readFile,writeFile,mkdir,copyFile,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url)),work=join(root,'work/security-deps');
await mkdir(work,{recursive:true});for(const name of ['package.json','package-lock.json'])await copyFile(join(root,'scripts/passkeys',name),join(work,name));
if(!process.argv.includes('--installed'))execFileSync('npm',['ci','--prefix',work,'--ignore-scripts','--no-audit','--no-fund'],{stdio:'inherit'});
await writeFile(join(work,'entry.mjs'),"export {generateRegistrationOptions,verifyRegistrationResponse,generateAuthenticationOptions,verifyAuthenticationResponse} from '@simplewebauthn/server';\n");
const {build}=await import(pathToFileURL(join(work,'node_modules/esbuild/lib/main.js')));
await build({absWorkingDir:work,entryPoints:['entry.mjs'],bundle:true,format:'esm',platform:'node',target:'node22',outfile:join(root,'portal/vendor/webauthn.mjs'),legalComments:'inline',sourcemap:false,minify:true});
const bundlePath=join(root,'portal/vendor/webauthn.mjs');await writeFile(bundlePath,(await readFile(bundlePath,'utf8')).replace(/\r\n/g,'\n').split('\n').map(line=>line.trimEnd()).join('\n'));
const lock=JSON.parse(await readFile(join(work,'package-lock.json'),'utf8'));const packages=[];const licenses=[];
for(const path of Object.keys(lock.packages).sort()){
 if(!path||path==='node_modules/esbuild'||path.startsWith('node_modules/@esbuild/'))continue;
 const item=lock.packages[path],directory=join(work,path),meta=JSON.parse(await readFile(join(directory,'package.json'),'utf8'));const files=(await readdir(directory)).filter(name=>/^licen[sc]e(?:\.|$)/i.test(name));if(!files.length)throw Error('License missing for '+meta.name);
 packages.push({name:meta.name,version:meta.version,integrity:item.integrity});licenses.push(meta.name+' '+meta.version+'\n'+(await Promise.all(files.map(name=>readFile(join(directory,name),'utf8')))).join('\n'));
}
await writeFile(join(root,'portal/vendor/webauthn.LICENSE'),licenses.join('\n\n'+'='.repeat(72)+'\n\n').replace(/\r\n/g,'\n').split('\n').map(line=>line.trimEnd()).join('\n'));
const bundle=await readFile(join(root,'portal/vendor/webauthn.mjs'));await writeFile(join(root,'runtime/webauthn-dependency.json'),JSON.stringify({name:'@simplewebauthn/server',version:'14.0.3',source:'https://github.com/MasterKale/SimpleWebAuthn',bundleSha256:createHash('sha256').update(bundle).digest('hex'),packages},null,2)+'\n');console.log('Passkey verifier and dependency licenses rebuilt from pinned inputs.');
