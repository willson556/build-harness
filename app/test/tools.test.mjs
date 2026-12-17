// Tools & connectors (lib/tools.mjs): reading each profile's MCP servers, plugins and connectors, and the on/off switch
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Tools, describe, denied, paths, scrub, costByServer } from '../lib/tools.mjs';
import { parseDetails, tok } from '../lib/plugin-cost.mjs';

const SECRET = 'sk-SECRET-VALUE-123';
const ROOTS = []; after(() => { for (const r of ROOTS) fs.rmSync(r, { recursive: true, force: true }); });
function fixture() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-test-')); ROOTS.push(root);
	const home = path.join(root, 'home'), work = path.join(root, 'work'), data = path.join(root, 'data'), proj = path.join(root, 'proj');
	for (const d of [home, path.join(home, '.claude'), work, data, proj]) fs.mkdirSync(d, { recursive: true });
	const w = (f, j) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof j === 'string' ? j : JSON.stringify(j, null, 2)); };
	// default profile: ~/.claude.json at the home's top
	w(path.join(home, '.claude.json'), {
		mcpServers: {
			notes: { type: 'stdio', command: 'ssh', args: ['mac', '--token', SECRET, `API_KEY=${SECRET}`, 'serve'], env: { PASSWORD: SECRET } },
			trade: { type: 'http', url: `https://agent.example.com/mcp?key=${SECRET}`, headers: { Authorization: SECRET } },
			flights: { command: 'python', args: ['f.py'] },
			blocked: { type: 'http', url: 'https://evil.example.com/mcp' },
		},
		projects: { [proj]: { mcpServers: { localone: { command: 'node', args: ['x.js'] } }, disabledMcpServers: ['claude.ai Drive', 'notes'] } },
		claudeAiMcpEverConnected: ['claude.ai Gmail', 'claude.ai Drive'],
	});
	w(path.join(proj, '.mcp.json'), { mcpServers: { projsrv: { type: 'sse', url: 'https://p.example.com/sse' } } });
	w(path.join(home, '.claude', 'settings.json'), { model: 'opus', deniedMcpServers: [{ serverName: 'flights' }, { serverUrl: 'https://evil.example.com/*' }], enabledPlugins: { 'pw@market': true } });
	const pdir = path.join(home, '.claude', 'plugins', 'cache', 'market', 'pw', '1');
	w(path.join(pdir, '.claude-plugin', 'plugin.json'), { name: 'pw', description: 'browser', version: '1.0' });
	w(path.join(pdir, '.mcp.json'), { pw: { command: 'npx', args: ['pw-mcp'] } });
	w(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'pw@market': [{ scope: 'user', installPath: pdir, version: '1.0' }], 'other@market': [{ scope: 'user', installPath: path.join(root, 'nowhere'), version: '2' }] } });
	w(path.join(home, '.claude', '.credentials.json'), { claudeAiOauth: { accessToken: SECRET }, mcpOAuth: { 'trade|abc': { serverName: 'trade', accessToken: SECRET, refreshToken: SECRET, expiresAt: Date.now() - 1000 } } });
	w(path.join(home, '.claude', 'mcp-needs-auth-cache.json'), { 'plugin:pw:pw': { timestamp: 1 } });
	// second profile with its own dir, no settings.json yet
	w(path.join(work, '.claude.json'), { mcpServers: { sp: { command: 'python' } } });
	const accounts = [{ name: 'personal', dir: null }, { name: 'work', dir: work }];
	return { root, home, work, data, proj, accounts, make: (o = {}) => new Tools({ accounts, dataDir: data, home, editable: true, pluginCost: null, ...o }) }; // pluginCost null: never runs the real claude
}

