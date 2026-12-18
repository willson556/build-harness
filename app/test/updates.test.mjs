// Updates: the pure parts (version order, channel addresses, quiet hours, history and rollback bookkeeping, runner-changed detection,
// .env editing), the app-side manager with a fake updater and release list, and the updater sidecar's HTTP face. No Docker here: the real
// thing is test/e2e-updater.mjs. node --test app/test/updates.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { cmpVersion, parseVersion, indexUrl, bundleUrl, parseSha, pickUpdate, notesOf, parseWindow, inWindow, nextWindowStart, decideApply, applyResult, addHistory, markBad, newState,
	runnerChanged, runnerNotice, envGet, envSet, composeFiles, hostModeOf, windowsOf, tagMoves, HISTORY_MAX } from '../lib/updates-core.mjs';
import { Updates } from '../lib/updates.mjs';
import { updatesConfig } from '../lib/config.mjs';

test('versions compare by date then counter, numerically', () => {
	assert.equal(cmpVersion('2026.12.15-2', '2026.12.15-10'), -1);
	assert.equal(cmpVersion('2026.12.16-1', '2026.12.15-9'), 1);
	assert.equal(cmpVersion('2026.12.15-3', '2026.12.15-3'), 0);
	assert.equal(cmpVersion('dev', '2026.12.15-3'), null);
	assert.deepEqual(parseVersion('2026.01.02-3'), [2026, 1, 2, 3]);
});
test('channel addresses: stable = latest release, edge = raw main; bundle under download/v<version>', () => {
	const o = { base: 'https://h/o/r/releases/', raw: 'https://raw/o/r/main' };
	assert.equal(indexUrl('stable', o), indexUrl('edge', o), 'both channels read the one signed index on main (releases are immutable, 2026-12-18)');
	assert.equal(indexUrl('edge', o), 'https://raw/o/r/main/releases.json');
	assert.throws(() => indexUrl('beta', o)); assert.throws(() => indexUrl('edge', { base: 'x' }));
	assert.deepEqual(bundleUrl('2026.12.15-3', o), { name: 'build-2026.12.15-3.tar.gz', tar: 'https://h/o/r/releases/download/v2026.12.15-3/build-2026.12.15-3.tar.gz', sha: 'https://h/o/r/releases/download/v2026.12.15-3/build-2026.12.15-3.tar.gz.sha256' });
	assert.throws(() => bundleUrl('../x', o));
	assert.equal(parseSha(`${'AB'.repeat(32)}  build.tar.gz\n`), 'ab'.repeat(32)); assert.equal(parseSha('nope'), null);
});
const INDEX = { channels: { edge: '2026.12.16-1', stable: '2026.12.15-2' }, releases: [{ version: '2026.12.16-1', date: '2026-12-16', changes: ['New thing'] }, { version: '2026.12.15-2', date: '2026-12-15', changes: [] }] };
test('pickUpdate: newer than running, in the list, not rolled back from', () => {
	assert.equal(pickUpdate({ current: '2026.12.15-1', channel: 'stable', index: INDEX }).version, '2026.12.15-2');
	assert.equal(pickUpdate({ current: '2026.12.15-1', channel: 'edge', index: INDEX }).changes[0], 'New thing');
	assert.equal(pickUpdate({ current: '2026.12.16-1', channel: 'edge', index: INDEX }), null);
	assert.equal(pickUpdate({ current: '2026.12.16-1', channel: 'stable', index: INDEX }), null, 'stable older than an edge install: wait');
	assert.equal(pickUpdate({ current: '2026.12.15-1', channel: 'edge', index: INDEX, bad: ['2026.12.16-1'] }), null);
	assert.equal(pickUpdate({ current: 'abc12345', channel: 'edge', index: INDEX }), null, 'a native install is never updated');
	assert.equal(pickUpdate({ current: '2026.12.15-1', channel: 'edge', index: { channels: { edge: '2026.12.20-1' }, releases: [] } }), null, 'named but not listed');
	assert.deepEqual(notesOf(INDEX, '2026.12.16-1'), ['New thing']);
});
const at = (h, m = 0) => new Date(2026, 11, 16, h, m);
test('update window: wraps midnight, "any" has none', () => {
	assert.deepEqual(parseWindow('01:00-06:00'), { from: 60, to: 360 });
	assert.equal(parseWindow('any'), null); assert.equal(parseWindow('25:00-03:00'), undefined); assert.equal(parseWindow('x'), undefined);
	assert.equal(inWindow(at(1), '01:00-06:00'), true); assert.equal(inWindow(at(6), '01:00-06:00'), false); assert.equal(inWindow(at(5, 59), '01:00-06:00'), true);
	assert.equal(inWindow(at(23, 30), '22:00-02:00'), true); assert.equal(inWindow(at(3), '22:00-02:00'), false); assert.equal(inWindow(at(3), 'any'), false);
	const n = nextWindowStart(at(10), '01:00-06:00'); assert.equal(n.getDate(), 17); assert.equal(n.getHours(), 1);
	assert.equal(nextWindowStart(at(0, 30), '01:00-06:00').getDate(), 16);
	assert.equal(nextWindowStart(at(2), '01:00-06:00').getTime(), at(2).getTime());
	assert.equal(nextWindowStart(at(2), 'any'), null);
});
test('decideApply: window or 30 idle minutes; Update now skips the window; modes and pause', () => {
	const base = { mode: 'auto', paused: false, now: at(12), windowSpec: '01:00-06:00', idleMs: 0, idleMin: 30 };
	assert.equal(decideApply(base).go, false);
	assert.equal(decideApply({ ...base, now: at(2) }).go, true);
	assert.equal(decideApply({ ...base, idleMs: 29 * 60_000 }).go, false);
	assert.equal(decideApply({ ...base, idleMs: 30 * 60_000 }).go, true);
	assert.equal(decideApply({ ...base, idleMs: null }).go, false);
	assert.equal(decideApply({ ...base, force: true }).go, true);
	assert.equal(decideApply({ ...base, now: at(2), paused: true }).go, false);
	assert.equal(decideApply({ ...base, force: true, paused: true }).go, true, 'asked for by hand');
	assert.equal(decideApply({ ...base, now: at(2), mode: 'notify' }).go, false);
	assert.equal(decideApply({ ...base, force: true, mode: 'notify' }).go, true);
	assert.equal(decideApply({ ...base, force: true, mode: 'off' }).go, false);
	assert.equal(decideApply({ ...base, windowSpec: 'any', idleMs: 31 * 60_000 }).go, true);
});
test('history and rollback bookkeeping', () => {
	let s = newState();
	s = applyResult(s, { ok: true, from: 'A-1', to: '2026.12.16-1', hostMode: true, runnerChanged: ['runner/windows/build-runner.mjs'] }, { changes: ['x'], now: 5 });
	assert.equal(s.history[0].type, 'updated'); assert.deepEqual(s.whatsNew.changes, ['x']); assert.equal(s.notices.runner.files.length, 1); assert.equal(s.bad.length, 0);
	s = applyResult(s, { ok: false, rolledBack: true, from: '2026.12.16-1', to: '2026.12.16-2', reason: 'healthz did not answer' }, { now: 6 });
	assert.equal(s.history[0].type, 'rolled back'); assert.match(s.history[0].reason, /healthz/); assert.deepEqual(s.bad, ['2026.12.16-2']);
	assert.equal(s.applying, null); assert.equal(s.phase, 'idle');
	const r = applyResult(newState(), { ok: true, from: 'a', to: 'b', hostMode: false, runnerChanged: ['x'] });
	assert.equal(r.notices.runner, undefined, 'a sandboxed install has no runner to restart');
	let h = newState(); for (let i = 0; i < HISTORY_MAX + 5; i++) h = addHistory(h, { type: 'updated', to: String(i) }); assert.equal(h.history.length, HISTORY_MAX); assert.equal(h.history[0].to, String(HISTORY_MAX + 4));
	assert.deepEqual(markBad(markBad(newState(), 'a'), 'a').bad, ['a']);
});
test('runner change detection', () => {
	const o = { 'runner/windows/build-runner.mjs': 'aa', 'runner/build-runner': 'bb' };
	assert.deepEqual(runnerChanged(o, { ...o }), []);
	assert.deepEqual(runnerChanged(o, { ...o, 'runner/windows/build-runner.mjs': 'cc' }), ['runner/windows/build-runner.mjs']);
	assert.deepEqual(runnerChanged(o, { ...o, 'runner/install-runner.sh': 'dd' }), ['runner/install-runner.sh'], 'added by the release');
	assert.deepEqual(runnerChanged(o, { 'runner/build-runner': 'bb' }), [], 'a file the new bundle lacks is not a change');
	assert.match(runnerNotice(['x'], { windows: true }), /Windows runner changed: re-run install\.ps1 \(or restart the build-runner task\)/);
	assert.match(runnerNotice(['x'], { windows: false }), /install\.sh/); assert.equal(runnerNotice([], { windows: true }), null);
});
test('.env editing keeps comments, order and line endings; COMPOSE_FILE separators', () => {
	const t = '# c\nBUILD_TAG=2026.12.15-1\n#UPDATE_CHANNEL=stable\nCOMPOSE_FILE=compose.yaml;compose.windows.yaml\n';
	assert.equal(envGet(t, 'BUILD_TAG'), '2026.12.15-1'); assert.equal(envGet(t, 'UPDATE_CHANNEL'), undefined);
	assert.equal(envSet(t, 'BUILD_TAG', 'v2'), t.replace('2026.12.15-1', 'v2'));
	assert.match(envSet(t, 'UPDATE_CHANNEL', 'edge'), /\nUPDATE_CHANNEL=edge\nCOMPOSE_FILE/);
	assert.ok(envSet(t, 'NEW', '1').endsWith('NEW=1\n'));
	assert.equal(envSet('A=1\r\nB=2\r\n', 'B', '3'), 'A=1\r\nB=3\r\n');
	assert.deepEqual(composeFiles('compose.yaml;compose.windows.yaml'), { files: ['compose.yaml', 'compose.windows.yaml'], sep: ';' });
	assert.deepEqual(composeFiles('compose.yaml:compose.host.yaml'), { files: ['compose.yaml', 'compose.host.yaml'], sep: ':' });
	assert.deepEqual(composeFiles(''), { files: ['compose.yaml'], sep: ':' });
	assert.equal(hostModeOf(['compose.yaml', 'compose.host-windows.yaml']), true); assert.equal(hostModeOf(['compose.yaml', 'compose.history.yaml']), false);
	assert.equal(windowsOf(['compose.windows.yaml']), true);
	assert.equal(tagMoves('2026.12.15-1'), true); assert.equal(tagMoves('latest'), false); assert.equal(tagMoves('test-2'), false);
});
test('config: defaults, modes, nothing without a token', () => {
	const c = updatesConfig({}); assert.equal(c.mode, 'auto'); assert.equal(c.window, '01:00-06:00'); assert.equal(c.idleMin, 30); assert.equal(c.token, ''); assert.equal(c.holdMaxMin, 45);
	assert.equal(updatesConfig({ UPDATE_MODE: 'bogus' }).mode, 'auto'); assert.equal(updatesConfig({ UPDATE_MODE: 'notify' }).mode, 'notify'); assert.equal(updatesConfig({ UPDATE_WINDOW: 'any' }).window, 'any');
});

