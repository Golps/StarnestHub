#!/usr/bin/env python3
"""Attach optional local media outputs to exact, reviewed Nest source."""
import argparse,hashlib,importlib.util,json,os,tempfile
from pathlib import Path
BASE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('performance',BASE/'apply-camera-performance.py');performance=importlib.util.module_from_spec(spec);spec.loader.exec_module(performance)
MARKER='// Starnest media v1'
def transform_camera(text):
 change=performance.replace_once
 text=change(text,"'use strict';","'use strict';\n"+MARKER+"\nimport { CameraMedia } from '../starnest-camera-media.mjs';")
 anchor='    this.addTimer(TIMERS.CAMERA_EVENTS.name, { interval: TIMERS.CAMERA_EVENTS.interval });'
 text=change(text,anchor,anchor+'\n    this.starnestMedia ??= new CameraMedia(this);')
 text=change(text,'  async onRemove() {','  async onRemove() {\n    await this.starnestMedia?.stop();\n    this.starnestMedia = undefined;')
 text=change(text,'  async onShutdown() {','  async onShutdown() {\n    await this.starnestMedia?.stop();')
 anchor='    // Process camera events, the most recent event is first'
 text=change(text,anchor,'    void this.starnestMedia?.events(deviceData.events);\n\n'+anchor)
 return text

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--root',default='/var/lib/homebridge/node_modules/homebridge-nest-accfactory');parser.add_argument('--backup',default='/var/lib/homebridge/.starnest-plugin-originals');parser.add_argument('--rollback',action='store_true');args=parser.parse_args()
 root=Path(args.root);saved=Path(args.backup)/'camera.js';policy=performance.policy
 if json.loads((root/'package.json').read_text())['version']!='0.4.4' or not saved.exists() or hashlib.sha256(saved.read_bytes()).hexdigest()!=policy.EXPECTED['camera']:raise SystemExit('Verified pinned source required')
 base=performance.transform_camera(policy.transform('camera',saved.read_text()));updated=transform_camera(base);target=root/'dist/plugins/camera.js';current=target.read_text()
 if current not in [base,updated]:raise SystemExit('Installed camera source differs; refusing media patch')
 changes=[] if args.rollback else [(root/'dist/starnest-camera-media.mjs',(BASE.parent/'runtime/camera-media.mjs').read_bytes()),(root/'dist/starnest-media-common.mjs',(BASE.parent/'runtime/media-common.mjs').read_bytes())]
 changes.append((target,(base if args.rollback else updated).encode()))
 for path,data in changes:
  if path.exists() and path.read_bytes()==data:continue
  fd,tmp=tempfile.mkstemp(dir=path.parent,prefix='.starnest-')
  try:
   with os.fdopen(fd,'wb') as out:out.write(data);out.flush();os.fsync(out.fileno())
   owner=path.stat() if path.exists() else path.parent.stat();os.chown(tmp,owner.st_uid,owner.st_gid);os.chmod(tmp,0o644);os.replace(tmp,path)
  finally:
   if os.path.exists(tmp):os.unlink(tmp)
 print('Optional camera media integration '+('removed.' if args.rollback else 'installed.'))
if __name__=='__main__':main()
