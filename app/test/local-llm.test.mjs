import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { localLlm } from '../lib/config.mjs';
import { isLocal, localRows, withLocal, localEnv, loadLocalKey, LOCAL_DISALLOWED, localMismatch, switchLater, startLocal } from '../lib/local-llm.mjs';

const cfg = localLlm({ LOCAL_LLM_URL: 'http://127.0.0.1:8081/', LOCAL_LLM_MODELS: 'qwen3.6-35b-a3b=Local · Qwen3.6 35B, gemma-4-12b, opus=Bad, claude-x=Bad', LOCAL_LLM_CONTEXT: '65536' });

test('config: off without a URL or models; names default to the id; Claude names refused', () => {
	assert.equal(localLlm({}).on, false);
	assert.equal(localLlm({ LOCAL_LLM_URL: 'http://x' }).on, false);
	assert.equal(cfg.on, true);
	assert.equal(cfg.url, 'http://127.0.0.1:8081');
	assert.deepEqual(cfg.models, [{ id: 'qwen3.6-35b-a3b', name: 'Local · Qwen3.6 35B' }, { id: 'gemma-4-12b', name: 'gemma-4-12b' }]);
	assert.equal(cfg.context, 65536);
	assert.equal(localLlm({ LOCAL_LLM_URL: 'http://x', LOCAL_LLM_MODELS: 'a' }).context, 131072);
});

test('isLocal and rows', () => {
	assert.equal(isLocal('qwen3.6-35b-a3b', cfg), true);
	assert.equal(isLocal('opus', cfg), false);
	assert.equal(isLocal(null, cfg), false);
	assert.equal(isLocal('qwen3.6-35b-a3b', localLlm({})), false);
	const rows = localRows(cfg);
	assert.equal(rows.length, 2);
	assert.equal(rows[0].local, true); assert.equal(rows[0].noEffort, true); assert.match(rows[0].description, /64k context/);
	assert.deepEqual(localRows(localLlm({})), []);
});

test('withLocal replaces stale local rows and keeps Claude rows first', () => {
	const merged = withLocal([{ value: 'opus' }, { value: 'old-local', local: true }, { value: 'haiku' }], cfg);
	assert.deepEqual(merged.map((r) => r.value), ['opus', 'haiku', 'qwen3.6-35b-a3b', 'gemma-4-12b']);
	assert.deepEqual(withLocal(null, cfg).map((r) => r.value), ['qwen3.6-35b-a3b', 'gemma-4-12b']);
});

test('localEnv drops every Anthropic credential and points everything at the local model', () => {
	const env = localEnv({ CLAUDE_CODE_OAUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 'a', ANTHROPIC_MODEL: 'opus', PATH: '/bin' }, 'gemma-4-12b', cfg, 'secret');
	for (const v of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL']) assert.equal(env[v], undefined, v);
	assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'secret');
	assert.equal(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8081');
	for (const v of ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) assert.equal(env[v], 'gemma-4-12b', v);
	assert.equal(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '65536');
	assert.equal(env.ENABLE_TOOL_SEARCH, 'false');
	assert.equal(env.PATH, '/bin');
	assert.equal(localEnv({}, 'gemma-4-12b', cfg, '').ANTHROPIC_AUTH_TOKEN, 'none');
	assert.ok(LOCAL_DISALLOWED.includes('WebSearch'));
});

test('loadLocalKey reads and trims the key file; a missing file keeps going', async () => {
	const d = mkdtempSync(path.join(tmpdir(), 'local-llm-'));
	try {
		writeFileSync(path.join(d, 'key'), '  abc123\n');
		assert.equal(await loadLocalKey({ ...cfg, keyFile: path.join(d, 'key') }), 'abc123');
		assert.equal(await loadLocalKey({ ...cfg, keyFile: '' }), '');
	} finally { rmSync(d, { recursive: true, force: true }); }
});

test('localMismatch: a process on the other server (or another local model) is stale', () => {
	const claude = { localModel: null }, qwen = { localModel: 'qwen3.6-35b-a3b' };
	assert.equal(localMismatch(null, 'qwen3.6-35b-a3b', cfg), false);
	assert.equal(localMismatch(claude, 'opus', cfg), false);
	assert.equal(localMismatch(claude, null, cfg), false);
	assert.equal(localMismatch(claude, 'qwen3.6-35b-a3b', cfg), true);
	assert.equal(localMismatch(qwen, 'qwen3.6-35b-a3b', cfg), false);
	assert.equal(localMismatch(qwen, 'gemma-4-12b', cfg), true);
	assert.equal(localMismatch(qwen, null, cfg), true);
	assert.equal(localMismatch(claude, null, { ...cfg, defaultModel: 'gemma-4-12b' }), true);
});

test('switchLater stores a pick to or from a local model and leaves Claude-to-Claude to the SDK', () => {
	const mk = (localModel) => { const v = { id: 's1', notes: [], pushed: 0, live: { local: Boolean(localModel), localModel }, pushStatus() { this.pushed++; }, emit(ev) { this.notes.push(ev.text); } };
		const mgr = { saved: [], models: localRows(cfg), store: { upsertSession: (id, p) => mgr.saved.push([id, p]) } }; return { v, mgr }; };
	let { v, mgr } = mk(null);
	assert.equal(switchLater(mgr, v, 'opus', cfg), false); assert.equal(mgr.saved.length, 0);
	assert.equal(switchLater(mgr, v, 'qwen3.6-35b-a3b', cfg), true);
	assert.deepEqual(mgr.saved, [['s1', { model: 'qwen3.6-35b-a3b' }]]); assert.equal(v.pushed, 1); assert.match(v.notes[0], /^Local · Qwen3.6 35B takes over with the next message/);
	({ v, mgr } = mk('qwen3.6-35b-a3b'));
	assert.equal(switchLater(mgr, v, 'default', cfg), true); assert.deepEqual(mgr.saved, [['s1', { model: null }]]); assert.equal(v.notes.length, 1);
	({ v, mgr } = mk('qwen3.6-35b-a3b'));
	assert.equal(switchLater(mgr, v, 'qwen3.6-35b-a3b', cfg), true); assert.equal(v.notes.length, 0, 'same local model: stored, no note');
});

test('startLocal sets the env, the local model and the profile as payer', () => {
	const live = { model: 'gemma-4-12b', payer: 'spare:x' }, env = { CLAUDE_CODE_OAUTH_TOKEN: 't' };
	assert.equal(startLocal(live, env, { account: 'personal' }, { ...cfg, keyFile: '' }), true);
	assert.equal(live.localModel, 'gemma-4-12b'); assert.equal(live.payer, 'personal');
	assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined); assert.equal(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8081');
});
