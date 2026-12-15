// Characterisation of "is this the live service or a test instance" (architecture roadmap stage 1): for three environments, what a
// server does about running chats, linking the shared prompt, writing profile files and pushing to the phone. A throwaway server
// is started under each (nothing here touches the live service), with a notify stub on PATH that records every call.
import { it as test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { startServer, notifyStub, probe, settled } from './lib/envprobe.mjs';

// the unit's env (deploy/build.service): BUILD_LIVE=1, SHARED_PROMPT_LINK names its own DATA_DIR; nothing says "test"
const LIVE = (D) => ({ SHARED_PROMPT_LINK: `${D}/data`, BUILD_LIVE: '1', NOTIFY_CMD: 'notify' });
// what app/test/instance.sh sets (its *_NOTIFY=0 switches are left out: they are the per-feature switches, tested elsewhere)
const INSTANCE = (D) => ({ RESTRICT_CWD: `${D}/scratch`, BUILD_TEST_INSTANCE: D });
// the unit's env inside a `node --test` process (child servers inherit NODE_TEST_CONTEXT)
const UNDER_TEST = (D) => ({ ...LIVE(D), NODE_TEST_CONTEXT: 'child-v8' });

async function observe(envFor, pushes = 0) {
	const stub = notifyStub();
	const s = await startServer({ env: envFor, stub });
	try {
		const proj = await s.call('POST', '/api/sessions', { cwd: `${s.D}/projects/proj` });
		const sp = (await s.call('GET', '/api/shared-prompt')).json;
		const mine = await s.call('POST', '/api/sessions', { cwd: `${s.D}/scratch` });
		const id = mine.json?.id;
		await s.call('PUT', '/api/share', { enabled: true });
		const link = (await s.call('POST', `/api/sessions/${id}/share`, {})).json;
		await s.call('POST', `/api/sessions/${id}/share`, { suggest: true });
		const token = String(link?.url || '').split('/').pop();
		const sug = await s.share(`/s/${token}/suggest`, { text: 'hello from the public link' });
		await settled(stub, pushes);
		return { runInProject: proj.status, linked: sp?.linked, editable: sp?.editable, profileFile: existsSync(`${s.D}/claude/CLAUDE.md`), suggestStatus: sug.status, sharePush: stub.calls().length, shareArgv: stub.calls()[0] };
	} finally { s.stop(); stub.rm(); }
}
async function senders(env, pushes = 0) {
	const out = {};
	for (const w of ['board', 'voice']) { const stub = notifyStub(); await probe(w, env, stub, pushes); out[w] = stub.calls().length; stub.rm(); }
	return out;
}

// three throwaway servers, each on its own ports and dirs: side by side
describe('three environments', { concurrency: true }, () => {
test('live-like env (the unit): chats run anywhere, the shared prompt links, profile files are written, pushes go out', async () => {
	const o = await observe(LIVE, 1);
	assert.equal(o.runInProject, 201);
	assert.equal(o.linked, true); assert.equal(o.editable, true); assert.equal(o.profileFile, true);
	assert.equal(o.suggestStatus, 200); assert.equal(o.sharePush, 1);
	assert.match(o.shareArgv[1], /^Suggestion: /);
	assert.deepEqual(await senders({ BUILD_LIVE: '1', NOTIFY_CMD: 'notify' }, 1), { board: 1, voice: 1 });
});

test('test-instance env (RESTRICT_CWD, BUILD_TEST_INSTANCE): chats only in the scratch folder, nothing linked or written, share push held back', async () => {
	const o = await observe(INSTANCE);
	assert.equal(o.runInProject, 403);
	assert.equal(o.linked, false); assert.equal(o.editable, false); assert.equal(o.profileFile, false);
	assert.equal(o.suggestStatus, 200); assert.equal(o.sharePush, 0);
	// since lib/config.mjs a test instance can never push, whatever its *_NOTIFY switches say
	assert.deepEqual(await senders({ RESTRICT_CWD: '/tmp/x', BUILD_TEST_INSTANCE: '/tmp/x' }), { board: 0, voice: 0 });
});

test('node --test process: the live-like env behaves as live except that no push goes out', async () => {
	const o = await observe(UNDER_TEST);
	assert.equal(o.runInProject, 201);
	assert.equal(o.linked, true); assert.equal(o.profileFile, true);
	assert.equal(o.sharePush, 0);
	assert.deepEqual(await senders({ BUILD_LIVE: '1', NODE_TEST_CONTEXT: 'child-v8' }), { board: 0, voice: 0 });
});
});

test('the model-spending helpers key on the test-instance marks: permission analysis and viz captions are off in a test instance', async () => {
	const { enabled } = await import('../lib/permcheck.mjs');
	assert.equal(enabled({}), true); assert.equal(enabled({ RESTRICT_CWD: '/tmp/x' }), false); assert.equal(enabled({ BUILD_TEST_INSTANCE: 'x' }), false);
	assert.equal(enabled({ RESTRICT_CWD: '/tmp/x', PERMISSION_ANALYSIS: '1' }), true);
});

test('viz captions: off under RESTRICT_CWD and BUILD_TEST_INSTANCE, on with neither', async () => {
	const { Captions } = await import('../lib/vizcap.mjs');
	const was = { ...process.env }; delete process.env.VIZ_CAPTIONS;
	try {
		for (const [k, on] of [['RESTRICT_CWD', false], ['BUILD_TEST_INSTANCE', false], [null, true]]) {
			delete process.env.RESTRICT_CWD; delete process.env.BUILD_TEST_INSTANCE; if (k) process.env[k] = '/tmp/x';
			assert.equal(new Captions({}).on, on, String(k));
		}
	} finally { for (const k of ['RESTRICT_CWD', 'BUILD_TEST_INSTANCE']) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; } }
});

test('baseEnv() never passes BUILD_LIVE on to a child, so the processes a chat starts are not live', async () => {
	const was = process.env.BUILD_LIVE; process.env.BUILD_LIVE = '1';
	try { const { baseEnv } = await import('../lib/bootenv.mjs'); assert.equal('BUILD_LIVE' in baseEnv(), false); }
	finally { if (was === undefined) delete process.env.BUILD_LIVE; else process.env.BUILD_LIVE = was; }
});
