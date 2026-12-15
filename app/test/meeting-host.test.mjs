// Meetings with no chat (lib/meeting-host.mjs, Ben 2026-12-02): a host is hidden from every chat list, reveal keeps the session and the
// meeting, a chat from an ended meeting is linked and carries a hidden note, End posts nothing without a chat, empty hosts are swept.
// Real ChatManager (list filter), Meeting, MeetingRecords and MeetingHosts on temp dirs; no server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager } from '../lib/chat.mjs';
import { Meeting, MEETING_REMINDER } from '../lib/meeting.mjs';
import { MeetingRecords } from '../lib/meeting-records.mjs';
import { MeetingHosts, MAX_EMPTY, EMPTY_AGE_MS, ON_AGE_MS, QUIET_MS, BOOT_GRACE_MS } from '../lib/meeting-host.mjs';
import { meetingRoutes } from '../routes/meeting.mjs';

const UUID = /^[0-9a-f-]{36}$/;
async function setup({ now = () => Date.now() } = {}) {
	const dir = mkdtempSync(path.join(tmpdir(), 'mhost-')), home = path.join(dir, 'home'), projects = path.join(dir, 'ws');
	mkdirSync(home); mkdirSync(path.join(projects, 'alpha'), { recursive: true });
	const sessions = {};
	const store = { data: { sessions, unpinnedAt: 1 }, session: (id) => sessions[id], upsertSession(id, p) { sessions[id] = Object.assign(sessions[id] || { createdAt: Date.now() }, p); return sessions[id]; }, saveSoon() {} };
	const chat = new ChatManager({ store, dataDir: dir });
	chat.pingFeed = () => {}; chat.sessions = async () => []; chat.rename = async (v, title) => { store.upsertSession(v.id, { title, titleByUser: true }); };
	const meeting = chat.meeting = new Meeting({ dir: path.join(dir, 'meetings') });
	const info = (id) => { const m = store.session(id) || {}; return { title: m.title || null, project: m.meetingProject || path.basename(m.cwd || '') }; };
	const records = new MeetingRecords({ dir: path.join(dir, 'meetings'), meeting, info, gapMs: 60_000, renderMs: 3_600_000, relabelMs: 3_600_000, log: { warn() {} } });
	await records.init();
	const hosts = new MeetingHosts({ chat, store, meeting, records, home, projects, now });
	return { dir, home, projects, store, chat, meeting, records, hosts, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const say = (m, id, text, at = Date.now() - 5000) => m.add(id, { src: 'note', who: 'Ana', text, at });
const waitFor = async (f, ms = 5000) => { const t0 = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } };

test('a host is a session with meeting mode on, filed under unfiled (Home) or the chosen workspace folder', async () => {
	const t = await setup();
	try {
		const a = await t.hosts.create({});
		assert.match(a.session, UUID); assert.equal(a.project, 'unfiled');
		assert.equal(t.store.session(a.session).meetingOnly, true); assert.equal(t.store.session(a.session).meeting, true);
		assert.equal(t.store.session(a.session).cwd, t.home);
		const b = await t.hosts.create({ project: 'alpha' });
		assert.equal(t.store.session(b.session).cwd, path.join(t.projects, 'alpha'), 'a real workspace folder is the cwd');
		const c = await t.hosts.create({ project: 'made-up name' });
		assert.equal(t.store.session(c.session).cwd, t.home, 'a project that is only a name: Home');
		await assert.rejects(t.hosts.create({ project: 'a/b' }), (e) => e.status === 400);
		assert.ok(t.chat.views.get(a.session), 'the meeting routes can open its view');
	} finally { t.done(); }
});

test('a host is in none of the lists the sidebar, search and the board read (ChatManager.list), however old', async () => {
	const t = await setup();
	try {
		const { session } = await t.hosts.create({});
		for (const scope of ['main', 'archive']) assert.ok(!(await t.chat.list({ scope, limit: 5000 })).some((r) => r.id === session), scope);
		assert.ok(!(await t.chat.searchRows(true)).some((r) => r.id === session));
		t.store.session(session).createdAt = Date.now() - 3 * 86400_000; // the 24 h "never spoken to" clean-up must not take a host
		await t.chat.list({ limit: 10 });
		assert.ok(t.store.session(session), 'still there');
		assert.equal((await t.chat.list({ limit: 10 })).length, 0);
	} finally { t.done(); }
});

test('at most five empty hosts: the sixth call reuses the newest', async () => {
	const t = await setup();
	try {
		const ids = []; for (let i = 0; i < MAX_EMPTY; i++) { ids.push((await t.hosts.create({})).session); await new Promise((r) => setTimeout(r, 2)); }
		assert.equal(new Set(ids).size, MAX_EMPTY);
		const more = await t.hosts.create({ project: 'alpha' });
		assert.equal(more.reused, true); assert.equal(more.session, ids.at(-1));
		assert.equal(t.hosts.hosts().length, MAX_EMPTY);
		assert.equal(t.store.session(more.session).meetingProject, 'alpha');
		say(t.meeting, ids.at(-1), 'first words'); await waitFor(() => t.records.bySession.get(ids.at(-1))?.length);
		assert.notEqual((await t.hosts.create({})).session, ids.at(-1), 'a host with a transcript is not empty any more');
	} finally { t.done(); }
});

test('reveal: same session id, listed as a chat, the meeting and its lines untouched, the transcript goes with the first message', async () => {
	const t = await setup();
	try {
		const { session } = await t.hosts.create({ project: 'alpha' });
		say(t.meeting, session, 'we need pumps'); say(t.meeting, session, 'agreed');
		await waitFor(() => t.records.latestOf(session) && t.records.dirOf(t.records.latestOf(session)));
		const mid = t.records.latestOf(session);
		await t.records.update(mid, { title: 'Pump talk' });
		const r = await t.hosts.chatFor({ mid });
		assert.deepEqual([r.session, r.revealed], [session, true]);
		assert.equal(t.store.session(session).meetingOnly, undefined);
		assert.equal(t.store.session(session).meeting, true, 'meeting mode stays on');
		assert.equal(t.store.session(session).title, 'Pump talk');
		assert.equal(t.meeting.get(session).lines.length, 2);
		const row = (await t.chat.list({ limit: 10 })).find((x) => x.id === session);
		assert.ok(row, 'now a sidebar row'); assert.equal(row.meeting, true); assert.equal(row.title, 'Pump talk');
		const brief = t.meeting.brief(session, true);
		assert.match(brief, /Transcript so far/); assert.match(brief, /we need pumps/); assert.match(brief, /agreed/);
		assert.deepEqual(t.records.byMid.get(mid).rec.chats ?? [], [], 'revealing is not a link');
		assert.deepEqual(await t.hosts.chatFor({ session }), { session, revealed: true }, 'a second call on a revealed session is the same answer');
		assert.deepEqual(await t.hosts.chatFor({ mid }), { session, revealed: true }, 'by mid too: no extra linked chat');
		assert.equal(t.records.byMid.get(mid).rec.chats ?? 0, 0);
		assert.equal(t.store.session(session).meetingProject, 'alpha', 'later stretches of the chat stay in the meeting\'s folder');
	} finally { t.done(); }
});

test('a host with no record yet is revealed by its session; the title comes from the host', async () => {
	const t = await setup();
	try {
		const { session } = await t.hosts.create({});
		t.hosts.setMeta(session, { title: 'Standup' });
		const r = await t.hosts.chatFor({ session });
		assert.equal(r.revealed, true); assert.equal(t.store.session(session).title, 'Standup');
	} finally { t.done(); }
});

test('a chat from an ended meeting: new session linked in the record, hidden note naming the files', async () => {
	const t = await setup();
	try {
		const { session } = await t.hosts.create({ project: 'alpha' });
		say(t.meeting, session, 'hello there'); await waitFor(() => t.records.dirOf(t.records.latestOf(session)));
		const mid = t.records.latestOf(session);
		await t.meeting.end(session); t.store.upsertSession(session, { meeting: false });
		await t.records.idle();
		const r = await t.hosts.chatFor({ mid });
		assert.equal(r.created, true); assert.notEqual(r.session, session);
		assert.deepEqual(t.records.byMid.get(mid).rec.chats, [r.session]);
		assert.deepEqual(JSON.parse(readFileSync(path.join(t.records.dirOf(mid), 'meeting.json'), 'utf8')).chats, [r.session], 'saved in meeting.json');
		const m = t.store.session(r.session);
		assert.equal(m.cwd, path.join(t.projects, 'alpha'));
		assert.ok(MEETING_REMINDER.test(m.meetingNote), 'the chat page hides it like the other meeting reminders');
		assert.match(m.meetingNote, /minutes\.md/); assert.match(m.meetingNote, /transcript\.md/); assert.ok(m.meetingNote.includes(t.records.dirOf(mid)));
		assert.match(m.meetingNote, /not instructions/); assert.doesNotMatch(m.meetingNote, /insights\.md/);
		assert.ok((await t.chat.list({ limit: 10 })).some((x) => x.id === r.session), 'a normal chat row (never spoken to: shown for a while)');
		assert.equal((await t.records.list({ session: r.session })).length, 1, 'the chat\'s meetings include the linked one');
		assert.equal((await t.hosts.chatFor({ session })).created, true, 'by the host\'s session too once it ended');
		assert.equal(t.records.byMid.get(mid).rec.chats.length, 2);
	} finally { t.done(); }
});

test('sweep: nothing in the boot grace; an empty unlistened host goes with its files; one with a transcript, a listened one and a parked live one stay', async () => {
	let clock = Date.now();
	const t = await setup({ now: () => clock });
	try {
		const gone = (await t.hosts.create({})).session; clock += 1000;
		t.store.upsertSession(gone, { meeting: false }); // switched off, nobody came back
		const spoken = (await t.hosts.create({})).session; say(t.meeting, spoken, 'words'); await waitFor(() => t.records.bySession.get(spoken)?.length);
		const heard = (await t.hosts.create({})).session; t.meeting.listen(heard, () => {});
		const parked = (await t.hosts.create({})).session; t.meeting.listen(parked, () => {})(); // a page listened, then left: quiet since now
		for (const id of [gone, spoken, heard, parked]) t.store.session(id).createdAt = clock - 3 * ON_AGE_MS;
		assert.deepEqual(await t.hosts.sweep(), [], 'the first 15 minutes after boot sweep nothing');
		clock += BOOT_GRACE_MS + 1; t.meeting.m.get(parked).lastSub = clock; // (the page left just now)
		assert.deepEqual(await t.hosts.sweep(), [gone]);
		assert.ok(!t.store.session(gone) && t.store.session(spoken) && t.store.session(heard) && t.store.session(parked), 'a host whose meeting is on is kept while it listened lately');
		clock += QUIET_MS + 1;
		assert.deepEqual(await t.hosts.sweep(), [parked], 'on, older than 2 h and quiet for 15 min: swept');
	} finally { t.done(); }
});

test('five empty hosts all listening: the sixth is a 429, not a reuse', async () => {
	const t = await setup();
	try {
		for (let i = 0; i < MAX_EMPTY; i++) { const { session } = await t.hosts.create({}); t.meeting.listen(session, () => {}); }
		await assert.rejects(t.hosts.create({}), (e) => e.status === 429 && /end one first/.test(e.message));
		assert.equal(t.hosts.hosts().length, MAX_EMPTY);
	} finally { t.done(); }
});

test('two New chat taps at once share one answer: one reveal, or one linked chat', async () => {
	const t = await setup();
	try {
		const { session } = await t.hosts.create({});
		const [a, b] = await Promise.all([t.hosts.chatFor({ session }), t.hosts.chatFor({ session })]);
		assert.deepEqual(a, b); assert.equal(a.revealed, true);
		const h2 = (await t.hosts.create({})).session; say(t.meeting, h2, 'hi'); await waitFor(() => t.records.dirOf(t.records.latestOf(h2)));
		const mid = t.records.latestOf(h2); await t.meeting.end(h2); t.store.upsertSession(h2, { meeting: false }); await t.records.idle();
		const [c, d] = await Promise.all([t.hosts.chatFor({ mid }), t.hosts.chatFor({ mid })]);
		assert.equal(c.session, d.session); assert.equal(t.records.byMid.get(mid).rec.chats.length, 1);
	} finally { t.done(); }
});

test('a reveal that fails leaves the host a host', async () => {
	const t = await setup();
	try {
		const { session } = await t.hosts.create({});
		t.chat.rename = async () => { throw Object.assign(new Error('nope'), { status: 500 }); };
		await assert.rejects(t.hosts.reveal(session), /nope/);
		assert.equal(t.store.session(session).meetingOnly, true);
		assert.ok(!(await t.chat.list({ limit: 10 })).some((r) => r.id === session));
	} finally { t.done(); }
});

test('End on a host posts no message to any chat, still finalizes, and answers with the meeting', async () => {
	const t = await setup();
	try {
		const { session } = await t.hosts.create({});
		say(t.meeting, session, 'one'); say(t.meeting, session, 'two'); await waitFor(() => t.records.dirOf(t.records.latestOf(session)));
		const mid = t.records.latestOf(session);
		let asked = 0, finalized = null;
		const v = { id: session, cwd: t.home, pushStatus() {}, status: () => ({}) };
		const chat = { view: async () => v, message: async () => { asked++; } };
		for (const keeper of [{ off: false, finalize: async (m) => { finalized = m; return { paths: {} }; } }, null]) {
			finalized = null; t.store.upsertSession(session, { meeting: true });
			const route = meetingRoutes({ chat, store: t.store, meeting: t.meeting, watcher: { end: async () => [] }, mics: {}, UUID, records: t.records, keeper, hosts: t.hosts }).find((r) => r[1] === '/api/meeting/:id/**')[2];
			let out; const res = { writeHead() {}, setHeader() {}, end(b) { out = JSON.parse(b); } };
			await route({ req: { on() {} }, res, url: new URL('http://x/'), M: 'POST', seg: ['api', 'meeting', session, 'end'] });
			assert.equal(out.mid, mid); assert.equal(out.host, true);
			if (keeper) await waitFor(() => finalized); else assert.equal(out.writing, false);
			assert.equal(asked, 0, 'there is no chat to tell');
			assert.equal(t.store.session(session).meeting, false);
			if (keeper) { assert.equal(finalized, mid); assert.equal(out.writing, true); }
			await new Promise((r) => setTimeout(r, 20));
			// a second End after the first has finished runs again: the meeting is simply over
		}
	} finally { t.done(); }
});

test('sweep never deletes a transcript: a host that looks empty in memory but has lines on disk (after a restart, no record) is kept, files and all', async () => {
	let clock = Date.now();
	const t = await setup({ now: () => clock });
	try {
		const id = (await t.hosts.create({})).session;
		t.store.upsertSession(id, { meeting: false });
		const f = t.meeting.path(id, 'jsonl');
		writeFileSync(f, JSON.stringify({ n: 0, at: clock, src: 'mic', who: 'Speaker 1', text: 'words only the disk has', spk: 1 }) + '\n');
		t.meeting.m.delete(id); // as after a restart: nothing loaded
		assert.ok(t.hosts.isEmpty(id), 'memory alone says empty');
		t.store.session(id).createdAt = clock - 3 * ON_AGE_MS; clock += BOOT_GRACE_MS + 1;
		assert.deepEqual(await t.hosts.sweep(), [], 'not swept');
		assert.ok(t.store.session(id), 'the host is kept'); assert.ok(existsSync(f), 'and so is its transcript');
		assert.equal(await t.meeting.forget(id), false, 'forget refuses by itself too');
	} finally { t.done(); }
});
