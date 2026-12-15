// Usage: node app/test/e2e-convo-native-start.mjs <throwaway base> <its scratch dir> [--measure]
// The conversation button inside the iPhone app answers a tap at once (task board, 2026-12-08: "it is still laggy in iphone"). A stand-in
// for the app's message handler behaves like the real app (ios-voice ConversationModel.startAttached): on {t:'convo'} it reports
// phase 'loading' (an app from before 2026-12-08 still names the chat it talked in before), and about a second later 'on' in the
// tapped chat (audio engine start + the server's attach); or it fails (loading, then off, with or without `error`), or never answers.
// Times from the tap the first frame where the button is on and where the bar shows words, and walks the bar's words.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base, scratch] = process.argv.slice(2), MEASURE = process.argv.includes('--measure');
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c && !MEASURE) process.exitCode = 1; };
const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const br = await chromium.launch({ executablePath: SHELL_EXE });

// the stand-in app: localStorage.appMode = ok | fail | oldfail | silent
const APP = () => {
	window.__posts = [];
	let phase = 'off', lastErr = '';
	const state = (o) => { phase = o.phase; if (o.phase !== 'off') lastErr = ''; if (o.error) lastErr = o.error; window.buildNative?.state(localStorage.appNew && o.phase === 'off' ? { ...o, error: lastErr } : o); };
	window.__appState = state; // tests put the app in a state through here, so the stand-in knows it
	window.webkit = { messageHandlers: { build: { postMessage: (m) => {
		window.__posts.push(m);
		const mode = localStorage.appMode || 'ok';
		if (m.t === 'convo' && mode !== 'silent') {
			if (phase === 'loading') return; // the real app ignores a start while it is starting (guard phase == .off)
			if (phase !== 'off') { setTimeout(() => state({ phase: 'on', look: 'listening', text: 'Listening…', id: m.id, title: m.title }), 300); return; } // on elsewhere: it moves (no loading phase)
			setTimeout(() => state({ phase: 'loading', look: 'loading', text: 'Getting ready…', ...(localStorage.appNew ? { id: m.id, title: m.title } : { id: 'old-chat-0000-0000-0000-000000000000', title: 'Earlier chat' }) }), 30);
			if (mode === 'ok') setTimeout(() => state({ phase: 'on', look: 'listening', text: 'Listening…', id: m.id, title: m.title, canStop: false, muted: false }), 1000);
			else setTimeout(() => state({ phase: 'off', look: 'off', text: 'Tap to start talking', id: '', title: '', ...(mode === 'fail' ? { error: 'The microphone is blocked. Allow it in Settings > Build > Microphone.' } : {}) }), 400);
		}
		if (m.t === 'end' && phase === 'on') setTimeout(() => state({ phase: 'off', look: 'off', text: 'Tap to start talking', id: '', title: '' }), 30);
	} } } };
};
const WATCH = () => {
	const W = window.__w = { t0: 0, btn: 0, bar: 0, on: 0, texts: [] };
	const btn = document.getElementById('convo-btn'), box = document.getElementById('convo');
	const tick = () => {
		if (W.t0) {
			const t = Math.round(performance.now() - W.t0), s = box.hidden ? '' : (box.querySelector('.nbar .ntext')?.textContent || '').trim();
			if (!W.btn && btn.classList.contains('on')) W.btn = t;
			if (!W.bar && s) W.bar = t;
			if (!W.on && /^Listening/.test(s)) W.on = t;
			if (s !== (W.texts.at(-1)?.s ?? '')) W.texts.push({ t, s });
		}
		requestAnimationFrame(tick);
	};
	btn.addEventListener('click', () => { W.t0 ||= performance.now(); }, true);
	requestAnimationFrame(tick);
};

async function run(name, mode, { wait = 2500, cancelAt = 0, newApp = false, before = null, retapAt = 0 } = {}) {
	const { id } = await api('POST', '/api/sessions', { cwd: scratch });
	const ctx = await br.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
	await ctx.addInitScript(APP);
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	await p.goto(`${base}/#/s/${id}`); await p.waitForSelector('#convo-btn:not([hidden])'); await sleep(2500);
	await p.evaluate(([m, n]) => { localStorage.appMode = m; if (n) localStorage.appNew = '1'; else delete localStorage.appNew; }, [mode, newApp]);
	if (before) await before(p);
	await p.evaluate(WATCH);
	await p.tap('#convo-btn');
	if (cancelAt) { await sleep(cancelAt); await p.tap('#convo .nend'); }
	if (retapAt) { await sleep(retapAt); await p.tap('#convo-btn'); }
	await sleep(wait);
	const w = await p.evaluate(() => window.__w), posts = await p.evaluate(() => window.__posts.map((m) => m.t));
	const after = { pressed: await p.getAttribute('#convo-btn', 'aria-pressed'), hidden: await p.evaluate(() => document.getElementById('convo').hidden) };
	console.log(`\n# app ${name}: btn ${w.btn || '-'} ms · bar ${w.bar || '-'} ms · listening ${w.on || '-'} ms`);
	for (const x of w.texts) console.log(`   ${String(x.t).padStart(5)} ms  ${x.s || '(nothing)'}`);
	await ctx.close();
	return { w, posts, after, errs, id };
}

