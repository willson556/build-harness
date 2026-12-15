// Usage: node app/test/e2e-convo-start.mjs <throwaway base> <its scratch dir> [chromium|webkit] [latency ms] [--measure]
// How fast the conversation button answers a tap (task board, 2026-12-05: "tapping the conversation button takes a noticeable moment
// before the UI shows it is listening or starting"). Times, from the tap, the first frame where:
//   btn   the button itself looks pressed/on
//   bar   the bar above the message box is on screen with words in it ("Starting…", "Getting ready…" …)
//   live  the bar says it is listening
// and walks the states a slow microphone and a refused one go through, and a server that refuses the switch.
// The microphone is a stand-in (a silent Web Audio stream, so WebKit, which has no fake capture device, runs the same pipeline);
// `latency` delays every request by that many ms, roughly the phone's round trip through the Pi. --measure only prints the timings.
// webkit = Playwright's WebKit with the iPhone 15 profile (touch, 393 px): the nearest thing to iPhone Safari on this box.
import { chromium, webkit, devices } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const args = process.argv.slice(2).filter((a) => !a.startsWith('--')), MEASURE = process.argv.includes('--measure');
const [base, scratch, engine = 'chromium', latArg = '0'] = args, LAT = Number(latArg) || 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c && !MEASURE) process.exitCode = 1; };
const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const br = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: SHELL_EXE, args: ['--autoplay-policy=no-user-gesture-required'] });
const opts = engine === 'webkit' ? { ...devices['iPhone 15'] } : { viewport: { width: 1200, height: 800 } };

// the stand-in microphone, in every frame: localStorage.gumTest = 'slow:<ms>' | 'fail' | '' (plain)
const MIC = () => {
	const md = navigator.mediaDevices || (Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true }), navigator.mediaDevices);
	md.getUserMedia = async () => {
		const mode = localStorage.gumTest || '';
		if (mode === 'fail') throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
		if (mode.startsWith('slow:')) await new Promise((r) => setTimeout(r, Number(mode.slice(5))));
		const ac = new (window.AudioContext || window.webkitAudioContext)(), o = ac.createOscillator(), g = ac.createGain(), d = ac.createMediaStreamDestination();
		g.gain.value = 0; o.connect(g).connect(d); o.start(); return d.stream;
	};
};
// in the chat page: from the tap, note the first frame each of btn / bar / live holds, and every distinct thing the bar says
const WATCH = () => {
	const W = window.__w = { t0: 0, btn: 0, bar: 0, live: 0, texts: [] };
	const btn = document.getElementById('convo-btn'), box = document.getElementById('convo');
	const barText = () => {
		if (box.hidden || !box.offsetHeight) return '';
		const fr = box.querySelector('iframe'), d = fr?.contentDocument;
		const own = [...box.children].filter((e) => e !== fr && e.offsetHeight).map((e) => e.textContent.trim()).join(' ');
		const inner = d && fr.offsetHeight && getComputedStyle(fr).visibility !== 'hidden' && fr.style.opacity !== '0' ? (d.getElementById('status')?.textContent || '').trim() : '';
		return (own || inner).replace(/\s+/g, ' ');
	};
	const tick = () => {
		if (W.t0) {
			const t = Math.round(performance.now() - W.t0), s = barText();
			if (!W.btn && (btn.classList.contains('on') || btn.classList.contains('pending'))) W.btn = t;
			if (!W.bar && s) W.bar = t;
			if (!W.live && /^Listening/.test(s)) W.live = t;
			if (s !== (W.texts.at(-1)?.s ?? '')) W.texts.push({ t, s });
		}
		requestAnimationFrame(tick);
	};
	btn.addEventListener('pointerdown', () => { W.t0 ||= performance.now(); }, true);
	btn.addEventListener('click', () => { W.t0 ||= performance.now(); }, true);
	requestAnimationFrame(tick);
};
const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(50); } return null; };

