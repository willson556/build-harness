// Windows host mode, per chat (docs/features/packaging.md "Windows host mode"): does THIS chat's claude run on the host (through the
// runner) or in the container? Before 2026-12-15 it was one global answer (runnerOn()). The Concierge now runs in the container when
// that has a Claude login of its own, because its control tools (buildctl) cannot work from a Windows process. Only the TCP (Windows)
// runner does this: with the Unix-socket runner the host and the container share paths and ~/.claude, and nothing changes there.
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { runnerOn, claudeExec } from './runner.mjs';
import { winRunner } from './config.mjs';
import { resumeCwd as resumeCwdOf } from './host-history.mjs';

// The environment a chat's claude gets, from the profile's: the login a chat really runs on. ONE place for it (lib/chat.mjs Live and the
// container-login probe below), so the two cannot drift: CLAUDE_CODE_OAUTH_TOKEN is dropped (it is only ever a spare's), and a spare's
// credential replaces the others (ANTHROPIC_API_KEY beats an OAuth token); an API key goes in as ANTHROPIC_API_KEY. Mutates and returns env.
export function chatEnv(env, pay) {
	delete env.CLAUDE_CODE_OAUTH_TOKEN;
	if (pay?.token) { delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; if (pay.kind === 'api') env.ANTHROPIC_API_KEY = pay.token; else env.CLAUDE_CODE_OAUTH_TOKEN = pay.token; }
	return env;
}
// A credential in a chat's environment (chatEnv's result): an API key or a gateway token.
export const envLogin = (env) => Boolean(env && (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN));

// Is the container's own claude signed in: `claude auth status` run here (never through the runner), with the env a chat would get.
// true / false, or null when it could not be told (an error, a timeout, no claude): never taken for "not logged in". It does not ask the
// server, so a stale credential still reads logged in (the auth-failure fallback in lib/fresh-start.mjs covers that).
async function authStatus(env) {
	const r = await claudeExec(['auth', 'status'], { env, timeout: 15_000, host: false });
	try { return Boolean(JSON.parse(r.stdout).loggedIn); } catch { return null; }
}
let probeFn = authStatus;
export const setAuthProbe = (fn) => { probeFn = fn || authStatus; probes.clear(); }; // tests
// Cached per config folder: an answer 180 s, an error 15 s; served stale while it refreshes in the background, so a wake only ever waits for the very first.
const OK_TTL_MS = 180_000, ERR_TTL_MS = 15_000;
const probes = new Map(); // config dir -> { at, val, p }
export function containerLogin({ env, configDir, now = Date.now() }) {
	const cenv = chatEnv({ ...env }, null);
	if (envLogin(cenv)) return Promise.resolve(true);
	const ask = (e) => Promise.resolve().then(() => probeFn(cenv)).catch(() => null).then((v) => { e.val = v; e.at = now; e.refreshing = false; return v; });
	const hit = probes.get(configDir);
	if (!hit) { const e = { at: now, val: undefined, refreshing: false, p: null }; e.p = ask(e); probes.set(configDir, e); return e.p; }
	if (hit.val === undefined) return hit.p; // the first answer is still on its way
	if (now - hit.at >= (hit.val === null ? ERR_TTL_MS : OK_TTL_MS) && !hit.refreshing) { hit.refreshing = true; ask(hit); } // stale: refreshed behind the answer
	return Promise.resolve(hit.val);
}

// the one question every call site asks: is this chat's claude on the host? `v` is the chat's view; hostRun is set by resolveHostRun
export const onHost = (v) => runnerOn() && v?.hostRun !== false;

