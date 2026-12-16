// lib/claude-version.mjs: the SDK's claude version, the host verdict (newer fine, older warned), the periodic check; the Windows runner's cmpVer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sdkClaudeVersion, cmpClaude, versionOf, hostVerdict, startHostClaudeCheck } from '../lib/claude-version.mjs';
import { cmpVer } from '../../runner/windows/build-runner.mjs';

test('the installed SDK names the claude it bundles', async () => {
	const v = await sdkClaudeVersion();
	assert.match(v.sdk, /^\d+\.\d+\.\d+$/);
	assert.match(v.claude, /^\d+\.\d+\.\d+$/);
	assert.equal(v.sdk.split('.')[2], v.claude.split('.')[2], 'SDK 0.3.N bundles claude 2.1.N');
});

test('cmpClaude and versionOf', () => {
	assert.equal(cmpClaude('2.1.348', '2.1.325'), 1);
	assert.equal(cmpClaude('2.1.325', '2.1.348'), -1);
	assert.equal(cmpClaude('2.1.325', '2.1.325'), 0);
	assert.equal(cmpClaude('2.10.0', '2.9.9'), 1, 'numeric, not text');
	assert.equal(cmpClaude(null, '2.1.325'), null);
	assert.equal(versionOf('2.1.348 (Claude Code)\n'), '2.1.348');
	assert.equal(versionOf('nope'), null);
	for (const f of [cmpVer]) { assert.equal(f('2.1.348', '2.1.325'), 1); assert.equal(f('2.1.1', '2.1.325'), -1); assert.equal(f('2.1.325', ''), 0); }
});

test('host verdict: newer and same say nothing, older says how to fix it', () => {
	assert.deepEqual(hostVerdict({ have: '2.1.348', expect: '2.1.325' }), { have: '2.1.348', expect: '2.1.325', state: 'newer', text: null });
	assert.equal(hostVerdict({ have: '2.1.325', expect: '2.1.325' }).state, 'same');
	const lin = hostVerdict({ have: '2.1.300', expect: '2.1.325' });
	assert.equal(lin.state, 'older'); assert.match(lin.text, /2\.1\.300.*2\.1\.325/); assert.match(lin.text, /install\.sh/);
	assert.match(hostVerdict({ have: '2.1.300', expect: '2.1.325', windows: true }).text, /claude update/);
	assert.doesNotMatch(hostVerdict({ have: '2.1.300', expect: '2.1.325', windows: true }).text, /install 2\.1/, 'never asks for a downgrade');
	assert.equal(hostVerdict({ have: null, expect: '2.1.325' }).state, 'unknown');
});

test('the periodic check probes the runner and keeps the last verdict', async () => {
	const { claude } = await sdkClaudeVersion();
	const lines = []; let out = '1.0.0 (Claude Code)';
	const c = startHostClaudeCheck({ probe: async () => out, firstMs: 1e9, everyMs: 1e9, log: (l) => lines.push(l) });
	assert.equal(c.status(), null, 'nothing before the first run');
	const err = console.error; const errs = []; console.error = (l) => errs.push(l);
	try { await c.run(); } finally { console.error = err; }
	assert.equal(c.status().state, 'older'); assert.equal(c.status().expect, claude);
	assert.equal(errs.length, 1, 'an older claude is logged as an error');
	out = '99.0.0 (Claude Code)'; await c.run();
	assert.equal(c.status().state, 'newer'); assert.equal(lines.length, 1);
	await c.run(); assert.equal(lines.length, 1, 'the same line is not repeated');
	const bad = startHostClaudeCheck({ probe: async () => { throw new Error('down'); }, firstMs: 1e9, everyMs: 1e9, log: () => {} });
	await bad.run(); assert.equal(bad.status().state, 'unknown');
	c.stop(); bad.stop();
});

test('GET /api/updates carries the host verdict, with or without an updater', async () => {
	const { Updates } = await import('../lib/updates.mjs');
	const v = { have: '2.1.300', expect: '2.1.325', state: 'older', text: 'x' };
	const off = new Updates({ cfg: { token: '', mode: 'auto' }, version: 'dev', hostClaude: () => v });
	assert.deepEqual(off.view().claude, v);
	assert.equal(new Updates({ cfg: { token: '', mode: 'auto' }, version: 'dev' }).view().claude, null, 'not host mode: null');
});
