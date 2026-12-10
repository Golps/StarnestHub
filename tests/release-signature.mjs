import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyRelease} from '../scripts/verify-release.mjs';
const dir=await mkdtemp(join(tmpdir(),'starnest-signature-'));const {privateKey,publicKey}=generateKeyPairSync('ed25519'),data=Buffer.from('Synthetic release');
try{
 await writeFile(dir+'/bundle',data);await writeFile(dir+'/signature',sign(null,data,privateKey).toString('base64'));await writeFile(dir+'/key',publicKey.export({type:'spki',format:'pem'}));
 assert.equal(await verifyRelease(dir+'/bundle',dir+'/signature',dir+'/key'),true);
 await writeFile(dir+'/bundle','Tampered release');await assert.rejects(verifyRelease(dir+'/bundle',dir+'/signature',dir+'/key'),/verification failed/);
 await writeFile(dir+'/bundle',data);await writeFile(dir+'/key',generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'}));await assert.rejects(verifyRelease(dir+'/bundle',dir+'/signature',dir+'/key'),/verification failed/);
 await writeFile(dir+'/signature','invalid');await assert.rejects(verifyRelease(dir+'/bundle',dir+'/signature',dir+'/key'),/encoding/);
}finally{await rm(dir,{recursive:true,force:true});}
console.log('Signed release verification rejects modified archives, untrusted identities and malformed signatures.');