test('describe never carries secret values', () => {
	const d = describe({ type: 'stdio', command: 'ssh', args: ['--token', SECRET, `API_KEY=${SECRET}`, '-v', 'host'], env: { X: SECRET } });
	assert.equal(d.what, 'ssh --token … API_KEY=… -v host');
	assert.deepEqual(d.envKeys, ['X']);
	const u = describe({ type: 'http', url: `https://user:${SECRET}@h.example.com/mcp?k=${SECRET}`, headers: { A: SECRET } });
	assert.equal(u.what, 'https://h.example.com/mcp?…'); assert.deepEqual(u.headerKeys, ['A']);
	assert.equal(describe({ url: 'https://x.example.com/' }).type, 'http');
});

test('denied matches by name, URL pattern and command', () => {
	const rules = [{ serverName: 'a' }, { serverUrl: 'https://*.bad.com/*' }, { serverCommand: ['node', 'x.js'] }];
	assert.equal(denied(rules, 'a', {}).by, 'name');
	assert.equal(denied(rules, 'b', { url: 'https://m.bad.com/mcp' }).by, 'url');
	assert.equal(denied(rules, 'c', { command: 'node', args: ['x.js'] }).by, 'command');
	assert.equal(denied(rules, 'd', { url: 'https://good.com/' }), null);
});

test('paths: default profile keeps .claude.json in the home folder', () => {
	assert.equal(paths({ dir: null }, '/h').claudeJson, '/h/.claude.json');
	assert.equal(paths({ dir: '/w' }, '/h').claudeJson, '/w/.claude.json');
	assert.equal(paths({ dir: '/w' }, '/h').settings, '/w/settings.json');
});

test('view lists servers, plugins and connectors with state, and no secret', async () => {
	const F = fixture(); const t = F.make();
	const v = await t.view();
	assert.ok(!JSON.stringify(v).includes(SECRET), 'a secret value leaked into the view');
	const p = v.accounts.find((a) => a.name === 'personal');
	const by = Object.fromEntries(p.servers.map((s) => [s.name, s]));
	assert.deepEqual(Object.keys(by).sort(), ['blocked', 'flights', 'localone', 'notes', 'projsrv', 'trade']);
	assert.equal(by.flights.on, false); assert.equal(by.flights.offBy, 'settings');
	assert.equal(by.blocked.on, false); assert.equal(by.blocked.offBy, 'settings-url');
	assert.equal(by.notes.on, true); assert.equal(by.notes.auth.state, 'none'); assert.deepEqual(by.notes.folderOff, [F.proj]);
	assert.equal(by.trade.auth.state, 'signed-in', 'a refresh token makes an expired access token fine');
	assert.equal(by.localone.scope, 'local'); assert.equal(by.projsrv.scope, 'project'); assert.equal(by.projsrv.type, 'sse');
	const pw = p.plugins.find((x) => x.id === 'pw@market');
	assert.equal(pw.on, true); assert.deepEqual(pw.servers, ['plugin:pw:pw']);
	assert.equal(pw.serverRows[0].auth.state, 'none', 'stdio plugin server needs no sign-in');
	const other = p.plugins.find((x) => x.id === 'other@market'); assert.equal(other.on, false); assert.equal(other.offBy, 'default');
	assert.deepEqual(p.connectors.map((c) => c.name).sort(), ['Drive', 'Gmail']);
	assert.deepEqual(p.connectors.find((c) => c.name === 'Drive').folderOff, [F.proj]);
	const w = v.accounts.find((a) => a.name === 'work');
	assert.deepEqual(w.servers.map((s) => s.name), ['sp']); assert.equal(w.settingsFile, path.join(F.work, 'settings.json'));
});

