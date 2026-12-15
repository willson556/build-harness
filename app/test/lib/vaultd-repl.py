"""A throwaway build-vault for the desktop test of generated passwords (test/e2e-vault-generate-desktop.mjs): imports vaultd from
$VAULTD_DIR with a temp state dir, plain test storage and the fake Bitwarden CLI (fake_bw.py), serves the real protocol on a temp socket
(every caller treated as `build`), and answers one JSON request per stdin line as `build` (or "_as"), one JSON line back. "_item" answers sha256 hashes of a generated item's password and fields
(never values) so the test can compare them with what the fake site stored. Never point it at the live vault: it only uses its temp dir."""
import hashlib, json, os, shutil, sys, tempfile
D = tempfile.mkdtemp(prefix='vgen-vault-')
VD = os.environ['VAULTD_DIR']
os.environ.update(VAULT_STATE=os.path.join(D, 'state'), VAULT_SOCKET=os.path.join(D, 'vault.sock'), VAULT_USER=os.environ.get('USER', 'ben'),
                  VAULT_EXEC=os.path.join(VD, 'vault-exec'), VAULT_EXEC_DIRECT='1', VAULT_CREDS='plain',
                  VAULT_BW=os.path.join(VD, 'fake_bw.py'), VAULT_BW_SERVER='https://vault.example.test', VAULT_PASSKEYS=os.path.join(D, 'none.json'))
sys.path.insert(0, VD)
import vaultd as v
os.makedirs(v.STATE, mode=0o700); os.makedirs(v.p('bw'), mode=0o700)
CID, CSEC, MPW = 'user.11111111-2222-3333-4444-555555555555', 'fakeClientSecret0123456789abcd', 'test master password'
json.dump({'client_id': CID, 'client_secret': CSEC, 'password': MPW}, open(v.p('bw', 'expect.json'), 'w'))
for n, val in (('bitwarden/master-password', MPW), ('bitwarden/api-client-id', CID), ('bitwarden/api-client-secret', CSEC)):
    v.handle('root', {'op': 'put', 'name': n, 'value': val, 'kind': 'password', 'policy': 'deny-agents'})
h = lambda s: hashlib.sha256(s.encode()).hexdigest()[:16] if s else None
# the real daemon on a temp socket; every caller counts as `build` (this test plays build), so build's own tools talk to it unchanged
import threading
v.identity_of = lambda pid, uid: 'build'
srv = v.Server(v.SOCKET, v.Handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
print(json.dumps({'ready': True, 'state': D, 'socket': v.SOCKET}), flush=True)
for line in sys.stdin:
    req = json.loads(line)
    try:
        if req.get('op') == '_item':
            m = v.get_meta(req['name']); it = v.BW.item(m['item'])
            res = {'ok': True, 'password': h((it.get('login') or {}).get('password')), 'fields': {f['name']: h(f.get('value')) for f in it.get('fields') or []}, 'uris': [u['uri'] for u in it['login'].get('uris') or []], 'username': it['login'].get('username')}
        elif req.get('op') == '_scan':
            # every file of the vault's own state except Bitwarden's store (fake.json) and plain .cred files: does a hash's value appear?
            vals = [f.get('value') for i in json.load(open(v.p('bw', 'fake.json')))['items'].values() for f in (i.get('fields') or [])] + [(i.get('login') or {}).get('password') for i in json.load(open(v.p('bw', 'fake.json')))['items'].values()]
            vals = [x for x in vals if x and len(x) >= 12]
            hits = []
            for root, _, files in os.walk(D):
                for f in files:
                    if f == 'fake.json' or f.endswith('.cred') or not os.path.isfile(os.path.join(root, f)) or f.endswith('.sock'): continue
                    body = open(os.path.join(root, f), 'rb').read().decode('utf-8', 'replace')
                    hits += [f for x in vals if x in body]
            res = {'ok': True, 'checked': len(vals), 'hits': hits}
        else:
            ident = req.pop('_as', 'build')
            res = {'ok': True, **v.handle(ident, req)}
    except v.VaultError as e:
        res = {'ok': False, 'code': e.code, 'error': str(e)}
    print(json.dumps(res), flush=True)
shutil.rmtree(D, ignore_errors=True)
