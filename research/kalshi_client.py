"""Minimal signed Kalshi REST client for research scripts (read-only key by default)."""
import os,base64,time,json,sys,urllib.request,urllib.error
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
B='https://api.elections.kalshi.com'
def load(kind):
    if kind=='full': kid=os.environ['KALSHI_FULL_ACCESS_API_KEY_ID']; b64=os.environ['KALSHI_FULL_ACCESS_PRIVATE_KEY_B64']
    else: kid=os.environ['KALSHI_API_KEY_ID']; b64=os.environ['KALSHI_PRIVATE_KEY_B64']
    raw=base64.b64decode(b64)
    if b'BEGIN' not in raw:
        try: return kid,serialization.load_der_private_key(raw,None)
        except Exception: pass
        body=b64.strip()
        for hdr in ('RSA PRIVATE KEY','PRIVATE KEY'):
            pem=f'-----BEGIN {hdr}-----\n'+'\n'.join(body[i:i+64] for i in range(0,len(body),64))+f'\n-----END {hdr}-----\n'
            try: return kid,serialization.load_pem_private_key(pem.encode(),None)
            except Exception: pass
        return kid,serialization.load_der_private_key(raw,None)
    return kid,serialization.load_pem_private_key(raw,None)
def req(kind,method,path,body=None):
    kid,key=load(kind); ts=str(int(time.time()*1000))
    p=path.split('?')[0]
    msg=(ts+method+p).encode()
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    sig=key.sign(msg) if isinstance(key,Ed25519PrivateKey) else key.sign(msg,padding.PSS(mgf=padding.MGF1(hashes.SHA256()),salt_length=padding.PSS.DIGEST_LENGTH),hashes.SHA256())
    h={'KALSHI-ACCESS-KEY':kid,'KALSHI-ACCESS-TIMESTAMP':ts,'KALSHI-ACCESS-SIGNATURE':base64.b64encode(sig).decode(),'Content-Type':'application/json'}
    r=urllib.request.Request(B+path,method=method,headers=h,data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(r,timeout=60) as resp: return resp.status,json.loads(resp.read() or b'{}')
    except urllib.error.HTTPError as e: return e.code,e.read().decode()[:500]
_last=[0.0]
def get(path, kind='ro', min_gap=1.0, tries=6):
    """Paced GET of a /trade-api/v2 path with retry on 429/5xx."""
    for a in range(tries):
        wait=_last[0]+min_gap-time.time()
        if wait>0: time.sleep(wait)
        _last[0]=time.time()
        code,body=req(kind,'GET','/trade-api/v2'+path)
        if code==200 and isinstance(body,dict) and 'error' not in body: return body
        if code in (429,500,502,503,504) or (isinstance(body,dict) and 'error' in body):
            time.sleep(3*(a+1)); continue
        raise RuntimeError(f'{code} {path} {str(body)[:200]}')
    raise RuntimeError(f'gave up {path}')
if __name__=='__main__':
    print(req(sys.argv[1],sys.argv[2],sys.argv[3]))