test('live status from a chat or a check shows on the rows; connectors seen stay listed', async () => {
	const F = fixture(); const t = F.make();
	await t.noteLive('personal', [
		{ name: 'notes', status: 'connected', tools: [{}, {}], scope: 'user', config: { type: 'stdio' } },
		{ name: 'trade', status: 'needs-auth', scope: 'user', config: { type: 'http' } },
		{ name: 'claude.ai Slack', status: 'needs-auth', scope: 'claudeai', config: { type: 'claudeai-proxy' } },
		{ name: 'claude.ai Gmail', status: 'connected', scope: 'claudeai', config: { type: 'claudeai-proxy' } },
		{ name: 'build', status: 'connected', source: 'sdk' },
	], { from: 'check', cwd: F.home, plugins: [{ name: 'pw', source: 'pw@market' }], pluginErrors: 0 });
	let p = (await t.view('personal')).accounts[0];
	const by = Object.fromEntries(p.servers.map((s) => [s.name, s]));
	assert.equal(by.notes.status, 'connected'); assert.equal(by.notes.tools, 2);
	assert.equal(by.trade.auth.state, 'needs-sign-in');
	assert.ok(!p.servers.some((s) => s.name === 'build'), 'build\'s own in-process server is not listed');
	assert.equal(p.connectors.find((c) => c.name === 'Slack').auth.how, 'claude.ai');
	assert.equal(p.connectors.find((c) => c.name === 'Drive').status, 'absent', 'ever connected but not in the latest status');
	assert.equal(p.plugins.find((x) => x.id === 'pw@market').status, 'loaded');
	// turned off: it vanishes from live status, but stays on the list
	await t.set('personal', { kind: 'connector', id: 'claude.ai Slack', enabled: false });
	const t2 = F.make(); p = (await t2.view('personal')).accounts[0];
	const slack = p.connectors.find((c) => c.name === 'Slack'); assert.ok(slack); assert.equal(slack.on, false); assert.equal(slack.offBy, 'build');
});

test('switching a server off and on keeps everything else in settings.json', async () => {
	const F = fixture(); const t = F.make();
	const file = path.join(F.home, '.claude', 'settings.json');
	await t.set('personal', { kind: 'server', id: 'notes', enabled: false });
	let S = JSON.parse(fs.readFileSync(file, 'utf8'));
	assert.deepEqual(S.deniedMcpServers, [{ serverName: 'flights' }, { serverUrl: 'https://evil.example.com/*' }, { serverName: 'notes' }]);
	assert.equal(S.model, 'opus'); assert.deepEqual(S.enabledPlugins, { 'pw@market': true });
	assert.ok(fs.existsSync(file + '.bak-tools'));
	let v = (await t.view('personal')).accounts[0]; assert.equal(v.servers.find((s) => s.name === 'notes').offBy, 'build');
	await t.set('personal', { kind: 'server', id: 'notes', enabled: true });
	S = JSON.parse(fs.readFileSync(file, 'utf8'));
	assert.deepEqual(S.deniedMcpServers, [{ serverName: 'flights' }, { serverUrl: 'https://evil.example.com/*' }]);
	// his own name entry goes when he turns that server on; a URL rule stays
	await t.set('personal', { kind: 'server', id: 'flights', enabled: true });
	const r = await t.set('personal', { kind: 'server', id: 'blocked', enabled: true });
	S = JSON.parse(fs.readFileSync(file, 'utf8'));
	assert.deepEqual(S.deniedMcpServers, [{ serverUrl: 'https://evil.example.com/*' }]);
	assert.match(r.note, /URL or command rule/);
	assert.equal(r.account.servers.find((s) => s.name === 'blocked').on, false);
});

test('plugins switch through enabledPlugins; a profile without settings.json gets one', async () => {
	const F = fixture(); const t = F.make();
	await t.set('personal', { kind: 'plugin', id: 'pw@market', enabled: false });
	let S = JSON.parse(fs.readFileSync(path.join(F.home, '.claude', 'settings.json'), 'utf8'));
	assert.equal(S.enabledPlugins['pw@market'], false);
	const v = (await t.view('personal')).accounts[0];
	const pw = v.plugins.find((x) => x.id === 'pw@market'); assert.equal(pw.on, false); assert.equal(pw.offBy, 'build');
	assert.equal(pw.serverRows[0].on, false); assert.equal(pw.serverRows[0].offBy, 'plugin');
	await t.set('work', { kind: 'server', id: 'sp', enabled: false });
	S = JSON.parse(fs.readFileSync(path.join(F.work, 'settings.json'), 'utf8'));
	assert.deepEqual(S, { deniedMcpServers: [{ serverName: 'sp' }] });
	await t.set('work', { kind: 'server', id: 'sp', enabled: true });
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(F.work, 'settings.json'), 'utf8')), {});
});