{
	const { w, posts, errs } = await run('starts', 'ok');
	ok(w.btn > 0 && w.btn <= 100, `the button is on at once (${w.btn} ms)`);
	ok(w.bar > 0 && w.bar <= 100 && /^Starting/.test(w.texts[0]?.s || ''), `the bar says "Starting…" at once (${w.bar} ms)`);
	ok(!w.texts.some((x) => / · in /.test(x.s)), 'the app\'s loading state naming the earlier chat does not show as "in another chat"');
	ok(w.on >= 1000, `then "Listening" when the app reports it on (${w.on} ms)`);
	ok(posts.filter((t) => t === 'convo').length === 1, 'one start sent to the app');
	ok(!errs.length, `no page errors ${errs.join(' | ')}`);
}
{
	const { w, after } = await run('fails with a reason', 'fail');
	ok(w.btn > 0 && w.btn <= 100, 'fail: the button answered at once');
	ok(w.texts.some((x) => /microphone is blocked.* · tap the mic to try again/i.test(x.s)), 'fail: the bar says why, and to tap the mic to try again');
	ok(!w.on && after.pressed === 'false', 'fail: never listening, the button back to off');
}
{
	const { w } = await run('fails without a reason (older app)', 'oldfail');
	ok(w.texts.some((x) => /^Could not start listening · tap the mic to try again/.test(x.s)), 'older app failing: a plain "Could not start listening"');
}
{
	const { w, after } = await run('does not answer', 'silent', { wait: 13000 });
	ok(w.bar > 0 && w.bar <= 100, 'silent app: "Starting…" at once');
	ok(w.texts.some((x) => x.t > 11000 && /^The app did not start listening · tap the mic to try again/.test(x.s)), 'silent app: after 12 s the bar says the app did not start');
	ok(after.pressed === 'false', 'silent app: the button back to off');
}
{
	const { w, posts, after } = await run('cancelled with ✕ while starting', 'ok', { cancelAt: 300, wait: 2000 });
	ok(posts.filter((t) => t === 'end').length >= 2, `cancel: the app is told to end, again once it is on (${posts.join(',')})`);
	ok(after.pressed === 'false' && after.hidden && !w.on, 'cancel: the bar goes and it never shows Listening');
}
{
	const { w } = await run('new app starts', 'ok', { newApp: true });
	ok(/^Starting/.test(w.texts[0]?.s || '') && w.texts.some((x) => x.s === 'Getting ready…') && w.on >= 1000, 'new app: Starting…, Getting ready…, then Listening');
}
{ // a failed start, then a second tap once the first's reason has been shown: the old reason must not come back at the tap
	const failFirst = async (p) => {
		await p.tap('#convo-btn'); await sleep(1200);
		await p.evaluate(() => { localStorage.appMode = 'ok'; });
	};
	const { w } = await run('new app: retry after a failure', 'fail', { newApp: true, before: failFirst });
	ok(/^Starting/.test(w.texts[0]?.s || '') && !w.texts.some((x) => /blocked/.test(x.s)), `retry: "Starting…" at once, not the earlier failure (${JSON.stringify(w.texts.map((x) => x.s))})`);
	ok(w.on >= 1000, 'retry: then Listening');
}
{
	const { w, after } = await run('new app: cancel, then tap again while it is still getting ready', 'ok', { newApp: true, cancelAt: 300, retapAt: 200, wait: 2500 });
	ok(w.on > 0 && after.pressed === 'true', `cancel + tap again: it starts after all (listening at ${w.on} ms)`);
}
{ // the app is talking in another chat: one start message, and it moves here
	const elsewhere = (p) => p.evaluate(() => { window.__appState({ phase: 'on', look: 'listening', text: 'Listening…', id: 'bbbbbbbb-0000-4000-8000-000000000000', title: 'Chat B' }); });
	const { w, posts } = await run('app on in another chat', 'ok', { newApp: true, before: elsewhere, wait: 1500 });
	ok(posts.filter((t) => t === 'convo').length === 1, `on elsewhere: one start message (${posts.join(',')})`);
	ok(w.on > 0 && w.on < 1000, `on elsewhere: it moves here and listens (${w.on} ms)`);
}
{ // the app is still starting another chat: it ignores this start; once on there, the page asks again and it moves here
	const loadingB = (p) => p.evaluate(() => {
		window.__posts.length = 0; window.__appState({ phase: 'loading', look: 'loading', text: 'Getting ready…', id: 'bbbbbbbb-0000-4000-8000-000000000000', title: 'Chat B' });
		setTimeout(() => window.webkit.messageHandlers.build.postMessage({ t: '_noop' }), 0);
	});
	const { w, posts } = await run('app still starting another chat', 'ok', { newApp: true, before: async (p) => { await loadingB(p); await p.evaluate(() => { setTimeout(() => window.__appState({ phase: 'on', look: 'listening', text: 'Listening…', id: 'bbbbbbbb-0000-4000-8000-000000000000', title: 'Chat B' }), 600); }); }, wait: 2500 });
	ok(posts.filter((t) => t === 'convo').length === 2, `busy elsewhere: asked again once the app was on there (${posts.join(',')})`);
	ok(w.on > 600, `busy elsewhere: then it moves here and listens (${w.on} ms)`);
}
await br.close();
