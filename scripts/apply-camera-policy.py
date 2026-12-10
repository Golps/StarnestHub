#!/usr/bin/env python3
"""Apply Starnest's minimal camera UI policy to the reviewed pinned plugin."""
import argparse,hashlib,json,os,tempfile
from pathlib import Path
EXPECTED={'camera':'7ce62123a6229a694ed573f3530832cde4c3659a29f00c067e137bc4890bac8d','floodlight':'c001853b07190124dad2fd273db64892055339b68590e9da7a3af6b00231432d','system':'90e5c31a0daed2275104b670789c619c1aa174aedeaf59ec3cfa78bc3f3dac3a'}

def legacy_transform(name,text):
 if name=='camera':
  anchor="    this.motionService = this.addService(this.hap.Service.MotionSensor, '', 1, {});"
  assert text.count(anchor)==1,'Camera source changed'
  return text.replace(anchor,anchor+"\n    // Starnest: retain motion events for HKSV without a separate motion control.\n    this.motionService.setHiddenService(true);")
 if name=='floodlight':
  anchor='  onAdd() {\n    if (this.deviceData?.has_light === true) {'
  assert text.count(anchor)==1 and text.count('    if (this.deviceData?.has_light !== true) {')==1,'Floodlight source changed'
  return text.replace(anchor,"  onAdd() {\n    // Starnest: expose the camera itself; extra light controls are opt-in.\n    const exposeLight = this.deviceData?.has_light === true && process.env.STARNEST_EXPOSE_CAMERA_CONTROLS === '1';\n    if (exposeLight) {").replace('    if (this.deviceData?.has_light !== true) {','    if (!exposeLight) {')
 raise ValueError('Unsupported module')

def transform(name,text):
 if name=='system':
  anchor="            if (trackedDevice === undefined && isFull === true && deviceData?.excluded === true) {"
  assert text.count(anchor)==1,'Device processing source changed'
  added="""            // Starnest: per-device optional HomeKit controls; defaults stay minimal.
            const starnestOptions = this.config?.devices?.find((entry) =>
              typeof entry?.serialNumber === 'string' && entry.serialNumber.toUpperCase() === serialNumber.toUpperCase());
            deviceData.starnestExposeMotion = starnestOptions?.starnestExposeMotion === true;
            deviceData.starnestExposeLight = starnestOptions?.starnestExposeLight === true;

"""
  return text.replace(anchor,added+anchor)
 text=legacy_transform(name,text)
 if name=='camera':return text.replace('this.motionService.setHiddenService(true);','this.motionService.setHiddenService(this.deviceData?.starnestExposeMotion !== true);')
 return text.replace("process.env.STARNEST_EXPOSE_CAMERA_CONTROLS === '1'","this.deviceData?.starnestExposeLight === true")

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--root',default='/var/lib/homebridge/node_modules/homebridge-nest-accfactory');parser.add_argument('--backup',default='/var/lib/homebridge/.starnest-plugin-originals');args=parser.parse_args()
 root=Path(args.root);backup=Path(args.backup)
 if json.loads((root/'package.json').read_text()).get('version')!='0.4.4':raise SystemExit('Plugin version changed; review the policy before updating it.')
 changes=[]
 for name,digest in EXPECTED.items():
  p=root/('dist/system.js' if name=='system' else 'dist/plugins/'+name+'.js');old=p.read_bytes()
  if hashlib.sha256(old).hexdigest()==digest:
   changes.append((p,old,transform(name,old.decode()).encode()))
  else:
   saved=backup/(name+'.js')
   if not saved.exists() or hashlib.sha256(saved.read_bytes()).hexdigest()!=digest:raise SystemExit('Plugin source changed; stopped without modifying files.')
   original=saved.read_bytes();updated=transform(name,original.decode()).encode()
   if b'// Starnest camera performance v1' in old:
    from importlib.util import spec_from_file_location, module_from_spec
    spec=spec_from_file_location('performance',Path(__file__).with_name('apply-camera-performance.py'));module=module_from_spec(spec);spec.loader.exec_module(module)
    expected=(module.transform_system if name=='system' else module.transform_camera)(updated.decode()).encode()
    if b'// Starnest media v1' in old and name=='camera':
     spec=spec_from_file_location('media',Path(__file__).with_name('apply-camera-media.py'));media=module_from_spec(spec);spec.loader.exec_module(media);expected=media.transform_camera(expected.decode()).encode()
    if old==expected:continue
   if old!=updated:
    if name=='system' or old!=legacy_transform(name,original.decode()).encode():raise SystemExit('Plugin source changed; stopped without modifying files.')
    changes.append((p,original,updated))
 for p,old,new in changes:
  backup.mkdir(parents=True,exist_ok=True,mode=0o700);saved=backup/p.name
  if saved.exists() and saved.read_bytes()!=old:raise SystemExit('Existing rollback source differs; stopped.')
  if not saved.exists():saved.write_bytes(old)
  st=p.stat();fd,tmp=tempfile.mkstemp(dir=p.parent,prefix='.starnest-')
  try:
   os.write(fd,new);os.fchmod(fd,st.st_mode&0o777);os.fchown(fd,st.st_uid,st.st_gid);os.close(fd);fd=None;os.replace(tmp,p)
  finally:
   if fd is not None:os.close(fd)
   if os.path.exists(tmp):os.unlink(tmp)
 print('Minimal camera policy applied; optional motion and light controls follow per-device selections; defaults remain hidden.')
if __name__=='__main__':main()