test('refusals: read-only instance, bad input, unknown profile, bad JSON, a file that changed while saving', async () => {
	const F = fixture();
	await assert.rejects(F.make({ editable: false }).set('personal', { kind: 'server', id: 'notes', enabled: false }), (e) => e.status === 409);
	const t = F.make();
	await assert.rejects(t.set('personal', { kind: 'server', id: 'notes', enabled: 'no' }), (e) => e.status === 400);
	await assert.rejects(t.set('personal', { kind: 'thing', id: 'notes', enabled: false }), (e) => e.status === 400);
	await assert.rejects(t.set('nobody', { kind: 'server', id: 'notes', enabled: false }), (e) => e.status === 400);
	const file = path.join(F.home, '.claude', 'settings.json');
	t.beforeWrite = async (f) => { fs.writeFileSync(f, JSON.stringify({ model: 'sonnet' })); };
	await assert.rejects(t.set('personal', { kind: 'server', id: 'notes', enabled: false }), (e) => e.status === 409);
	assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { model: 'sonnet' }, 'the newer file was not overwritten');
	t.beforeWrite = null;
	fs.writeFileSync(file, '{ not json');
	await assert.rejects(t.set('personal', { kind: 'server', id: 'notes', enabled: false }), (e) => e.status === 409);
	assert.equal(fs.readFileSync(file, 'utf8'), '{ not json');
});

test('check() runs the probe once at a time and records what it saw', async () => {
	const F = fixture(); let calls = 0;
	const t = F.make({ probe: async () => { calls++; await new Promise((r) => setTimeout(r, 50)); return { servers: [{ name: 'notes', status: 'failed', error: 'boom', scope: 'user' }], plugins: [], pluginErrors: 1, cwd: F.home }; } });
	const [a, b] = await Promise.all([t.check('personal'), t.check('personal')]);
	assert.equal(calls, 1);
	assert.equal(a.servers.find((s) => s.name === 'notes').error, 'boom'); assert.equal(b.pluginErrors, 1);
	assert.equal(a.plugins.find((x) => x.id === 'pw@market').status, 'not-loaded', 'on but not among the loaded ones');
	const bad = F.make({ probe: async () => { throw new Error('no login'); } });
	assert.equal((await bad.check('personal')).checkError, 'no login');
});

test('masking: header arguments, URL paths, user:password, token-like words; ordinary arguments stay', () => {
	assert.equal(describe({ command: 'npx', args: ['mcp-remote', 'https://mcp.zapier.com/api/mcp/s/a8f3K29dkL0pq7XzY12/mcp', '--header', 'Authorization: Bearer abcDEF1234567890xyz'] }).what,
		'npx mcp-remote https://mcp.zapier.com/api/mcp/s/…/mcp --header Authorization: …');
	assert.equal(describe({ command: 'node', args: ['user:pw@host', '--db=postgres://u:p4ss@db/x', 'a8f3K29dkL0pq7XzY12abc'] }).what, 'node user:…@host --db=postgres://db/x …');
	assert.equal(describe({ command: 'ssh', args: ['-o', 'ServerAliveInterval=30', 'mac.lan', '/Users/ben/x-mcp/server.py', '@playwright/mcp@latest'] }).what, 'ssh -o ServerAliveInterval=30 mac.lan /Users/ben/x-mcp/server.py @playwright/mcp@latest');
	assert.equal(describe({ type: 'http', url: 'https://hooks.example.com/mcp/sk_live_4f9a8b7c6d5e4f3a2b1c' }).what, 'https://hooks.example.com/mcp/…'); // secret-scan:fake
	assert.equal(describe({ type: 'http', url: 'https://agent.robinhood.com/mcp/trading' }).what, 'https://agent.robinhood.com/mcp/trading');
	const e = scrub(`dial https://a.io/x?key=${SECRET} failed: Bearer ${SECRET} token=${SECRET}`);
	assert.ok(!e.includes(SECRET), e); assert.match(e, /https:\/\/a\.io\/x\?…/);
	for (const t of ['Authorization: Bearer abc', 'authorization=Basic xyz', 'Bearer abc', 'token: abc']) assert.ok(!/abc|xyz/.test(scrub(t)), `${t} -> ${scrub(t)}`);
});

