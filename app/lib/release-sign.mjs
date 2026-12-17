// Release signatures (docs/features/packaging.md "Signed releases"): releases.json and build-<v>.tar.gz.sha256 are signed with an ECDSA P-256 key
// (scripts/release.sh: `openssl dgst -sha256 -sign`, a DER signature); the matching public keys are PEM files in release-keys/ (in the image at
// /opt/build/release-keys, in install.sh and install.ps1 as text). Every trusted key may sign: adding a second PEM is how a key is rotated.
// Pure node:crypto, used by the updater sidecar and the app's own release check.
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const DEFAULT_KEYS_DIR = '/opt/build/release-keys';
// first 16 hex characters of the SHA-256 of the key's SubjectPublicKeyInfo (DER): the "keyId" in releases.json
export const keyIdOf = (key) => crypto.createHash('sha256').update((typeof key === 'string' || Buffer.isBuffer(key) ? crypto.createPublicKey(key) : key).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16);
// [{ id, key }] for every readable P-256 public key (*.pem) in dir; [] when there is none
export async function loadKeys(dir) {
	let names = []; try { names = (await fs.readdir(dir)).filter((n) => n.endsWith('.pem')).sort(); } catch { return []; }
	const out = [];
	for (const n of names) {
		try {
			const key = crypto.createPublicKey(await fs.readFile(path.join(dir, n)));
			if (key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1') out.push({ id: keyIdOf(key), key, file: n });
		} catch { /* not a key: skipped */ }
	}
	return out;
}
// true when sig (DER) is a valid ECDSA/SHA-256 signature of data by one of the keys; the key named by keyId is tried first
export function verifySig(keys, data, sig, keyId = '') {
	if (!Buffer.isBuffer(sig) || !sig.length || sig.length > 80) return false;
	const order = [...keys.filter((k) => k.id === keyId), ...keys.filter((k) => k.id !== keyId)];
	for (const k of order) { try { if (crypto.verify('sha256', data, k.key, sig)) return true; } catch { /* a malformed signature is just not valid */ } }
	return false;
}
// what a client does with a downloaded file and its .sig: the data, or an Error saying why not
export function requireSigned(keys, data, sig, what, keyId = '') {
	if (!keys.length) throw new Error('this install has no release keys, so no release can be checked (reinstall from a current release)');
	if (!sig) throw new Error(`${what} has no signature: refusing an unsigned release`);
	if (!verifySig(keys, data, sig, keyId)) throw new Error(`the signature of ${what} is not from a trusted release key: refusing it`);
	return data;
}
