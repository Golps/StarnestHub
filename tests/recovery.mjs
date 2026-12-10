import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes,createHash} from 'node:crypto';
import {consumeRecoveryCode} from '../portal/recovery.mjs';
const dir=await mkdtemp(join(tmpdir(),'starnest-recovery-test-'));
const code=randomBytes(32).toString('base64url'), digest=createHash('sha256').update(code).digest('hex');
const path=join(dir,'recovery-code.json');
try{
 await writeFile(path,JSON.stringify({digest,expires:101000}));
 assert.equal(await consumeRecoveryCode(dir,'incorrect',100000),false);
 assert.equal(await consumeRecoveryCode(dir,code,101000),false);
 const results=await Promise.all(Array.from({length:8},()=>consumeRecoveryCode(dir,code,100000)));
 assert.equal(results.filter(Boolean).length,1);
 assert.equal(await consumeRecoveryCode(dir,code,100000),false);
 await writeFile(path,JSON.stringify({digest,expires:1000001}));
 assert.equal(await consumeRecoveryCode(dir,code,100000),false);
 console.log('Recovery code: expiry, invalid code, concurrent one-use and replay checks passed.');
}finally{await rm(dir,{recursive:true,force:true});}
