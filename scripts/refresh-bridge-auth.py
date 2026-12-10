#!/usr/bin/env python3
"""Issue a short local service token without copying Homebridge's signing key."""
import base64,hashlib,hmac,json,os,time,urllib.request
from pathlib import Path
if os.geteuid()!=0:raise SystemExit('Run through the root-owned bridge authorization service.')
source=Path('/var/lib/homebridge/.uix-secrets');secret=json.loads(source.read_text()).get('secretKey')
if not isinstance(secret,str)or len(secret)<32:raise SystemExit('Homebridge signing state is unavailable.')
now=int(time.time());encode=lambda value:base64.urlsafe_b64encode(json.dumps(value,separators=(',',':')).encode()).decode().rstrip('=')
head=encode({'alg':'HS256','typ':'JWT'});body=encode({'service':'starnest-local-portal','admin':True,'instanceId':hashlib.sha256(secret.encode()).hexdigest(),'iat':now,'exp':now+240})
signature=base64.urlsafe_b64encode(hmac.new(secret.encode(),(head+'.'+body).encode(),hashlib.sha256).digest()).decode().rstrip('=');token=head+'.'+body+'.'+signature
accepted=False
for attempt in range(15):
 try:
  req=urllib.request.Request('http://127.0.0.1:8581/api/auth/check',headers={'Authorization':'Bearer '+token})
  with urllib.request.urlopen(req,timeout=2)as response:accepted=response.status==200
  if accepted:break
 except Exception:pass
 time.sleep(1)
if not accepted:raise SystemExit('Local bridge did not accept its short service authorization.')
out=Path('/run/starnest-bridge-auth');out.mkdir(mode=0o750,exist_ok=True);tmp=out/'token.tmp';tmp.write_text(json.dumps({'token':token})+'\n');os.chmod(tmp,0o640);tmp.replace(out/'token.json')
print('Short local bridge authorization refreshed.')