async function run(name, { gum = '', patchFails = false, warmFirst = false } = {}) {
	const { id } = await api('POST', '/api/sessions', { cwd: scratch });
	const ctx = await br.newContext(opts);
	await ctx.addInitScript(MIC);
	if (LAT) await ctx.route('**/*', async (r) => { await sleep(LAT); r.continue(); });
	if (patchFails) await ctx.route(`**/api/sessions/${id}`, (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"test: refused"}' }) : r.fallback()));
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	await p.goto(`${base}/#/s/${id}`); await p.waitForSelector('#convo-btn:not([hidden])'); await sleep(800);
	await p.evaluate((g) => { localStorage.gumTest = g; }, gum);
	const tap = () => (engine === 'webkit' ? p.tap('#convo-btn') : p.click('#convo-btn'));
	if (warmFirst) { // a start and an end first, so this one runs with the voice page's scripts cached
		await tap(); await until(() => p.evaluate(() => document.querySelector('#convo iframe')?.contentWindow?.voicePhase?.() === 'on'), 15000);
		await tap(); await until(() => p.evaluate(() => document.getElementById('convo').hidden), 5000); await sleep(500);
	}
	await p.evaluate(WATCH);
	await tap();
	const done = gum === 'fail' || patchFails ? 6000 : 15000;
	await until(() => p.evaluate(() => window.__w.live), done);
	await sleep(gum === 'fail' || patchFails ? 1500 : 300);
	const w = await p.evaluate(() => window.__w);
	console.log(`\n# ${engine} ${name}${LAT ? ` (+${LAT} ms a request)` : ''}: btn ${w.btn || '-'} ms · bar ${w.bar || '-'} ms · listening ${w.live || '-'} ms`);
	for (const x of w.texts) console.log(`   ${String(x.t).padStart(5)} ms  ${x.s || '(nothing)'}`);
	const after = { convo: (await api('GET', `/api/sessions/${id}`)).convo, pressed: await p.getAttribute('#convo-btn', 'aria-pressed'), boxHidden: await p.evaluate(() => document.getElementById('convo').hidden) };
	await ctx.close();
	return { w, after, errs };
}

const quick = (w) => w.btn > 0 && w.btn <= 100 && w.bar > 0 && w.bar <= 100;
{
	const { w, errs } = await run('first start');
	ok(quick(w), `first start: the button and the bar answer within 100 ms (btn ${w.btn}, bar ${w.bar})`);
	ok(w.live > 0, `first start: listening in the end (${w.live} ms)`);
	ok(!errs.length, `no page errors ${errs.join(' | ')}`);
}
{
	const { w } = await run('second start', { warmFirst: true });
	ok(quick(w) && w.live > 0, `second start: quick feedback, then listening (btn ${w.btn}, bar ${w.bar}, live ${w.live})`);
}
{
	const { w } = await run('slow microphone (4 s)', { gum: 'slow:4000' });
	ok(quick(w), 'slow microphone: feedback at once');
	const mid = w.texts.filter((x) => x.t > 1500 && x.t < 4000).map((x) => x.s);
	ok(w.texts.some((x) => x.t > 1500 && x.t < w.live && /microphone/i.test(x.s)), `slow microphone: the bar says it is waiting for the microphone (${JSON.stringify(mid)})`);
	ok(w.live > 4000, `slow microphone: listening once it opens (${w.live} ms)`);
}
{
	const { w, after } = await run('microphone refused', { gum: 'fail' });
	ok(quick(w), 'refused: feedback at once');
	ok(w.texts.some((x) => /blocked|allow/i.test(x.s)), 'refused: the bar says the microphone is blocked');
	ok(!w.live, 'refused: never claims to be listening');
	ok(after.pressed === 'true' && !after.boxHidden, 'refused: the mode stays on with the bar showing, so its mic button can retry');
}
{
	const { w, after } = await run('server refuses the switch', { patchFails: true });
	ok(w.btn > 0 && w.btn <= 100, 'switch refused: the button answered at once');
	ok(!after.convo && after.pressed === 'false' && after.boxHidden, `switch refused: back to off (${JSON.stringify(after)})`);
}
await br.close();