const said = new Set();
export const SIGN_IN_HINT = 'docker compose exec -it build claude auth login';
// were the container's credentials written after `at` (ms)? async stat of <config dir>/.credentials.json
async function credsNewer(configDir, at) { try { return (await fsp.stat(path.join(configDir, '.credentials.json'))).mtimeMs > (at || 0); } catch { return false; } }
// Decide for one chat, before its process starts, and remember it on the view. The Concierge's side is kept in its meta (hostSide:
// 'container' | 'host', hostSideAt, hostSideWhy 'auth' when a failed login sent it to the host) so a flapping probe never moves it:
//   - first time: the container if it has a login now, else the host;
//   - the probe could not tell (error, timeout): the stored side, else the host for this wake only; nothing stored, no note;
//   - stored container, no login now: the host for this process, one note;
//   - stored host, a login now: back to the container with a note; after an auth failure only once the credentials file changed since.
//     The Concierge's Scratch is mapped in host mode (the kit sets SCRATCH_DIR under /workspace), so host-history shares its transcript
//     both ways and it keeps its history across the move; a chat whose cwd is not mapped would start fresh on the other side (lib/fresh-start.mjs).
// meta: the chat's store entry; payToken: a spare's credential; upsert(patch): stores meta. Returns the decision (true = host).
export async function resolveHostRun(v, meta, { env, configDir, payToken, upsert, log = console } = {}) {
	if (!runnerOn() || !winRunner()) { v.hostRun = true; return runnerOn(); } // no host mode, or the Unix-socket runner: as before
	if (!meta?.concierge) { v.hostRun = true; return true; }
	const st = payToken ? true : await containerLogin({ env, configDir });
	let side = meta.hostSide;
	if (st === null) { v.hostRun = side !== 'container'; return v.hostRun; }
	if (!side) { side = st ? 'container' : 'host'; upsert?.({ hostSide: side, hostSideAt: Date.now(), hostSideWhy: st ? null : 'login' }); }
	else if (side === 'host' && st && (meta.hostSideWhy !== 'auth' || await credsNewer(configDir, meta.hostSideAt))) {
		side = 'container'; upsert?.({ hostSide: side, hostSideAt: Date.now(), hostSideWhy: null });
		v.emit?.({ t: 'note', text: 'The container has a Claude login now, so the Concierge runs in the container again, with its control tools.' });
	}
	v.hostRun = !(side === 'container' && st);
	if (side === 'container' && !st && !v.sideNoted) { v.sideNoted = true; v.emit?.({ t: 'note', text: 'The container has no Claude login now, so the Concierge runs on the Windows host for now, without its control tools. Sign the container in to bring them back.' }); }
	if (v.hostRun && !said.has('concierge')) { said.add('concierge'); log.error?.(`[host mode] The Concierge runs on the Windows host, without its control tools, because this container has no Claude login of its own. To run it in the container with them, sign in once: ${SIGN_IN_HINT}`); }
	return v.hostRun;
}

// Windows host mode, a chat that runs on the host: is its transcript on disk anywhere (it may sit in a case-alias folder the folder-keyed
// lookup misses), and in which Windows folder spelling must it resume? find(): the transcript's path or null (lib/host-history.mjs
// HostHistory.transcript: only the chat's own folder and its known aliases). Sets v.hostCwd. Anything else: onDisk unchanged, no hostCwd.
export async function hostResume(v, onDisk, find, { resume = resumeCwdOf } = {}) {
	v.hostCwd = undefined;
	if (!runnerOn() || !winRunner() || !onHost(v)) return onDisk;
	const file = await find().catch(() => null);
	if (file) v.hostCwd = (await resume(file, v.cwd).catch(() => null)) || undefined;
	return onDisk || Boolean(file);
}

// wake(): everything host mode decides before a chat's process starts. found: the folder-keyed transcript lookup's answer; returns onDisk.
export async function hostStart(v, meta, found, { fresh, env, configDir, find, upsert }) {
	await resolveHostRun(v, meta, { env, configDir, payToken: v.pay?.token, upsert });
	if (fresh) { v.hostCwd = undefined; return false; } // a new session: no transcript's folder spelling to keep (ask_chat reads hostCwd too)
	return hostResume(v, found, find);
}
