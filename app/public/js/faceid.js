// Face ID over a challenge the VAULT issued (stage 2, docs/features/vault.md): shared by the Vault page, the chat's Secrets sheet and the
// approval cards. Build's own sign-in challenge (/api/auth/login/options) is a different thing: the vault would never accept it.
// The page asks build for WebAuthn options (build gets the challenge from the vault), runs the passkey here, and sends the answer back
// with its action; the vault checks the signature against the keys pinned on the server, so nothing here approves anything.
// Does nothing at load.
import { api } from '/js/core.js';
export async function faceSign(options) {
	const WA = window.SimpleWebAuthnBrowser;
	if (!WA?.startAuthentication) throw new Error('Face ID is not available in this browser.');
	try { return await WA.startAuthentication({ optionsJSON: options }); }
	catch (e) { throw e?.name === 'NotAllowedError' ? new Error('Face ID was cancelled. Nothing was changed.') : e; }
}
// POST `optionsUrl` with `optionsBody`: {stage2: false} -> `body` as it is; {stage2: true, options} -> `body` plus the signed `assertion`
export async function signed(optionsUrl, optionsBody, body) {
	const o = await api('POST', optionsUrl, optionsBody);
	return o?.stage2 && o.options ? { ...body, assertion: await faceSign(o.options) } : body;
}
