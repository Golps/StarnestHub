#!/usr/bin/env python3
"""Apply a reversible performance patch to exact reviewed plugin sources."""
import argparse,hashlib,json,os,tempfile
from pathlib import Path
import importlib.util
BASE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('camera_policy',BASE/'apply-camera-policy.py');policy=importlib.util.module_from_spec(spec);spec.loader.exec_module(policy)
MARKER='// Starnest camera performance v1'
def replace_once(text,old,new):
 if text.count(old)!=1:raise ValueError('Pinned source changed; refusing performance patch')
 return text.replace(old,new)
def transform_system(text):
 text=replace_once(text,"'use strict';","'use strict';\n"+MARKER+"\nimport { SnapshotRequests, abortable, waitForSnapshot } from './starnest-performance.mjs';")
 # Module instance per plugin process; keys include the owning connection.
 text=replace_once(text,'const SNAPSHOT_TIMEOUT = 7000;', 'const starnestSnapshots = new SnapshotRequests();')
 old='''await Promise.race([
            this.#getCameraSnapshot(uuid, nest_google_device_uuid),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Snapshot request timeout')), SNAPSHOT_TIMEOUT)),
          ])'''
 text=replace_once(text,old,"await starnestSnapshots.get(uuid + ':' + nest_google_device_uuid, (signal) => this.#getCameraSnapshot(uuid, nest_google_device_uuid, signal))")
 text=replace_once(text,'async #getCameraSnapshot(uuid, nest_google_device_uuid) {','async #getCameraSnapshot(uuid, nest_google_device_uuid, signal) {')
 text=replace_once(text,'timeout: SNAPSHOT_FETCH_TIMEOUT,','timeout: SNAPSHOT_FETCH_TIMEOUT,\n          signal,')
 text=replace_once(text,"let grpcResult = await connection.grpcTransport.command('nestlabs.gateway.v1.', 'ResourceApi', 'SendCommand', {","let grpcResult = await abortable(connection.grpcTransport.command('nestlabs.gateway.v1.', 'ResourceApi', 'SendCommand', {")
 anchor="""type_url: 'type.nestlabs.com/nest.trait.product.camera.UploadLiveImageTrait.UploadLiveImageRequest',
                value: {},
              },
            },
          ],
        });"""
 text=replace_once(text,anchor,anchor[:-2]+'), signal);')
 text=replace_once(text,'await Promise.race([waitForSnapshotUpdate, new Promise((resolve) => setTimeout(resolve, SNAPSHOT_WAIT_TIMEOUT))]);','await waitForSnapshot(waitForSnapshotUpdate, signal, SNAPSHOT_WAIT_TIMEOUT);')
 return text

def transform_camera(text):
 text=replace_once(text,"'use strict';","'use strict';\n"+MARKER)
 # Only the live-view input changes. HKSV recording retains its existing probe/encoding path.
 anchor='''...(this.deviceData?.ffmpeg?.transcode === true ? [] : ['-use_wallclock_as_timestamps', '1']),'''
 text=replace_once(text,anchor,anchor+"\n        // Raw H264 has known framing; bound startup inspection instead of FFmpeg's 5s default.\n        '-probesize', '131072', '-analyzeduration', '1000000',")
 # Ensure any unexpected upstream exception still completes HomeKit's callback.
 anchor='''let response = await this.get({ uuid: this.deviceData.nest_google_device_uuid, camera_snapshot: Buffer.alloc(0) });'''
 text=replace_once(text,anchor,"let response;\n      try { response = await this.get({ uuid: this.deviceData.nest_google_device_uuid, camera_snapshot: Buffer.alloc(0) }); }\n      catch { return callback(new Error('Unable to obtain Camera/Doorbell snapshot')); }")
 return text

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--root',default='/var/lib/homebridge/node_modules/homebridge-nest-accfactory');parser.add_argument('--backup',default='/var/lib/homebridge/.starnest-plugin-originals');parser.add_argument('--rollback',action='store_true');args=parser.parse_args()
 root=Path(args.root);backup=Path(args.backup)
 if json.loads((root/'package.json').read_text())['version']!='0.4.4':raise SystemExit('Plugin version changed; review performance patch')
 changes=[]
 for name,transform in [('system',transform_system),('camera',transform_camera)]:
  p=root/('dist/system.js' if name=='system' else 'dist/plugins/camera.js');saved=backup/(name+'.js')
  if not saved.exists() or hashlib.sha256(saved.read_bytes()).hexdigest()!=policy.EXPECTED[name]:raise SystemExit('Verified original rollback source required; apply camera policy first')
  expected=policy.transform(name,saved.read_text());updated=transform(expected);current=p.read_text()
  if '// Starnest media v1' in current and name=='camera':
   spec=importlib.util.spec_from_file_location('media',BASE/'apply-camera-media.py');media=importlib.util.module_from_spec(spec);spec.loader.exec_module(media)
   if current!=media.transform_camera(updated):raise SystemExit('Installed media source differs')
   if args.rollback:raise SystemExit('Remove media integration before rolling back performance')
   continue
  if current not in [expected,updated]:raise SystemExit('Installed source differs; stopped without changes')
  changes.append((p,(expected if args.rollback else updated).encode()))
 helper=BASE.parent/'runtime/camera-performance.mjs'
 if not args.rollback:changes.insert(0,(root/'dist/starnest-performance.mjs',helper.read_bytes()))
 for target,data in changes:
  if target.exists() and target.read_bytes()==data:continue
  fd,temp=tempfile.mkstemp(dir=target.parent,prefix='.starnest-')
  try:
   with os.fdopen(fd,'wb') as out:out.write(data);out.flush();os.fsync(out.fileno())
   os.chmod(temp,0o644);owner=target.stat() if target.exists() else target.parent.stat();os.chown(temp,owner.st_uid,owner.st_gid);os.replace(temp,target)
  finally:
   if os.path.exists(temp):os.unlink(temp)
 print('Camera performance policy rolled back.' if args.rollback else 'Camera performance policy applied: shared snapshots, cancellation, bounded live startup probing.')
if __name__=='__main__':main()
