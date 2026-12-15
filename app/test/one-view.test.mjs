// One View per chat (2026-11-23, task board: "some messages still aren't displayed after being queued ... only after a manual
// refresh"). Requests that arrive together for a chat not in memory each used to make their own View, the last one stored won,
// and a page whose event stream had got another one never saw that chat's messages again until it reloaded. No server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager } from '../lib/chat.mjs';

const ID = 'aaaaaaaa-1111-4222-8333-444444444444';
function setup() {
	const dir = mkdtempSync(path.join(tmpdir(), 'one-view-'));
	const meta = { cwd: dir, account: 'personal' };
	const store = { data: { sessions: { [ID]: meta }, unpinnedAt: 1 }, session: (id) => (id === ID ? meta : null), upsertSession() {}, saveSoon() {} };
	const mgr = new ChatManager({ store, dataDir: dir });
	// the chat list takes a while (it reads every transcript folder): that wait is where concurrent requests overlapped
	mgr.sessions = async () => { await new Promise((r) => setTimeout(r, 25)); return [{ sessionId: ID, cwd: dir, account: 'personal' }]; };
	mgr.loadHistory = async (v) => { await new Promise((r) => setTimeout(r, 5)); v.loaded = true; };
	return { mgr, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('requests that arrive together for a chat not in memory share one View', async () => {
	const t = setup();
	const first = t.mgr.view(ID); // the page's event stream
	await new Promise((r) => setTimeout(r, 2)); // the chat's other requests (status, branches, suggestions) a moment later
	const vs = await Promise.all([first, t.mgr.view(ID), t.mgr.view(ID), t.mgr.view(ID)]);
	for (const v of vs) assert.equal(v, t.mgr.views.get(ID));
	assert.equal(new Set(vs.map((v) => v.epoch)).size, 1);
	t.done();
});

test('what is emitted on the stored View reaches a stream opened during the race', async () => {
	const t = setup();
	const [streamView, other] = await Promise.all([t.mgr.view(ID), new Promise((r) => setTimeout(r, 2)).then(() => t.mgr.view(ID))]);
	const got = [];
	streamView.subs.add({ writableLength: 0, write: (line) => got.push(line) }); // what GET …/events does with the response
	other.emit({ t: 'user', uuid: 'u1', text: 'QUEUED-PROBE' }); // a queued message going out (deliver() emits on the stored View)
	assert.ok(got.some((l) => l.includes('QUEUED-PROBE')), 'the page would not have seen the message until a reload');
	t.done();
});