/* ----- the app-side manager with a fake updater and release list ----- */
// a throwaway release key: the fake release site signs its index with it, and the app trusts the folder it is written to
const KEY = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const KEYS = mkdtempSync(path.join(os.tmpdir(), 'updates-keys-')); writeFileSync(path.join(KEYS, 'test.pem'), KEY.publicKey.export({ type: 'spki', format: 'pem' }));
process.on('exit', () => rmSync(KEYS, { recursive: true, force: true }));
function rig(over = {}) {
	const D = mkdtempSync(path.join(os.tmpdir(), 'updates-'));
	const calls = [], told = [], upd = { job: null, last: null, setupOk: true, windows: false };
	let busy = [];
	const fetch = async (url, o = {}) => {
		const ok = (j) => ({ ok: true, status: 200, json: async () => j });
		if (String(url).startsWith('http://updater:3010')) {
			const p = new URL(url).pathname; calls.push([o.method || 'GET', p, o.body ? JSON.parse(o.body) : null]);
			if (!/^Bearer tok$/.test(o.headers.authorization)) return { ok: false, status: 401, json: async () => ({ error: 'no' }) };
			if (p === '/status') return ok(upd);
			if (p === '/prepare') { upd.job = { op: 'prepare', version: JSON.parse(o.body).version, state: 'done' }; return ok({ ok: true }); }
			if (p === '/apply') { upd.job = { op: 'apply', version: JSON.parse(o.body).version, state: 'running' }; return ok({ ok: true }); }
			if (p === '/channel') return ok({ ok: true });
		}
		const text = JSON.stringify(over.index || INDEX), bytes = Buffer.from(text);
		const bin = (b) => ({ ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) });
		if (String(url).endsWith('.sig')) return over.unsigned ? { ok: false, status: 404 } : bin(over.badSig ? crypto.sign('sha256', Buffer.from('other'), KEY.privateKey) : crypto.sign('sha256', bytes, KEY.privateKey));
		return bin(bytes);
	};
	const cfg = { ...updatesConfig({ UPDATER_TOKEN: 'tok', BUILD_RELEASE_BASE: 'https://h/releases', BUILD_RELEASE_RAW: 'https://raw/main', UPDATE_WAIT_MIN: '1', RELEASE_KEYS_DIR: KEYS }), ...(over.cfg || {}) };
	const u = new Updates({ file: path.join(D, 'updates.json'), dataDir: D, cfg, version: over.version || '2026.12.15-1', channel: over.channel || 'edge', busy: () => busy, notify: async (t, b, o) => { told.push([t, b, o.kind]); return 1; }, fetch, waitStepMs: 5 });
	return { D, u, calls, told, upd, setBusy: (b) => { busy = b; }, done: () => rmSync(D, { recursive: true, force: true }) };
}
test('the release list is offered only with a good signature (unsigned, wrongly signed and unknown-key lists are refused)', async () => {
	let r = rig(); assert.equal((await r.u.check()).available.version, '2026.12.16-1'); r.done();
	r = rig({ unsigned: true }); let v = await r.u.check(); assert.match(v.lastCheckError, /no signature/); assert.equal(v.available, null); r.done();
	r = rig({ badSig: true }); v = await r.u.check(); assert.match(v.lastCheckError, /not from a trusted release key/); assert.equal(v.available, null); r.done();
	const other = mkdtempSync(path.join(os.tmpdir(), 'updates-keys2-')); writeFileSync(path.join(other, 'o.pem'), crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'pem' }));
	r = rig({ cfg: { keysDir: other } }); v = await r.u.check(); assert.match(v.lastCheckError, /not from a trusted release key/); r.done();
	r = rig({ cfg: { keysDir: path.join(other, 'none') } }); v = await r.u.check(); assert.match(v.lastCheckError, /no release keys/); r.done(); rmSync(other, { recursive: true, force: true });
});
test('no token or a native version: supported is false and nothing is called', async () => {
	const a = rig({ cfg: { token: '' } }); assert.equal(a.u.supported, false); await a.u.tick(); assert.deepEqual(a.calls, []); assert.equal(a.u.view().supported, false); assert.match(a.u.view().reason, /no updater/); a.done();
	const b = rig({ version: 'abc12345' }); await b.u.tick(); assert.equal(b.u.view().supported, false); b.done();
	const c = rig({ cfg: { mode: 'off' } }); assert.equal(c.u.supported, false); c.done();
});
test('check finds the channel release; a failed check is recorded, not thrown', async () => {
	const r = rig(); const v = await r.u.check(); assert.equal(v.available.version, '2026.12.16-1'); assert.deepEqual(v.available.changes, ['New thing']); assert.ok(v.lastCheck);
	r.u.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) }); const w = await r.u.check(); assert.match(w.lastCheckError, /500/); assert.equal(w.available.version, '2026.12.16-1'); r.done();
});
test('Update now: prepare, hold while busy, give up after the wait, then apply once idle; the hold file is the install.sh one', async () => {
	const r = rig({ cfg: { holdMaxMin: 0.0005 } }); await r.u.check(); r.setBusy([{ why: 'a chat is working' }]);
	await r.u.start('2026.12.16-1', { force: true }); await r.u.flight;
	assert.deepEqual(r.calls.filter((c) => c[0] === 'POST').map((c) => c[1]), ['/prepare'], 'busy the whole time: never applied');
	assert.equal(existsSync(path.join(r.D, 'restart-pending.json')), false, 'the hold is dropped when it gives up');
	assert.equal(r.u.state.history[0].type, 'postponed'); assert.equal(r.u.state.phase, 'idle');
	r.u.cfg = { ...r.u.cfg, holdMaxMin: 1 }; r.setBusy([]);
	let sawHold = null; const f0 = r.u.fetch; r.u.fetch = async (url, o) => { if (String(url).endsWith('/apply')) sawHold = JSON.parse(readFileSync(path.join(r.D, 'restart-pending.json'), 'utf8')); return f0(url, o); };
	r.upd.last = null;
	// the "restart" never comes in a test: the updater reports its result and the manager records it
	const p = r.u.start('2026.12.16-1', { force: true });
	setTimeout(() => { r.upd.last = { ok: true, from: '2026.12.15-1', to: '2026.12.16-1', finishedAt: Date.now() + 1000, hostMode: false }; }, 60);
	await p; await r.u.flight;
	assert.equal(sawHold.going, true); assert.equal(sawHold.by, '/updates/auto'); assert.ok(sawHold.until > Date.now());
	assert.equal(r.u.state.history[0].type, 'updated'); assert.equal(r.u.view().whatsNew.version, '2026.12.16-1');
	assert.ok(r.told.some((t) => /waiting for idle/.test(t[0]))); assert.ok(r.told.some((t) => t[0] === 'Updated to 2026.12.16-1' && /New thing/.test(t[1])));
	assert.equal(existsSync(path.join(r.D, 'restart-pending.json')), false); r.done();
});
test('a rolled back release is skipped, noted, and told', async () => {
	const r = rig(); await r.u.check();
	r.u.state = { ...r.u.state, applying: { from: '2026.12.15-1', to: '2026.12.16-1', at: Date.now() - 5000 } };
	r.upd.last = { ok: false, rolledBack: true, from: '2026.12.15-1', to: '2026.12.16-1', reason: 'claude --version fails in the app', finishedAt: Date.now() };
	await r.u.resolveApplying(1000);
	assert.deepEqual(r.u.state.bad, ['2026.12.16-1']); assert.equal(r.u.state.history[0].type, 'rolled back');
	assert.ok(r.told.some((t) => /Rolled back 2026.12.16-1/.test(t[0]) && /claude --version/.test(t[1]) && t[2] === 'failed'));
	await r.u.check(); assert.equal(r.u.state.available, null, 'skipped until a newer one'); r.done();
});
test('runner change after an update is a persistent notice, with the words from the plan; dismiss clears it', async () => {
	const r = rig(); await r.u.check();
	r.u.state = { ...r.u.state, applying: { from: '2026.12.15-1', to: '2026.12.16-1', at: 1 } };
	r.upd.windows = true; r.upd.last = { ok: true, from: '2026.12.15-1', to: '2026.12.16-1', finishedAt: Date.now(), hostMode: true, windows: true, runnerChanged: ['runner/windows/build-runner.mjs'] };
	await r.u.resolveApplying(1000);
	assert.match(r.u.view().runnerNotice.text, /The Windows runner changed: re-run install\.ps1 \(or restart the build-runner task\)/);
	assert.ok(r.told.some((t) => /Windows runner changed/.test(t[1])));
	await r.u.dismiss('runner'); assert.equal(r.u.view().runnerNotice, null); await r.u.dismiss('whatsnew'); assert.equal(r.u.view().whatsNew, null); r.done();
});
test('tick: outside the window and busy it only tells once; inside the window it starts; paused and notify never start', async () => {
	const away = String((new Date().getHours() + 12) % 24).padStart(2, '0'); // a window that is never the current hour (the test used a fixed 01:00-06:00 and failed when run in it)
	const r = rig({ cfg: { window: `${away}:00-${away}:30`, idleMin: 30 } }); r.setBusy([{ why: 'x' }]); await r.u.tick();
	assert.equal(r.calls.filter((c) => c[1] === '/prepare').length, 0); assert.equal(r.told.filter((t) => /available/.test(t[0])).length, 1); await r.u.tick(); assert.equal(r.told.filter((t) => /available/.test(t[0])).length, 1, 'once');
	r.done();
	const n = rig({ cfg: { mode: 'notify', window: 'any' } }); n.u.lastBusyAt = 0; await n.u.tick(); assert.equal(n.calls.filter((c) => c[1] === '/prepare').length, 0); n.done();
	const p = rig({ cfg: { window: 'any' } }); await p.u.pause(true); p.u.lastBusyAt = 0; await p.u.tick(); assert.equal(p.calls.filter((c) => c[1] === '/prepare').length, 0); p.done();
	const q = rig({ cfg: { window: 'any' } }); q.upd.last = { ok: true, from: '2026.12.15-1', to: '2026.12.16-1', finishedAt: Date.now() + 60_000 }; q.u.lastBusyAt = 0; await q.u.tick(); await q.u.flight; assert.equal(q.calls.filter((c) => c[1] === '/prepare').length, 1, 'idle for 30 min: goes'); q.done();
});
test('the channel switch goes to the updater and rechecks', async () => {
	const r = rig({ channel: 'stable' }); const v = await r.u.setChannel('edge'); assert.equal(v.channel, 'edge'); assert.ok(r.calls.some((c) => c[1] === '/channel' && c[2].channel === 'edge')); assert.equal(v.available.version, '2026.12.16-1');
	await assert.rejects(r.u.setChannel('beta')); r.done();
});
test('boot drops a hold left by a restart mid-wait', async () => {
	const r = rig(); writeFileSync(path.join(r.D, 'restart-pending.json'), '{}'); r.u.state = { ...r.u.state, phase: 'waiting' }; await r.u.boot();
	assert.equal(existsSync(path.join(r.D, 'restart-pending.json')), false); assert.equal(r.u.state.phase, 'idle'); r.done();
});

