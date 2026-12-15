// A software passkey for tests: a P-256 key that answers WebAuthn get() options the way an authenticator does, in simplewebauthn's
// AuthenticationResponseJSON shape (what the page's startAuthentication returns and the vault verifies). ES256 over
// authenticatorData || sha256(clientDataJSON), user presence + verification flags set, a rising sign counter.
//   const pk = makeAuthenticator({ origin: 'https://build.example.com' });   pk.id (credential id), pk.publicKey (a KeyObject), pk.record()
//   const assertion = pk.sign({ challenge, rpId })           // options as build's approve-options / options routes return them
import { generateKeyPairSync, createHash, createSign, randomBytes } from 'node:crypto';

const b64u = (b) => Buffer.from(b).toString('base64url');
export function makeAuthenticator({ origin = 'https://build.example.com', id = b64u(randomBytes(16)) } = {}) {
	const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	let counter = 0;
	const self = {
		id, publicKey, origin,
		// the row build keeps in auth.json for a registered passkey (only id / transports are used for allowCredentials)
		record: () => ({ id, publicKey: b64u(publicKey.export({ type: 'spki', format: 'der' })), counter: 0, transports: ['internal'], deviceName: 'Test passkey', createdAt: Date.now() }),
		// flags: 0x01 user present, 0x04 user verified; override to test refusals
		sign({ challenge, rpId }, { flags = 0x05, type = 'webauthn.get', originOverride, rpIdOverride, bump = true } = {}) {
			if (bump) counter++;
			const clientDataJSON = Buffer.from(JSON.stringify({ type, challenge, origin: originOverride || origin, crossOrigin: false }));
			const ad = Buffer.concat([createHash('sha256').update(rpIdOverride || rpId).digest(), Buffer.from([flags]), Buffer.from([(counter >>> 24) & 255, (counter >>> 16) & 255, (counter >>> 8) & 255, counter & 255])]);
			const signature = createSign('sha256').update(Buffer.concat([ad, createHash('sha256').update(clientDataJSON).digest()])).sign({ key: privateKey, dsaEncoding: 'der' });
			return { id, rawId: id, type: 'public-key', response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(ad), signature: b64u(signature) }, clientExtensionResults: {}, authenticatorAttachment: 'platform' };
		}
	};
	return self;
}
