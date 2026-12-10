#!/usr/bin/env node
import {readFile,writeFile,lstat} from 'node:fs/promises';
import {createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {resolve} from 'node:path';
// Provision the signing key separately. Never generate or replace trust implicitly.
const keyPath=process.env.STARNEST_RELEASE_SIGNING_KEY;
if(!keyPath)throw Error('Set STARNEST_RELEASE_SIGNING_KEY to the protected local Ed25519 key.');
const info=await lstat(keyPath);if(!info.isFile()||info.isSymbolicLink()||(info.mode&0o077))throw Error('Signing key must be a private regular file (0600).');
const key=createPrivateKey(await readFile(keyPath));if(key.asymmetricKeyType!=='ed25519')throw Error('An Ed25519 signing key is required.');
const pinned=createPublicKey(await readFile('security/release-signing.pub'));
if(!createPublicKey(key).export({type:'spki',format:'der'}).equals(pinned.export({type:'spki',format:'der'})))throw Error('Signing key does not match the pinned release identity.');
const bundle=await readFile(resolve('release/starnest.tar.gz'));
await writeFile('release/starnest.sig',sign(null,bundle,key).toString('base64')+'\n');
console.log('Release signed with the pinned Ed25519 identity.');