/* ----- the updater sidecar's HTTP face (auth, validation; the docker parts are in the e2e) ----- */
test('updater: needs the token, validates versions and channels', async () => {
	process.env.UPDATER_TOKEN = 'sekret'; const D = mkdtempSync(path.join(os.tmpdir(), 'upd-')); process.env.BUILD_INSTALL_MOUNT = D; writeFileSync(path.join(D, '.env'), 'UPDATE_CHANNEL=edge\nCOMPOSE_FILE=compose.yaml\n');
	const { server } = await import('../updater/updater.mjs');
	await new Promise((ok) => server.listen(0, '127.0.0.1', ok)); const base = `http://127.0.0.1:${server.address().port}`;
	const call = (m, p, b, tok = 'sekret') => fetch(base + p, { method: m, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
	assert.equal((await call('GET', '/status', null, null)).status, 401); assert.equal((await call('GET', '/status', null, 'wrong')).status, 401);
	const st = await (await call('GET', '/status')).json(); assert.equal(st.channel, 'edge'); assert.equal(st.mode, 'auto');
	assert.equal((await call('POST', '/prepare', { version: '../etc' })).status, 400);
	assert.equal((await call('POST', '/channel', { channel: 'beta' })).status, 400);
	assert.equal((await call('POST', '/channel', { channel: 'stable' })).status, 200); assert.match(readFileSync(path.join(D, '.env'), 'utf8'), /UPDATE_CHANNEL=stable/);
	assert.equal((await call('POST', '/format-disk', {})).status, 404);
	server.close(); rmSync(D, { recursive: true, force: true });
});

test('a failed start backs off an hour and tells once; Update now ignores the back-off', async () => {
	const r = rig({ cfg: { window: 'any' } }); r.u.lastBusyAt = 0;
	const f0 = r.u.fetch; r.u.fetch = async (url, o) => (String(url).endsWith('/prepare') ? { ok: false, status: 409, json: async () => ({ error: 'not set up' }) } : f0(url, o));
	await r.u.tick(); await r.u.flight;
	assert.equal(r.u.state.history[0].type, 'failed'); assert.ok(r.u.state.retryAfter > Date.now() + 3000_000);
	const n = r.calls.length; await r.u.tick(); assert.equal(r.calls.length, n, 'no second try within the hour');
	assert.equal(r.told.filter((t) => /did not start/.test(t[0])).length, 1);
	r.upd.last = { ok: true, from: '2026.12.15-1', to: '2026.12.16-1', finishedAt: Date.now() + 60_000 }; r.u.fetch = f0; await r.u.start('2026.12.16-1', { force: true }); await r.u.flight; assert.ok(r.calls.some((c) => c[1] === '/prepare' && c[2].channel === 'edge'), 'asked again, with its channel');
	r.done();
});
test('the updater stopping before it could install is read from its job and unholds', async () => {
	const r = rig(); await r.u.check();
	r.u.state = { ...r.u.state, applying: { from: '2026.12.15-1', to: '2026.12.16-1', at: Date.now() - 1000 } }; await r.u.hold(true);
	r.upd.job = { op: 'apply', version: '2026.12.16-1', state: 'failed', error: 'that version is not prepared', startedAt: Date.now() };
	await assert.rejects(r.u.resolveApplying(1000), /not prepared/); r.done();
});
test('UPDATER_TOKEN: dropped from process.env by config, so no chat shell holds it', async () => {
	const { spawnSync } = await import('node:child_process');
	const r = spawnSync(process.execPath, ['-e', "import('./lib/config.mjs').then((c)=>console.log(JSON.stringify([process.env.UPDATER_TOKEN||'', c.updatesConfig().token])))"], { cwd: path.resolve(import.meta.dirname, '..'), env: { ...process.env, UPDATER_TOKEN: 'sekret' }, encoding: 'utf8' });
	assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').pop()), ['', 'sekret']);
});
test('version checks need a string; .env quotes and duplicate keys', async () => {
	const { validVersion } = await import('../lib/updates-core.mjs');
	assert.equal(validVersion(['2026.12.15-1']), false); assert.equal(validVersion('2026.12.15-1'), true);
	assert.equal(envGet('BUILD_TAG="2026.12.15-1"\n', 'BUILD_TAG'), '2026.12.15-1');
	assert.equal(envSet('A=1\nA=2\n', 'A', '3'), 'A=1\nA=3\n');
});
test('a restart an update caused is settled before any new start (tick right after boot)', async () => {
	const r = rig({ cfg: { window: 'any' } }); await r.u.check(); r.u.lastBusyAt = 0;
	r.u.state = { ...r.u.state, applying: { from: '2026.12.15-1', to: '2026.12.16-1', at: Date.now() - 5000 }, phase: 'applying' }; await r.u.save();
	r.upd.last = { ok: false, rolledBack: true, from: '2026.12.15-1', to: '2026.12.16-1', reason: 'x', finishedAt: Date.now() };
	r.u.loaded = null; r.u.state = newState(); r.u.bootP = null; r.u.flight = null; // a fresh process reading the state file
	await r.u.tick(); await r.u.flight;
	assert.equal(r.calls.filter((c) => c[1] === '/prepare').length, 0, 'no new attempt'); assert.equal(r.u.state.history[0].type, 'rolled back'); r.done();
});
test('boot: an apply job that failed early ends the update (history, hold, back-off), not a stuck "applying"', async () => {
	const r = rig(); await r.u.check();
	r.u.state = { ...r.u.state, applying: { from: '2026.12.15-1', to: '2026.12.16-1', at: Date.now() - 1000 }, phase: 'applying' }; await r.u.save(); await r.u.hold(true);
	r.upd.job = { op: 'apply', version: '2026.12.16-1', state: 'failed', error: 'not prepared', startedAt: Date.now() };
	r.u.loaded = null; r.u.bootP = null; await r.u.tick(); await r.u.flight;
	assert.equal(r.u.state.applying, null); assert.equal(r.u.state.history[0].type, 'failed'); assert.ok(r.u.state.retryAfter > Date.now()); assert.equal(existsSync(path.join(r.D, 'restart-pending.json')), false); r.done();
});

test('voice service version beside the app: same, differs, dev, down; refreshed at most every 30 s', async () => {
	let health = { version: '2026.12.16-1', stt_model: 'parakeet-tdt-0.6b-v2-int8', tts_engine: 'pocket', turn_model: 'smart-turn-v3.2-cpu.onnx' }, calls = 0, t = 1_000_000;
	const u = new Updates({ cfg: { token: '', mode: 'auto' }, version: '2026.12.16-1', voiceSvc: async () => { calls++; return health; }, now: () => t });
	assert.equal(u.view().voice, null, 'nothing asked yet');
	await u.refreshStatus();
	assert.deepEqual(u.view().voice, { version: '2026.12.16-1', stt: 'parakeet-tdt-0.6b-v2-int8', tts: 'pocket', turn: true, state: 'same' });
	health = { ...health, version: '2026.12.15-5' };
	await u.refreshStatus();
	assert.equal(calls, 1, 'cached for 30 s');
	t += 31_000; await u.refreshVoice();
	assert.equal(u.view().voice.state, 'differs');
	health = { ...health, version: 'dev' }; t += 31_000; await u.refreshVoice();
	assert.equal(u.view().voice.state, 'unknown', 'a tree run has no release version');
	health = null; t += 31_000; await u.refreshVoice();
	assert.equal(u.view().voice, null, 'voice off or down');
	let release; const slow = new Updates({ cfg: { token: '', mode: 'auto' }, version: '2026.12.16-1', voiceSvc: () => new Promise((r) => { release = () => r({ version: '2026.12.16-1' }); }) });
	const first = slow.refreshStatus(), second = slow.refreshStatus();
	await new Promise((r) => setImmediate(r)); release(); await second;
	assert.equal(slow.view().voice?.state, 'same', 'a second caller during the first probe waits for its answer instead of showing "not running"'); await first;
	const broken = new Updates({ cfg: { token: '', mode: 'auto' }, version: 'dev', voiceSvc: () => { throw new Error('boom'); } });
	await broken.refreshStatus();
	assert.equal(broken.view().voice, null, 'a failing probe is "not running", never an error');
});
test('What\'s new hook: an update with notes goes to it instead of "Updated to X"; a rollback still says so; no notes = the old push', async () => {
	const r = rig(); await r.u.check(); const got = [];
	r.u.onUpdated = async (e) => { got.push(e); return e.kind !== 'update' || e.notes.length > 0; };
	r.u.state = { ...r.u.state, applying: { from: '2026.12.15-1', to: '2026.12.16-1', at: Date.now() - 5000 } };
	r.upd.last = { ok: true, from: '2026.12.15-1', to: '2026.12.16-1', finishedAt: Date.now() };
	await r.u.resolveApplying(1000);
	assert.equal(got[0].kind, 'update'); assert.equal(got[0].version, '2026.12.16-1'); assert.deepEqual(got[0].notes.map((n) => n.text), ['New thing']);
	assert.ok(!r.told.some((t) => /^Updated to/.test(t[0])), 'the release-notes push replaces it');
	r.u.state = { ...r.u.state, applying: { from: '2026.12.15-1', to: '2026.12.17-1', at: Date.now() - 5000 } };
	r.upd.last = { ok: false, from: '2026.12.15-1', to: '2026.12.17-1', reason: 'it broke', finishedAt: Date.now() };
	await r.u.resolveApplying(1000);
	assert.equal(got[1].kind, 'rollback'); assert.ok(r.told.some((t) => /^Rolled back/.test(t[0])));
	r.u.onUpdated = async () => false; r.u.state = { ...r.u.state, applying: { from: '2026.12.15-1', to: '2026.12.16-1', at: Date.now() - 5000 } };
	r.upd.last = { ok: true, from: '2026.12.15-1', to: '2026.12.16-1', finishedAt: Date.now() };
	await r.u.resolveApplying(1000);
	assert.ok(r.told.some((t) => t[0] === 'Updated to 2026.12.16-1')); r.done();
});