test('a malformed list is refused untouched; a refused save does not change what build remembers', async () => {
	const F = fixture(); const t = F.make(); const file = path.join(F.home, '.claude', 'settings.json');
	fs.writeFileSync(file, JSON.stringify({ enabledPlugins: ['x'], deniedMcpServers: { a: 1 } }));
	await assert.rejects(t.set('personal', { kind: 'plugin', id: 'pw@market', enabled: false }), (e) => e.status === 409);
	await assert.rejects(t.set('personal', { kind: 'server', id: 'notes', enabled: false }), (e) => e.status === 409);
	assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabledPlugins: ['x'], deniedMcpServers: { a: 1 } });
	fs.writeFileSync(file, JSON.stringify({ deniedMcpServers: ['odd', { serverName: 'flights' }] }));
	t.beforeWrite = async (f) => { fs.writeFileSync(f, '{}'); };
	await assert.rejects(t.set('personal', { kind: 'server', id: 'notes', enabled: false }), (e) => e.status === 409);
	assert.deepEqual(t.state.owned.personal?.deny || [], [], 'nothing remembered for a save that did not happen');
	t.beforeWrite = null; fs.writeFileSync(file, JSON.stringify({ deniedMcpServers: ['odd', { serverName: 'flights' }] }));
	await t.set('personal', { kind: 'server', id: 'flights', enabled: true });
	assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).deniedMcpServers, ['odd'], 'an entry of another shape is kept');
});

test('mayWrite refuses a profile the instance must not write', async () => {
	const F = fixture(); const t = F.make({ mayWrite: (a) => a.name !== 'personal' });
	await assert.rejects(t.set('personal', { kind: 'server', id: 'notes', enabled: false }), (e) => e.status === 409 && /stand-in/.test(e.message));
	await t.set('work', { kind: 'server', id: 'sp', enabled: false });
});

// Insight (stage 1 of docs/research/2026-12-05-mcp-and-providers-proposal.md): tools, schema cost, health, plugin cost, Blocked
const USAGE = { mcpTools: [
	{ name: 'mcp__trade__get_quote', serverName: 'trade', tokens: 300, isLoaded: false },
	{ name: 'mcp__trade__place_order', serverName: 'trade', tokens: 500, isLoaded: true },
	{ name: 'mcp__claude_ai_Gmail__send', serverName: 'claude_ai_Gmail', tokens: 200, isLoaded: false },
], mcpInstructions: [{ serverName: 'trade', tokens: 40 }] };
const STATUS = (st = 'connected', err = null) => [
	{ name: 'trade', status: st, error: err, scope: 'user', source: 'user', config: { type: 'http' }, tools: st === 'connected' ? [{ name: 'get_quote', description: 'A   quote\nfor a symbol', annotations: { readOnly: true } }, { name: 'place_order', annotations: { destructive: true, openWorld: true } }] : undefined },
	{ name: 'claude.ai Gmail', status: 'connected', scope: 'claudeai', config: { type: 'claudeai-proxy' }, tools: [{ name: 'send', annotations: { destructiveHint: true } }] },
	{ name: 'build', status: 'connected', source: 'sdk', tools: [{ name: 'x' }] },
];

