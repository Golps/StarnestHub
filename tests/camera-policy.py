"""Verify the current policy against the pinned public plugin, without local snapshots."""
import hashlib,importlib.util,io,json,subprocess,tarfile,tempfile,urllib.request
from pathlib import Path
spec=importlib.util.spec_from_file_location('policy','scripts/apply-camera-policy.py');policy=importlib.util.module_from_spec(spec);spec.loader.exec_module(policy)
url='https://registry.npmjs.org/homebridge-nest-accfactory/-/homebridge-nest-accfactory-0.4.4.tgz'
with urllib.request.urlopen(url,timeout=60) as response:data=response.read()
with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as archive,tempfile.TemporaryDirectory(prefix='starnest-policy-') as temp:
 root=Path(temp)/'plugin';backup=Path(temp)/'rollback';(root/'dist/plugins').mkdir(parents=True);backup.mkdir();(root/'package.json').write_text(json.dumps({'version':'0.4.4'}))
 originals={}
 for name,digest in policy.EXPECTED.items():
  relative='dist/system.js' if name=='system' else 'dist/plugins/'+name+'.js';original=archive.extractfile('package/'+relative).read();assert hashlib.sha256(original).hexdigest()==digest,'Published plugin source changed';originals[name]=original
  target=root/relative;target.write_bytes(original if name=='system' else policy.legacy_transform(name,original.decode()).encode())
  if name!='system':(backup/(name+'.js')).write_bytes(original)
 for _ in range(2):subprocess.run(['python3','scripts/apply-camera-policy.py','--root',str(root),'--backup',str(backup)],check=True,capture_output=True)
 for name,original in originals.items():
  relative='dist/system.js' if name=='system' else 'dist/plugins/'+name+'.js';changed=(root/relative).read_text();assert changed==policy.transform(name,original.decode())
  if name=='camera':
   for required in ['this.hap.Characteristic.Active, true','new this.hap.DoorbellController','new this.hap.CameraController','setHiddenService(this.deviceData?.starnestExposeMotion !== true)']:assert required in changed
  elif name=='floodlight':assert 'if (!exposeLight)' in changed and 'this.removeService(this.lightService)' in changed
  else:assert 'starnestOptions?.starnestExposeMotion === true' in changed
  try:policy.transform(name,'unrecognized source')
  except AssertionError:pass
  else:raise AssertionError('Source drift was not rejected')
print('Pinned-source policy, recording/doorbell controller preservation, upgrade, idempotence, and source-drift checks passed.')
# Performance policy is composed after the minimal UI policy, without disturbing recording.
with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as archive,tempfile.TemporaryDirectory(prefix='starnest-performance-') as temp:
 root=Path(temp)/'plugin';backup=Path(temp)/'rollback';(root/'dist/plugins').mkdir(parents=True);backup.mkdir();(root/'package.json').write_text(json.dumps({'version':'0.4.4'}))
 for name,digest in policy.EXPECTED.items():
  relative='dist/system.js' if name=='system' else 'dist/plugins/'+name+'.js';original=archive.extractfile('package/'+relative).read();(root/relative).write_bytes(original)
 subprocess.run(['python3','scripts/apply-camera-policy.py','--root',str(root),'--backup',str(backup)],check=True,capture_output=True)
 for _ in range(2):
  for script in ['apply-camera-performance.py','apply-camera-policy.py']:
   subprocess.run(['python3','scripts/'+script,'--root',str(root),'--backup',str(backup)],check=True,capture_output=True)
 for rel in ['dist/system.js','dist/plugins/camera.js','dist/starnest-performance.mjs']:
  source=root/rel
  subprocess.run(['node','--check',str(source)],check=True,capture_output=True)
 camera=(root/'dist/plugins/camera.js').read_text();system=(root/'dist/system.js').read_text()
 original=archive.extractfile('package/dist/plugins/camera.js').read().decode()
 def recording(text):return text.split('async *handleRecordingStreamRequest(sessionID) {')[1].split('async handleSnapshotRequest')[0]
 assert recording(camera)==recording(original),'HKSV recording pipeline must remain unchanged'
 assert camera.count("'-probesize', '131072', '-analyzeduration', '1000000'")==1
 assert 'signal,' in system and 'waitForSnapshot(waitForSnapshotUpdate, signal' in system
 subprocess.run(['python3','scripts/apply-camera-performance.py','--rollback','--root',str(root),'--backup',str(backup)],check=True,capture_output=True)
 assert (root/'dist/system.js').read_text()==policy.transform('system',(backup/'system.js').read_text())
 subprocess.run(['python3','scripts/apply-camera-performance.py','--root',str(root),'--backup',str(backup)],check=True,capture_output=True)
 target=root/'dist/system.js';target.write_text(target.read_text()+'\n// unknown change\n');before=(root/'dist/plugins/camera.js').read_bytes()
 result=subprocess.run(['python3','scripts/apply-camera-performance.py','--root',str(root),'--backup',str(backup)],capture_output=True)
 assert result.returncode!=0 and before==(root/'dist/plugins/camera.js').read_bytes()
print('Performance policy composition, idempotence, syntax, recording isolation and drift refusal passed.')
# Optional media hooks compose with both existing policies and preserve recording implementation.
with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as archive,tempfile.TemporaryDirectory(prefix='starnest-media-policy-') as temp:
 root=Path(temp)/'plugin';backup=Path(temp)/'rollback';(root/'dist/plugins').mkdir(parents=True);backup.mkdir();(root/'package.json').write_text(json.dumps({'version':'0.4.4'}))
 for name in policy.EXPECTED:
  relative='dist/system.js' if name=='system' else 'dist/plugins/'+name+'.js';(root/relative).write_bytes(archive.extractfile('package/'+relative).read())
 for script in ['apply-camera-policy.py','apply-camera-performance.py','apply-camera-media.py','apply-camera-policy.py','apply-camera-performance.py','apply-camera-media.py']:
  subprocess.run(['python3','scripts/'+script,'--root',str(root),'--backup',str(backup)],check=True,capture_output=True)
 camera=(root/'dist/plugins/camera.js').read_text();assert camera.count('new CameraMedia(this)')==1;assert 'void this.starnestMedia?.events(deviceData.events)' in camera
 original=archive.extractfile('package/dist/plugins/camera.js').read().decode();assert recording(camera)==recording(original)
 for rel in ['dist/plugins/camera.js','dist/starnest-camera-media.mjs','dist/starnest-media-common.mjs']:subprocess.run(['node','--check',str(root/rel)],check=True,capture_output=True)
 subprocess.run(['python3','scripts/apply-camera-media.py','--rollback','--root',str(root),'--backup',str(backup)],check=True,capture_output=True)
 subprocess.run(['python3','scripts/apply-camera-performance.py','--rollback','--root',str(root),'--backup',str(backup)],check=True,capture_output=True)
print('Media hook composition, reinstallation, recording isolation and reversible rollback passed.')
