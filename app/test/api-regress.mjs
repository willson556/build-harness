// node test/api-regress.mjs [base] [secondPort] [runDir] — engine-level checks for the bugs the
// 2026-09-17 QA pass found. Needs a THROWAWAY instance started with MAX_WORKING=2 on runDir/{data,scratch}.
// To see state exactly as a restarted server would, the test boots a second instance on the same
// dirs at the moment it needs one (a long-running one would hold its own stale copy of meta.json).
import { execSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const BASE = process.argv[2] || 'http://127.0.0.1:3996';
const SECOND_PORT = process.argv[3] || '';
const RUN = process.argv[4] || '';
const SECOND = SECOND_PORT && RUN ? `http://127.0.0.1:${SECOND_PORT}` : '';
let second = null;
async function freshSecond() {
	if (second) { second.kill('SIGKILL'); await new Promise((r) => setTimeout(r, 300)); }
	await new Promise((r) => setTimeout(r, 700)); // the first instance writes meta.json on a short debounce
	second = spawn(process.execPath, ['server.mjs'], { cwd: path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), stdio: 'ignore', env: { ...process.env, PORT: SECOND_PORT, DATA_DIR: `${RUN}/data`, SCRATCH_DIR: `${RUN}/scratch`, RESTRICT_CWD: `${RUN}/scratch`, DEFAULT_MODEL: 'claude-haiku-4-5-20251001' } });
	for (let i = 0; i < 40; i++) { if (await fetch(`${SECOND}/healthz`).then((r) => r.ok).catch(() => false)) return; await new Promise((r) => setTimeout(r, 150)); }
	throw new Error('second instance did not start');
}
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const raw = async (m, p, b, base = BASE, headers = {}) => { const r = await fetch(base + p, { method: m, headers: { ...(b !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: b === undefined ? undefined : typeof b === 'string' ? b : JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const api = async (m, p, b, base) => { const r = await raw(m, p, b, base); if (r.status >= 400) throw new Error(`${m} ${p} -> ${r.status} ${r.body.error || ''}`); return r.body; };
const sleep = (n) => new Promise((r) => setTimeout(r, n));

class Feed {
	constructor(id, base = BASE) { this.events = []; this.waiters = []; this.ctrl = new AbortController(); this.run(id, base); }
	async run(id, base) { try { const r = await fetch(`${base}/api/sessions/${id}/events`, { signal: this.ctrl.signal }); const dec = new TextDecoder(); let buf = ''; for await (const c of r.body) { buf += dec.decode(c, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const d = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join(''); buf = buf.slice(i + 2); if (!d) continue; const ev = JSON.parse(d); this.events.push(ev); this.waiters = this.waiters.filter((w) => !w(ev)); } } } catch {} }
	wait(pred, label, timeout = 120_000) { return new Promise((res, rej) => { const hit = this.events.find(pred); if (hit) return res(hit); const t = setTimeout(() => rej(new Error('timed out: ' + label)), timeout); this.waiters.push((ev) => (pred(ev) ? (clearTimeout(t), res(ev), true) : false)); }); }
	results() { return this.events.filter((e) => e.t === 'result').length; }
	async turnDone(n) { await this.wait(() => this.results() > n, 'turn result'); await sleep(400); }
	text() { return this.events.filter((e) => e.t === 'assistant').flatMap((e) => e.blocks).filter((b) => b.type === 'text').map((b) => b.text).join('\n'); }
	users() { return this.events.filter((e) => e.t === 'user').map((e) => e.text); }
	close() { this.ctrl.abort(); }
}
const scratch = (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch').path;
const open = async () => { const { id } = await api('POST', '/api/sessions', { cwd: scratch }); const f = new Feed(id); await sleep(200); return { id, f }; };
const say = async (s, text, extra = {}) => { const n = s.f.results(); await api('POST', `/api/sessions/${s.id}/messages`, { text, ...extra }); await s.f.turnDone(n); };
const status = async (id, base) => (await api('GET', `/api/sessions/${id}`, undefined, base)).status;
const procs = (id) => execSync(`ps -eo args | grep -c "[-]-\\(session-id\\|resume\\)[= ]${id}" || true`).toString().trim();

try {
	/* ---- one process per transcript ---- */
	const a = await open();
	await say(a, 'Remember the word "heron". Reply with exactly: ok');
	const n0 = a.f.results();
	await api('POST', `/api/sessions/${a.id}/messages`, { text: 'Run `timeout 12 tail -f /dev/null; echo slow` and then reply "slow done".' });
	await a.f.wait((e) => e.t === 'assistant' && e.blocks.some((b) => b.type === 'tool_use'), 'tool started');
	check('"Sleep now" in the middle of a turn is refused', (await raw('POST', `/api/sessions/${a.id}/sleep`, {})).status === 409);
	check('archiving in the middle of a turn is refused', (await raw('PATCH', `/api/sessions/${a.id}`, { archived: true })).status === 409);
	await a.f.turnDone(n0);
	await api('POST', `/api/sessions/${a.id}/sleep`, {});
	const n1 = a.f.results();
	await Promise.all([api('POST', `/api/sessions/${a.id}/messages`, { text: 'Which word did I ask you to remember? One word.' }), sleep(50)]);
	await sleep(1500);
	check('waking right after a sleep never runs two processes on one transcript', Number(procs(a.id)) <= 1, `${procs(a.id)} process(es)`);
	await a.f.turnDone(n1);
	check('and nothing was lost', /heron/i.test(a.f.text()));

	/* ---- a rename sticks ---- */
	await api('PATCH', `/api/sessions/${a.id}`, { title: 'My chosen title' });
	await say(a, 'Reply with exactly: again');
	await sleep(1500);
	check('a title Sean chose survives the next turn', (await status(a.id)).title === 'My chosen title', (await status(a.id)).title);

	/* ---- a rewind is durable ---- */
	await say(a, 'Reply with exactly: to-be-rewound');
	const target = a.f.events.filter((e) => e.t === 'user').at(-1);
	check('user messages carry an id', /^[0-9a-f-]{36}$/.test(target.uuid || ''));
	await api('POST', `/api/sessions/${a.id}/rewind`, { userUuid: target.uuid });
	if (SECOND) { await freshSecond(); const f2 = new Feed(a.id, SECOND); await f2.wait((e) => e.t === 'caughtup', 'second instance caught up', 30_000); check('rebuilt from disk, the rewound message is still gone', !f2.users().some((t) => /to-be-rewound/.test(t)), f2.users().map((t) => t.slice(0, 20)).join(' | ')); f2.close(); }
	const fa = new Feed(a.id); await fa.wait((e) => e.t === 'caughtup', 'caught up');
	const nr = fa.results();
	await api('POST', `/api/sessions/${a.id}/messages`, { text: 'List every "Reply with exactly" instruction you were given in this conversation, one per line.' });
	await fa.wait(() => fa.results() > nr, 'turn after rewind');
	check('Claude no longer knows the rewound message', !/to-be-rewound/.test(fa.events.filter((e) => e.t === 'assistant').slice(-2).flatMap((e) => e.blocks).map((b) => b.text || '').join(' ')));
	fa.close(); a.f.close();

	/* ---- rewinding to the FIRST message starts the session over under the same id (Sean, 2026-09-30) ---- */
	// Claude Code refuses to start a session whose transcript exists, so the old transcript is shelved in data/rewound/.
	const r = await open();
	await api('PATCH', `/api/sessions/${r.id}`, { title: 'Kept across the restart' });
	await say(r, 'Remember the word "heron". Reply with exactly: ok');
	const firstMsg = r.f.events.find((e) => e.t === 'user');
	const rw = await api('POST', `/api/sessions/${r.id}/rewind`, { userUuid: firstMsg.uuid });
	check('rewinding to the first message is allowed and says it starts over', rw.fresh === true && /heron/.test(rw.text), JSON.stringify(rw).slice(0, 120));
	const shelved = RUN ? execSync(`ls ${RUN}/data/rewound 2>/dev/null | grep -c "^${r.id}\\."`).toString().trim() : '?';
	check('the old transcript was shelved under data/rewound, not deleted', shelved === '1' || shelved === '?', `${shelved} file(s)`);
	const fr = new Feed(r.id); await fr.wait((e) => e.t === 'caughtup', 'caught up after the fresh start');
	check('the session reads as brand new: no messages, title Sean gave it kept', fr.users().length === 0 && (await status(r.id)).title === 'Kept across the restart', `${fr.users().length} messages · ${(await status(r.id)).title}`);
	r.f.close(); r.f = fr; // the rewind ended every open stream on purpose; this one is the live one
	// Asking the model what it remembers would not prove anything: Claude Code's auto-memory saved "heron" to the
	// project's shared memory folder earlier in this run. The transcript is the evidence.
	await say(r, 'Reply with exactly: fresh-start');
	check('the same id continues as a new conversation: one message in it, the old one gone', fr.users().length === 1 && !fr.users().some((t) => /heron/.test(t)), fr.users().map((t) => t.slice(0, 30)).join(' | '));
	if (SECOND) { await freshSecond(); const f2 = new Feed(r.id, SECOND); await f2.wait((e) => e.t === 'caughtup', 'second instance caught up', 30_000); check('rebuilt from disk it is the same one-message conversation', f2.users().length === 1 && !f2.users().some((t) => /heron/.test(t)), f2.users().map((t) => t.slice(0, 30)).join(' | ')); f2.close(); }
	check('and it is still the same session id in the list', (await api('GET', '/api/sessions?scope=main')).sessions.some((s) => s.id === r.id));
	fr.close(); r.f.close();

	/* ---- permission leaks ---- */
	const b = await open();
	await api('PATCH', `/api/sessions/${b.id}`, { mode: 'default' });
	const nb = b.f.results();
	await api('POST', `/api/sessions/${b.id}/messages`, { text: 'Run exactly: touch always-a.txt' });
	const card = await b.f.wait((e) => e.t === 'permission', 'approval card');
	await api('POST', `/api/sessions/${b.id}/respond`, { reqId: card.reqId, decision: 'allow', always: true });
	await b.f.turnDone(nb);
	check('"Always allow" on one command does not change the session\'s mode', (await status(b.id)).mode === 'default', (await status(b.id)).mode);
	const nb2 = b.f.results(); const before = b.f.events.filter((e) => e.t === 'permission').length;
	await api('POST', `/api/sessions/${b.id}/messages`, { text: 'Use the Write tool to create still-asks.txt containing the word hi.' });
	const asked = await b.f.wait((e) => e.t === 'permission' && b.f.events.filter((x) => x.t === 'permission').length > before, 'Write still asks', 60_000).catch(() => null);
	check('and a file write still asks first', Boolean(asked));
	if (asked) await api('POST', `/api/sessions/${b.id}/respond`, { reqId: asked.reqId, decision: 'deny' });
	await b.f.turnDone(nb2);
	check('an unavailable mode is refused and not saved', (await raw('PATCH', `/api/sessions/${b.id}`, { mode: 'auto' })).status === 409 && (await status(b.id)).mode === 'default', (await status(b.id)).mode);
	check('an unavailable model is refused and not saved', (await raw('PATCH', `/api/sessions/${b.id}`, { model: 'no-such-model-xyz' })).status === 409);
	b.f.close();

	/* ---- queue: order, and Stop holds it ---- */
	const c = await open();
	const nc = c.f.results();
	await api('POST', `/api/sessions/${c.id}/messages`, { text: 'Run `timeout 6 tail -f /dev/null; echo x` then reply "first".' });
	await c.f.wait((e) => e.t === 'assistant' && e.blocks.some((x) => x.type === 'tool_use'), 'tool started');
	await api('POST', `/api/sessions/${c.id}/messages`, { text: 'Reply with exactly: Q-ONE', when: 'after' });
	await api('POST', `/api/sessions/${c.id}/messages`, { text: 'Reply with exactly: Q-TWO', when: 'after' });
	await api('POST', `/api/sessions/${c.id}/interrupt`, {});
	await c.f.turnDone(nc); await sleep(1500);
	const held = (await status(c.id)).queued;
	check('Stop holds queued messages instead of sending them', held.length === 2 && held.every((q) => q.reason === 'held') && !c.f.users().some((t) => /Q-ONE/.test(t)), JSON.stringify(held.map((q) => q.reason)));
	if (SECOND) { await freshSecond(); check('queued messages survive a restart (as held)', (await status(c.id, SECOND)).queued.length === 2); }
	const nc2 = c.f.results();
	await api('POST', `/api/sessions/${c.id}/unqueue`, { id: held[0].id, send: true });
	await c.f.turnDone(nc2);
	check('a held message can be sent by hand', c.f.users().some((t) => /Q-ONE/.test(t)) && (await status(c.id)).queued.length === 1);
	check('/clear is not passed into the live process', (await raw('POST', `/api/sessions/${c.id}/messages`, { text: '/clear now' })).status === 409);
	c.f.close();

	/* ---- the cap, under a stampede (MAX_WORKING=2) ---- */
	const many = await Promise.all([open(), open(), open()]);
	let peak = 0; const watch = setInterval(async () => { const h = await raw('GET', '/healthz'); peak = Math.max(peak, h.body.working || 0); }, 150);
	await Promise.all(many.map((s, i) => api('POST', `/api/sessions/${s.id}/messages`, { text: `Run \`timeout 5 tail -f /dev/null; echo cap-${i}\` then reply "cap-${i}".` })));
	await Promise.all(many.map((s) => s.f.wait((e) => e.t === 'result', 'cap turn', 180_000)));
	clearInterval(watch);
	check('three simultaneous first messages never exceed a cap of two', peak <= 2, `peak ${peak}`);
	check('and none was lost', many.every((s, i) => new RegExp(`cap-${i}`).test(s.f.text())));
	many.forEach((s) => s.f.close());

	/* ---- the model picker is right on a cold boot, before any session has woken (2026-09-24) ---- */
	// The list lives inside a live Claude Code process. When it was only learned on wake, a restart left
	// every page on four bare fallback names until something woke: Sean saw that 14 hours after a restart.
	if (SECOND) {
		const cold = JSON.parse(execSync(`cat ${RUN}/data/meta.json`).toString());
		delete cold.models; // a store that has never seen a model list, the way it looks right after an upgrade
		execSync(`cat > ${RUN}/data/meta.json`, { input: JSON.stringify(cold) });
		await freshSecond();
		let rows = [];
		for (let i = 0; i < 40; i++) { // the warm-up is async: it must not hold up serving the page
			const probe = new Feed(a.id, SECOND); // opening a stream must not wake the session
			await sleep(500);
			rows = probe.events.find((e) => e.t === 'hello')?.models || [];
			probe.close();
			if (rows.length) break;
		}
		check('the cold-boot list did not need the session woken', (await status(a.id, SECOND)).state === 'asleep', (await status(a.id, SECOND)).state);
		check('a cold boot serves the real model list without waking a session', rows.length >= 4 && rows.every((r) => r.name && r.description), rows.map((r) => r.name).join(' | ') || 'none');
		check('and the rows say which model each one resolves to', rows.some((r) => /claude-/.test(r.resolvedModel || '')), rows.map((r) => r.resolvedModel).filter(Boolean).join(' | ') || 'none');
	}

	/* ---- validation ---- */
	const v = await open();
	const codes = {
		'null body': (await raw('POST', `/api/sessions/${v.id}/messages`, 'null')).status,
		'images:[null]': (await raw('POST', `/api/sessions/${v.id}/messages`, { text: 'x', images: [null] })).status,
		'13 images': (await raw('POST', `/api/sessions/${v.id}/messages`, { text: 'x', images: Array(13).fill({ mediaType: 'image/png', data: 'AA==' }) })).status,
		'200k+ text': (await raw('POST', `/api/sessions/${v.id}/messages`, { text: 'x'.repeat(200_001) })).status,
		'fork before first message': (await raw('POST', `/api/sessions/${v.id}/fork`, {})).status,
		'/vendor/__proto__': (await raw('GET', '/vendor/__proto__')).status,
		'/%zz': (await raw('GET', '/%zz')).status,
		'blank X-Forwarded-For': (await raw('GET', '/api/me', undefined, BASE, { 'x-forwarded-for': ' ' })).status
	};
	check('bad input gets a 4xx, never a 500', Object.values(codes).every((c) => c >= 400 && c < 500), JSON.stringify(codes));
	/* ---- a PDF attachment read back from disk, the way a restarted server sees it (2026-10-20): the transcript holds
	   only the path line, and it must come back as a chip, named after the file on disk, with the line gone ---- */
	if (SECOND) {
		const { pdf } = await import('./pdf.mjs');
		const pz = await open();
		await say(pz, 'What is the secret word in the attached PDF? The word only.', { files: [{ name: 'Secret note (draft).pdf', mediaType: 'application/pdf', data: pdf('The secret word is PELICAN').toString('base64') }] });
		check('the PDF was read', /pelican/i.test(pz.f.text()), pz.f.text().slice(0, 40));
		await api('POST', `/api/sessions/${pz.id}/sleep`, {});
		await freshSecond(); const fz = new Feed(pz.id, SECOND); await fz.wait((e) => e.t === 'caughtup', 'second instance caught up', 30_000);
		const back = fz.events.find((e) => e.t === 'user' && e.files?.length);
		check('rebuilt from disk, the PDF is a chip again and the path line is gone', back && /^\/uploads\/[\w-]+\/[a-z0-9]+-0-Secret-note-draft\.pdf$/.test(back.files[0].url) && back.files[0].name === 'Secret-note-draft.pdf' && back.files[0].pages === 1 && back.text === 'What is the secret word in the attached PDF? The word only.', JSON.stringify(back && { text: back.text, files: back.files }));
		check('the chip still opens the file on the restarted server', back && (await fetch(SECOND + back.files[0].url)).headers.get('content-type') === 'application/pdf');
		fz.close(); pz.f.close();
	}

	check('renaming a brand-new session is kept for later instead of failing', (await raw('PATCH', `/api/sessions/${v.id}`, { title: 'Named before first message' })).status === 200);
	const page = await fetch(BASE + '/');
	check('the page is served with a CSP that forbids remote images and inline script', /img-src 'self' data: blob:/.test(page.headers.get('content-security-policy') || '') && !/<script>(?!\s*<)/.test(await page.text()));
	v.f.close();
} catch (err) { failed++; console.log(`${ms()} FAIL ${err.message.split('\n')[0].slice(0, 300)}`); }
second?.kill('SIGKILL');
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