test('costByServer sums each server\'s tools in full and loaded, matching normalised names', () => {
	const m = costByServer(USAGE);
	assert.deepEqual(m.get('trade'), { full: 840, loaded: 540, instr: 40, tools: { get_quote: 300, place_order: 500 } });
	assert.equal(m.get('claude_ai_gmail').full, 200);
	assert.equal(costByServer(null).size, 0);
	assert.equal(costByServer({ mcpTools: [null, { name: 1 }, { serverName: 'x' }] }).size, 0);
});

test('noteLive keeps tools, schema sizes, health and the last error; toolsOf hands the list out', async () => {
	const f = fixture(); const t = f.make();
	await t.noteLive('personal', STATUS(), { from: 'c1', usage: USAGE });
	let v = (await t.view('personal')).accounts[0];
	const trade = v.servers.find((r) => r.id === 'trade');
	assert.deepEqual(trade.cost.full, 840); assert.equal(trade.cost.loaded, 540);
	assert.deepEqual(trade.health, { starts: 1, fails: 0, lastError: null });
	assert.equal(trade.hasTools, true); assert.equal(trade.destructive, 1);
	assert.equal(trade.toolList, undefined, 'the list itself is not in the sheet read');
	const gm = v.connectors.find((r) => r.id === 'claude.ai Gmail');
	assert.equal(gm.cost.full, 200); assert.equal(gm.destructive, 1);
	assert.deepEqual(v.cost, { full: 1040, loaded: 540, of: 2 });
	const list = await t.toolsOf('personal', 'trade');
	assert.deepEqual(list.tools, [{ n: 'get_quote', d: 'A quote for a symbol', ro: 1, tk: 300 }, { n: 'place_order', de: 1, ow: 1, tk: 500 }]);
	assert.equal(v.servers.some((r) => r.id === 'build'), false, 'build\'s own servers stay out');
	// a failed start: health counts it, the tool list and cost stay from the last good one, the error is kept after recovery
	await t.noteLive('personal', STATUS('failed', `boom Bearer ${SECRET}`), { from: 'c2' });
	await t.noteLive('personal', STATUS('pending'), { from: 'c3' });
	await t.noteLive('personal', STATUS(), { from: 'c4' });
	v = (await t.view('personal')).accounts[0];
	const t2 = v.servers.find((r) => r.id === 'trade');
	assert.equal(t2.health.starts, 3, 'pending is not a start'); assert.equal(t2.health.fails, 1);
	assert.match(t2.health.lastError.text, /boom/); assert.equal(t2.health.lastError.text.includes(SECRET), false);
	assert.equal(t2.cost.full, 840, 'cost kept from the last session that reported it');
	assert.equal((await t.toolsOf('personal', 'trade')).tools[0].tk, 300, 'sizes kept while no usage came with the status');
	for (let i = 0; i < 15; i++) await t.noteLive('personal', STATUS(), {});
	assert.equal((await t.view('personal')).accounts[0].servers.find((r) => r.id === 'trade').health.starts, 10, 'last 10 only');
	assert.deepEqual((await t.toolsOf('personal', 'nothing')).tools, []);
	await assert.rejects(() => t.toolsOf('nobody', 'trade'), /unknown account/);
});

test('Blocked lists every deny rule with what it matches and who added it, and the per-folder /mcp switches', async () => {
	const f = fixture(); const t = f.make();
	await t.set('personal', { kind: 'server', id: 'notes', enabled: false });
	const b = (await t.view('personal')).accounts[0].blocked;
	assert.deepEqual(b.rules.map((r) => [r.text, r.kind, r.by, r.matches]), [
		['flights', 'name', 'settings', ['flights']],
		['https://evil.example.com/*', 'url', 'settings', ['blocked']],
		['notes', 'name', 'build', ['notes']],
	]);
	assert.deepEqual(b.folders.map((x) => x.names), [['claude.ai Drive', 'notes']]);
	assert.deepEqual((await t.view('work')).accounts[0].blocked, { rules: [], folders: [] });
});

