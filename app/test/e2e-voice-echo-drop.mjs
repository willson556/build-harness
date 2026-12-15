// The echo filter end to end (task board, 2026-12-12: "drop the echo before it reaches the model", "a visible 'ignored: echo' indicator",
// "keep barge-in working"). A throwaway instance, a real Haiku turn and real speech (voice-svc). This script is the phone: it opens the
// conversation's voice stream with heard=1, "plays" every sentence the moment it arrives (reporting it as the players do), then:
//   1. posts Claude's own first sentence back, as the snapshot's words with `ago` on that sentence's playback (near=1): it must come back
//      { echo: true }, add nothing to the chat's conversation, and put an `echo` event (the "Ignored: echo" row) in the chat;
//   2. a false barge-in: Claude's second reply, cut by the "player" (cut: barge) as the echo of it starts, then the echo posted: dropped,
//      and the reply must be said again from the cut sentence (new audio events with a higher epoch, same words);
//   3. his own words over playback ("What about the garage door?", near=1, same timing): must go to Claude as a message;
//   4. the chat page shows the row: a .sysmsg.k-echo with "Ignored: echo" and "not from".
// Usage: V=$(mktemp -d /tmp/vcwd-XXXX); eval "$(app/test/instance.sh start RESTRICT_CWD=$V VOICE_CWD=$V)"; node app/test/e2e-voice-echo-drop.mjs "$BASE"
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
const base = process.argv[2]; if (!base) { console.error('usage: e2e-voice-echo-drop.mjs <base>'); process.exitCode = 2; }
const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };

if (base) {
	const { j: { id } } = await post('/api/voice/session', {});
	const audio = []; let open = true;
	const ac = new AbortController();
	(async () => { // the player: every sentence is "played" as it arrives, back to back, ~ its mp3 length
		const r = await fetch(`${base}/api/voice/events?session=${id}&heard=1`, { signal: ac.signal }); const rd = r.body.getReader(); let buf = '', playEnd = Date.now();
		while (open) {
			const { value, done } = await rd.read().catch(() => ({ done: true })); if (done) break;
			buf += Buffer.from(value).toString(); let i;
			while ((i = buf.indexOf('\n\n')) >= 0) {
				const line = buf.slice(0, i); buf = buf.slice(i + 2); if (!line.startsWith('data: ')) continue;
				const ev = JSON.parse(line.slice(6)); if (ev.t !== 'audio' || !ev.text) continue;
				const dur = Math.max(600, Math.round((Buffer.from(ev.data, 'base64').length * 8) / 32)); // mp3 at ~32 kbit/s: bytes*8/32 ms
				const start = Math.max(Date.now(), playEnd); playEnd = start + dur + 100;
				audio.push({ ...ev, at: Date.now(), start, dur });
				post(`/api/voice/heard?session=${id}`, { plays: [{ n: ev.n, in: start - Date.now(), dur }] });
			}
		}
	})().catch(() => {});
	await sleep(500);
	const say = async (want) => { const before = audio.length; await post(`/api/voice/turn?session=${id}`, { text: `Reply with exactly these two sentences and nothing else: ${want}` }); await waitFor(() => audio.length >= before + 2, { timeout: 60_000 }); await sleep(300); return audio.slice(before); };

	// 1. a plain echo of the sentence playing
	let got = await say('The pool is at seventy two percent and all three drives are healthy. The last backup finished at three this morning.');
	check('Claude spoke two sentences', got.length >= 2, got.map((a) => a.text).join(' | '));
	const s1 = got[0], ago1 = Date.now() - (s1.start + 200);
	await sleep(Math.max(0, s1.start + 1500 - Date.now()));
	let r = await post(`/api/voice/turn?session=${id}&near=1&ago=${Date.now() - (s1.start + 200)}`, { text: 'The pool is at 72% and all three drives are healthy.', spoken: true });
	check('1. its own sentence, in step with its playback, is dropped', r.j.echo === true, JSON.stringify(r.j) + ` ago≈${ago1}`);
	const peek = async (ms = 1500) => { // the chat's own stream for a moment (it never ends by itself)
		const c = new AbortController(), t = setTimeout(() => c.abort(), ms); let out = '';
		try { const rd = (await fetch(`${base}/api/sessions/${id}/events`, { signal: c.signal })).body.getReader(); for (;;) { const { value, done } = await rd.read(); if (done) break; out += Buffer.from(value).toString(); } } catch {}
		clearTimeout(t); return out;
	};
	const ev = await peek();
	check('1. the chat got an echo event (the Ignored: echo row)', /"t":"echo"/.test(String(ev)), String(ev).slice(-200));
	check('1. and no message of his', !/"t":"user"[^\n]*pool is at 72%/.test(String(ev)), '');

	// 2. a false cut: the player cuts Claude as the echo starts, the echo is dropped, the reply is said again from the cut sentence
	got = await say('The garage door is closed and locked. The porch light turns off at eleven tonight.');
	const c1 = got[0], epoch0 = c1.epoch;
	await sleep(Math.max(0, c1.start + 700 - Date.now()));
	await post(`/api/voice/heard?session=${id}`, { cut: 'barge' }); const n0 = audio.length;
	await sleep(1200);
	r = await post(`/api/voice/turn?session=${id}&near=1&ago=${Date.now() - (c1.start + 150)}`, { text: 'The garage door is close', spoken: true });
	check('2. the echo that cut Claude is dropped', r.j.echo === true, JSON.stringify(r.j));
	await waitFor(() => audio.slice(n0).filter((a) => a.epoch > epoch0).length >= 2, { timeout: 20_000 });
	const again = audio.slice(n0).filter((a) => a.epoch > epoch0);
	check('2. the reply resumes from the cut sentence, under a new epoch', again[0]?.text === c1.text && again.length >= 2, again.map((a) => `${a.epoch}:${a.text}`).join(' | '));
	check('2. the epoch it answered is the new one', r.j.epoch >= again[0]?.epoch, `${r.j.epoch} vs ${again[0]?.epoch}`);

	// 3. his own words over playback go on
	got = await say('The thermostat is at sixty eight degrees. The heater runs until six in the morning.');
	await sleep(Math.max(0, got[0].start + 600 - Date.now()));
	r = await post(`/api/voice/turn?session=${id}&near=1&ago=400`, { text: 'What about the garage door?', spoken: true });
	check('3. his question over playback is not echo', r.j.echo !== true && r.j.heard === 'What about the garage door?', JSON.stringify(r.j));

	// 4. the page
	const browser = await launch(); const page = await (await ctx(browser, 'desktop')).newPage();
	await page.goto(`${base}/#/s/${id}`); await page.waitForSelector('.sysmsg.k-echo', { timeout: 15_000 }).catch(() => {});
	const row = await page.$$eval('.sysmsg.k-echo', (els) => els.map((e) => e.textContent));
	check('4. the chat page shows the Ignored: echo row, not from him', row.length >= 1 && /Ignored: echo/.test(row[0]) && /not from/.test(row[0]), JSON.stringify(row).slice(0, 300));
	await page.click('.sysmsg.k-echo summary').catch(() => {});
	check('4. opened, it offers Send to Claude', await page.isVisible('.sysmsg.k-echo .smecho button'), '');
	await page.screenshot({ path: '/tmp/e2e-voice-echo-drop.png' });
	open = false; ac.abort(); await browser.close(); summary();
}
