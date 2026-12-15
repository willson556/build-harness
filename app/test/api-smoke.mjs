// node test/api-smoke.mjs [base] — drives the chat API end to end against a THROWAWAY
// instance (scratch DATA_DIR + SCRATCH_DIR, Haiku). Never point this at the real one.
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const only = process.argv[3];
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${j.error || ''}`); return j; };

// Minimal SSE reader with the same resume contract the phone uses.
class Feed {
	constructor(id) { this.id = id; this.events = []; this.status = null; this.waiters = []; this.epoch = ''; this.seq = 0; this.open(); }
	async open() {
		this.ctrl = new AbortController();
		const r = await fetch(`${BASE}/api/sessions/${this.id}/events?after=${this.seq}&epoch=${this.epoch}`, { signal: this.ctrl.signal });
		const dec = new TextDecoder(); let buf = '';
		try {
			for await (const chunk of r.body) {
				buf += dec.decode(chunk, { stream: true });
				let i; while ((i = buf.indexOf('\n\n')) >= 0) {
					const block = buf.slice(0, i); buf = buf.slice(i + 2);
					const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
					if (!data) continue;
					const ev = JSON.parse(data);
					if (ev.t === 'hello') { if (ev.reset) this.events = []; this.epoch = ev.epoch; this.status = ev.status; }
					if (ev.t === 'status') this.status = ev.status;
					if (ev.seq) this.seq = ev.seq;
					this.events.push(ev);
					this.waiters = this.waiters.filter((w) => !w(ev));
				}
			}
		} catch {}
	}
	close() { this.ctrl.abort(); }
	wait(pred, label, timeout = 120_000) {
		return new Promise((resolve, reject) => {
			const hit = this.events.find(pred); if (hit) return resolve(hit);
			const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), timeout);
			this.waiters.push((ev) => { if (!pred(ev)) return false; clearTimeout(timer); resolve(ev); return true; });
		});
	}
	since(n) { return this.events.slice(n); }
	text(from = 0) { return this.events.slice(from).filter((e) => e.t === 'assistant').flatMap((e) => e.blocks).filter((b) => b.type === 'text').map((b) => b.text).join('\n'); }
}
const untilStatus = async (id, pred, label, timeout = 150_000) => { const end = Date.now() + timeout; for (;;) { const s = (await api('GET', `/api/sessions/${id}`)).status; if (pred(s)) return s; if (Date.now() > end) throw new Error(`timed out waiting for status: ${label}`); await new Promise((r) => setTimeout(r, 2000)); } };

const scratch = (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch').path;
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
console.log(`${ms()} session ${id} in ${scratch}`);
const feed = new Feed(id);
await new Promise((r) => setTimeout(r, 300));

const turn = async (text, extra = {}) => { const mark = feed.events.length; await api('POST', `/api/sessions/${id}/messages`, { text, ...extra }); return mark; };
const done = (mark) => feed.wait((e) => e.t === 'result' && feed.events.indexOf(e) >= mark, 'turn result');

try {
	/* 1. plain streaming turn */
	let mark = await turn('Remember the word "quokka". Reply with exactly: hello-proto');
	await done(mark);
	check('streamed deltas arrived', feed.since(mark).some((e) => e.t === 'delta'));
	check('assistant text', /hello-proto/.test(feed.text(mark)), feed.text(mark).slice(0, 60));
	check('init carried model + slash commands', feed.events.some((e) => e.t === 'init' && e.commands?.length > 10), feed.events.find((e) => e.t === 'init')?.model);
	// the phase between tokens (2026-10-22): 'requesting' while the API has not answered yet, cleared by the first token; the turn's start on status
	check('the CLI\'s phase came through: waiting on the API before the first token', feed.since(mark).some((e) => e.t === 'activity' && e.kind === 'requesting') && feed.since(mark).some((e) => e.t === 'activity' && e.kind === null));
	check('status carried when the turn began while it ran', feed.since(mark).some((e) => e.t === 'status' && e.status.state === 'running' && e.status.since > 0));
	const st = await untilStatus(id, (s) => s.state === 'idle' && s.context?.max > 0, 'idle with context meter', 15_000).catch(() => null);
	check('status idle + context meter', Boolean(st), JSON.stringify(st?.context));
	check('the turn clock is cleared once idle', st && st.since === null && st.activity === null, JSON.stringify({ since: st?.since, activity: st?.activity }));

	/* 2. image as a real attachment */
	if (!only || only === 'image') {
		const { deflateSync, crc32 } = await import('node:zlib');
		const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
		const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 2;
		const raw = Buffer.concat(Array(64).fill(Buffer.concat([Buffer.from([0]), Buffer.concat(Array(64).fill(Buffer.from([30, 60, 220])))])));
		const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
		mark = await turn('What single color fills this image? One word.', { images: [{ mediaType: 'image/png', data: png.toString('base64') }] });
		await done(mark);
		check('image understood', /blue/i.test(feed.text(mark)), feed.text(mark).slice(0, 40));
		const userEv = feed.since(mark).find((e) => e.t === 'user');
		const img = await fetch(BASE + userEv.images[0]);
		check('uploaded image is served back for the transcript', img.ok && img.headers.get('content-type') === 'image/png', userEv.images[0]);
	}

	/* 2b. PDF as a real attachment (Sean, 2026-10-20): saved on the box, handed to Claude as a path it opens with Read */
	if (!only || only === 'pdf') {
		const { pdf } = await import('./pdf.mjs');
		mark = await turn('What is the secret word in the attached PDF? Reply with the word only.', { files: [{ name: 'Secret note (draft).pdf', mediaType: 'application/pdf', data: pdf('The secret word is PELICAN').toString('base64') }] });
		const userEv = await feed.wait((e) => e.t === 'user' && feed.events.indexOf(e) >= mark, 'user event');
		check('user event carries the file chip, not the path line', userEv.files?.length === 1 && userEv.files[0].name === 'Secret note (draft).pdf' && userEv.files[0].pages === 1 && !/Attached file/.test(userEv.text), JSON.stringify(userEv.files));
		check('upload name is what the route serves', /^\/uploads\/[\w-]+\/[a-z0-9]+-0-Secret-note-draft\.pdf$/.test(userEv.files[0].url), userEv.files[0].url);
		await done(mark);
		check('PDF read and understood', /pelican/i.test(feed.text(mark)), feed.text(mark).slice(0, 40));
		check('Claude opened it with the Read tool', feed.since(mark).some((e) => e.t === 'assistant' && e.blocks?.some((b) => b.type === 'tool_use' && b.name === 'Read' && /-0-Secret-note-draft\.pdf$/.test(b.input?.file_path || ''))));
		const got = await fetch(BASE + userEv.files[0].url);
		check('uploaded PDF is served back for the transcript', got.ok && got.headers.get('content-type') === 'application/pdf' && (await got.arrayBuffer()).byteLength > 300, got.headers.get('content-type'));
		const bad = await fetch(`${BASE}/api/sessions/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'x', files: [{ name: 'fake.pdf', mediaType: 'application/pdf', data: Buffer.from('hello').toString('base64') }] }) });
		check('a file that is not a PDF is refused with 415', bad.status === 415, String(bad.status));
		const five = await fetch(`${BASE}/api/sessions/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'x', files: Array(5).fill({ name: 'a.pdf', mediaType: 'application/pdf', data: 'JVBERi0=' }) }) });
		check('five PDFs are refused with 400', five.status === 400, String(five.status));
	}

	/* 3. danger list: skip-permissions mode, docker volume rm must stop and wait */
	if (!only || only === 'danger') {
		mark = await turn('Run exactly this bash command and nothing else: docker volume rm proto-test-volume-that-does-not-exist');
		const perm = await feed.wait((e) => e.t === 'permission' && feed.events.indexOf(e) >= mark, 'permission card');
		check('danger card raised in bypass mode', perm.danger?.rule === 'volumes', perm.danger?.reason);
		check('status says waiting on Sean', (await api('GET', `/api/sessions/${id}`)).status.state === 'requires_action');
		await api('POST', `/api/sessions/${id}/respond`, { reqId: perm.reqId, decision: 'deny' });
		await done(mark);
		check('deny reached Claude, command never ran', !feed.since(mark).some((e) => e.t === 'tool_result' && /No such volume|proto-test-volume/.test(e.text) && !/Deny|denied/i.test(e.text)), feed.text(mark).slice(0, 90).replace(/\n/g, ' '));
		mark = await turn('Run exactly: echo safe-command-ran');
		await done(mark);
		check('ordinary command runs with no card', feed.since(mark).some((e) => e.t === 'tool_result' && /safe-command-ran/.test(e.text)) && !feed.since(mark).some((e) => e.t === 'permission'));
	}

	/* 4. AskUserQuestion round trip */
	if (!only || only === 'ask') {
		mark = await turn('Use the AskUserQuestion tool to ask me whether I prefer tabs or spaces (options: Tabs, Spaces). Then reply with exactly "You chose: <my choice>", and on the next lines quote, word for word, every note I attached to my answer and anything else I wrote when answering.');
		const q = await feed.wait((e) => e.t === 'question' && feed.events.indexOf(e) >= mark, 'question card');
		check('question arrived as structured data', q.questions?.[0]?.options?.length >= 2, q.questions?.[0]?.question);
		// Sean, 2026-09-30: a note on every answer (Claude Code's own `annotations`) plus one about the answers as a whole (a message of his)
		await api('POST', `/api/sessions/${id}/respond`, { reqId: q.reqId, answers: { [q.questions[0].question]: 'Spaces' }, notes: { [q.questions[0].question]: 'four wide, never two' }, note: 'thanks for asking, kestrel' });
		const resolved = await feed.wait((e) => e.t === 'resolved' && e.reqId === q.reqId, 'card resolved');
		check('the card shows the answer and its note', resolved.answers?.[q.questions[0].question] === 'Spaces' && resolved.notes?.[q.questions[0].question] === 'four wide, never two', JSON.stringify(resolved).slice(0, 160));
		await done(mark);
		check('answer reached Claude', /You chose: Spaces/i.test(feed.text(mark)), feed.text(mark).slice(-40));
		check('the note on the answer reached Claude', /four wide, never two/i.test(feed.text(mark)), feed.text(mark).slice(-160).replace(/\n/g, ' '));
		check('the overall note reached Claude, in the same turn', /kestrel/i.test(feed.text(mark)) && feed.since(mark).filter((e) => e.t === 'result').length === 1, feed.text(mark).slice(-160).replace(/\n/g, ' '));
		check('the card shows the overall note too', resolved.note === 'thanks for asking, kestrel', JSON.stringify(resolved.note));
	}

	/* 5. queue for after vs send now, and Stop */
	if (!only || only === 'queue') {
		mark = await turn('Run `timeout 5 tail -f /dev/null; echo slow-step-done` and then reply "first turn finished".');
		await feed.wait((e) => e.t === 'assistant' && e.blocks.some((b) => b.type === 'tool_use') && feed.events.indexOf(e) >= mark, 'tool started');
		const r = await api('POST', `/api/sessions/${id}/messages`, { text: 'Reply with exactly: queued-message-delivered', when: 'after' });
		check('held while working', r.queued === true && (await api('GET', `/api/sessions/${id}`)).status.queued.length === 1);
		await done(mark);
		const second = await feed.wait((e) => e.t === 'result' && feed.events.indexOf(e) > feed.events.findIndex((x, i) => i >= mark && x.t === 'result'), 'second result');
		check('queued message went out after the turn', /queued-message-delivered/.test(feed.text(mark)) && Boolean(second));
		mark = await turn('Write a 600 word story about a lighthouse keeper.');
		await feed.wait((e) => e.t === 'delta' && feed.events.indexOf(e) >= mark, 'streaming started');
		await api('POST', `/api/sessions/${id}/interrupt`, {});
		const stopped = await done(mark);
		check('Stop ended the turn', stopped.subtype !== 'success', stopped.subtype);
		mark = await turn('Reply with exactly: still-here-after-stop');
		await done(mark);
		check('same live session keeps working after Stop', /still-here-after-stop/.test(feed.text(mark)) && !feed.since(mark).some((e) => e.t === 'error') && feed.status.awake);
	}

	/* 6. reconnect replay: a phone that was locked resumes from its last seq */
	const before = feed.events.filter((e) => e.seq).length; const lastSeq = feed.seq; const epoch = feed.epoch;
	feed.close();
	const again = await fetch(`${BASE}/api/sessions/${id}/events?after=${lastSeq - 3}&epoch=${epoch}`);
	const reader = again.body.getReader(); let got = ''; for (let i = 0; i < 6 && !got.includes('caughtup'); i++) got += new TextDecoder().decode((await reader.read()).value); reader.cancel();
	check('reconnect replays only what was missed', (got.match(/^id: /gm) || []).length === 3 && /"reset":false/.test(got), `${before} events total, replayed ${(got.match(/^id: /gm) || []).length}`);

	/* 7. sleep, then wake from disk with memory intact (needs SLEEP_AFTER_MS short on the test server) */
	if (!only || only === 'sleep') {
		console.log(`${ms()} waiting for auto-sleep…`);
		await untilStatus(id, (s) => !s.awake, 'asleep');
		check('went to sleep on its own, quietly', !feed.events.some((e) => e.t === 'error'), feed.events.find((e) => e.t === 'error')?.text);
		const f2 = new Feed(id); await new Promise((r) => setTimeout(r, 500));
		check('history rebuilt from disk for a cold open', f2.events.filter((e) => e.t === 'user').length >= 3 && f2.events.some((e) => e.t === 'assistant'), `${f2.events.filter((e) => e.seq).length} events`);
		const m2 = f2.events.length; const wakeAt = Date.now();
		await api('POST', `/api/sessions/${id}/messages`, { text: 'Which word did I ask you to remember at the very start? One word.' });
		await f2.wait((e) => e.t === 'delta' && f2.events.indexOf(e) >= m2, 'first token after wake');
		const wakeMs = Date.now() - wakeAt;
		await f2.wait((e) => e.t === 'result' && f2.events.indexOf(e) >= m2, 'result after wake');
		check('woke with memory intact', /quokka/i.test(f2.text(m2)), `first token ${wakeMs} ms after sending`);

		/* 8. Sean's rule: never sleep under a live background task */
		const m3 = f2.events.length;
		await api('POST', `/api/sessions/${id}/messages`, { text: 'Start the bash command `sleep 170` as a BACKGROUND task (run_in_background: true). Do not wait for it. Reply "started".' });
		await f2.wait((e) => e.t === 'result' && f2.events.indexOf(e) >= m3, 'bg turn result');
		const s1 = (await api('GET', `/api/sessions/${id}`)).status;
		check('background task visible in status', s1.bgTasks.length === 1, s1.bgTasks[0]?.description);
		console.log(`${ms()} holding 95 s past the sleep window with a background task alive…`);
		await new Promise((r) => setTimeout(r, 95_000));
		const s2 = (await api('GET', `/api/sessions/${id}`)).status;
		check('still awake because of the background task', s2.awake && s2.bgTasks.length === 1);
		await api('POST', `/api/sessions/${id}/stop-task`, { taskId: s2.bgTasks[0].id });
		await untilStatus(id, (s) => !s.awake, 'asleep after task stopped');
		check('slept once the background task was gone', true);
		f2.close();
	}
} catch (err) { failed++; console.log(`${ms()} FAIL ${err.message}`); }

const list = await api('GET', '/api/sessions?scope=main');
const row = list.sessions.find((s) => s.id === id);
check('session shows in the main list with a title', Boolean(row?.title) && !['New session', 'New chat'].includes(row.title), row && `"${row.title}" · ${row.project} · ctx ${row.context}% · ${row.model}`);
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