test('plugin costs: asked on Check now once per version, kept per profile, uninstalled ones dropped', async () => {
	const f = fixture(); const calls = [];
	const pluginCost = async ({ installPath, name, env }) => { calls.push([name, env?.WHO]); if (name === 'pw') assert.match(installPath, /pw/); return name === 'pw' ? { alwaysOn: 80, onInvoke: 2700, parts: { skills: 1, hooks: 1, mcp: 1 } } : { error: `no such folder ${installPath}` }; };
	const t = f.make({ pluginCost, envFor: (a) => ({ WHO: a }), probe: async () => ({ servers: [], plugins: [], pluginErrors: 0, cwd: f.home, usage: null }) });
	await t.check('personal');
	let p = (await t.view('personal')).accounts[0].plugins;
	assert.deepEqual(p.find((x) => x.id === 'pw@market').cost, { alwaysOn: 80, onInvoke: 2700, parts: { skills: 1, hooks: 1, mcp: 1 }, error: null, at: p.find((x) => x.id === 'pw@market').cost.at });
	assert.match(p.find((x) => x.id === 'other@market').cost.error, /no such folder/);
	assert.deepEqual(calls.sort(), [['other', 'personal'], ['pw', 'personal']]);
	await t.check('personal');
	assert.deepEqual(calls.map((c) => c[0]).sort(), ['other', 'pw'], 'neither a good answer nor a fresh error is asked again');
	t.state.pcost.personal['other@market'].at -= 3700_000; await t.check('personal');
	assert.deepEqual(calls.map((c) => c[0]).sort(), ['other', 'other', 'pw'], 'an error is asked again after an hour');
	// a new version is asked again; until then the old answer is not shown for it
	const ipf = path.join(f.home, '.claude', 'plugins', 'installed_plugins.json'), ip = JSON.parse(fs.readFileSync(ipf, 'utf8'));
	ip.plugins['pw@market'][0].version = '1.1'; delete ip.plugins['other@market']; fs.writeFileSync(ipf, JSON.stringify(ip));
	assert.equal((await t.view('personal')).accounts[0].plugins.find((x) => x.id === 'pw@market').cost, null);
	await t.check('personal');
	assert.equal(calls.filter((c) => c[0] === 'pw').length, 2);
	assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(f.data, 'tools.json'), 'utf8')).pcost.personal), ['pw@market']);
});

test('the probe\'s usage reaches noteLive through check', async () => {
	const f = fixture();
	const t = f.make({ probe: async () => ({ servers: STATUS(), plugins: [], pluginErrors: 0, cwd: f.home, usage: USAGE }) });
	const a = await t.check('personal');
	assert.equal(a.servers.find((r) => r.id === 'trade').cost.full, 840);
});

test('parseDetails reads plugin details output', () => {
	const out = `\x1b[1mfrontend-design 1.1.1\x1b[0m
  Description: Frontend design skill
Component inventory
  Skills (1)  frontend-design
  Agents (0)
  Hooks (2)
  MCP servers (1)  playwright  (tool schemas resolved at runtime; not counted)
  LSP servers (0)

Projected token cost
  Always-on:   ~80 tok   added to every session

Per-component (rounded)
  component        always-on  on-invoke
  frontend-design        ~80      ~2.7k
  other                  ~10      1,204

  On-invoke cost is paid each time a skill or agent fires.`;
	assert.deepEqual(parseDetails(out), { alwaysOn: 80, onInvoke: 2700, parts: { skills: 1, agents: 0, hooks: 2, mcp: 1, lsp: 0 } });
	assert.deepEqual(parseDetails('Plugin "x" not found.'), { alwaysOn: null, onInvoke: null, parts: {} });
	assert.equal(tok('~1.2M'), 1200000); assert.equal(tok('n/a'), null);
});
