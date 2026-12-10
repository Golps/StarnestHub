#!/usr/bin/env node
import {readFile,stat} from 'node:fs/promises';
import {createPublicKey,verify} from 'node:crypto';
import {fileURLToPath} from 'node:url';
export async function verifyRelease(bundle,signature,trustedKey){
 if((await stat(bundle)).size>64*1024*1024)throw Error('Release exceeds the permitted size.');
 const encoded=(await readFile(signature,'utf8')).trim();
 if(!/^[A-Za-z0-9+/]{86}==$/.test(encoded))throw Error('Invalid release signature encoding.');
 const key=createPublicKey(await readFile(trustedKey));if(key.asymmetricKeyType!=='ed25519')throw Error('Invalid release identity.');
 if(!verify(null,await readFile(bundle),key,Buffer.from(encoded,'base64')))throw Error('Release signature verification failed.');
 return true;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const [bundle,signature,key='/etc/starnest/release-signing.pub']=process.argv.slice(2);
 if(!bundle||!signature)throw Error('Usage: verify-release.mjs BUNDLE SIGNATURE [PREVIOUSLY_TRUSTED_PUBLIC_KEY]');
 await verifyRelease(bundle,signature,key);console.log('Release signature verified against the trusted key.');
}
