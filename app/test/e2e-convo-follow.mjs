// Usage: node app/test/e2e-convo-follow.mjs <throwaway base> <its scratch dir>
// Conversation mode follows him to the chat he opens (task board, 2026-12-08, Ben: "allow listening mode to carry across switching chats
// in build on desktop"; js/convo.js carry(), voice.js retarget()). Against a real instance with a stand-in microphone (a silent Web Audio
// stream, as e2e-convo-start.mjs), no voice-svc or Claude turn needed:
//   desktop (1200 px): start the bar in chat A, click chat B in the sidebar. The SAME frame keeps listening (no new getUserMedia), now
//     bound to B (voiceSession), its stream open on B; the server has conversation mode on for B and off for A, and lists the bar's
//     microphone under B, not A. Muted stays muted across the move. Clicking back to A moves it back.
//   phone (390 px): a plain chat switch still drops the bar (unchanged); a spoken switch (the frame's voice-command) carries it.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base, scratch] = process.argv.slice(2);
const ok = (c, m, extra = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !extra ? '' : `  · ${extra}`)); if (!c) process.exitCode = 1; };
const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(100); } return null; };
const MIC = () => {
	window.__gum = 0;
	const md = navigator.mediaDevices || (Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true }), navigator.mediaDevices);
	md.getUserMedia = async () => {
		window.__gum++;
		const ac = new (window.AudioContext || window.webkitAudioContext)(), o = ac.createOscillator(), g = ac.createGain(), d = ac.createMediaStreamDestination();
		g.gain.value = 0; o.connect(g).connect(d); o.start(); return d.stream;
	};
};
const st = async (id) => (await api('GET', `/api/sessions/${id}`)).status || (await api('GET', `/api/sessions/${id}`));
const convoMics = (s) => (s.mics || []).filter((m) => m.kind === 'convo');
const bar = (p) => p.evaluate(() => { const f = document.querySelector('#convo iframe'), w = f?.contentWindow; if (!f) return null; window.__fr0 ||= f; return { same: f === window.__fr0, id: f.dataset.id, session: w.voiceSession?.(), phase: w.voicePhase?.(), muted: w.voiceMuted?.(), gum: w.__gum, hidden: document.getElementById('convo').hidden, pressed: document.getElementById('convo-btn').getAttribute('aria-pressed') }; });

const br = await chromium.launch({ executablePath: SHELL_EXE, args: ['--autoplay-policy=no-user-gesture-required'] });
try {
	for (const kind of ['desktop', 'phone']) {
		const A = (await api('POST', '/api/sessions', { cwd: scratch })).id, B = (await api('POST', '/api/sessions', { cwd: scratch })).id;
		await api('PATCH', `/api/sessions/${A}`, { title: `Follow A ${kind}` }); await api('PATCH', `/api/sessions/${B}`, { title: `Follow B ${kind}` });
		const ctx = await br.newContext(kind === 'desktop' ? { viewport: { width: 1200, height: 800 } } : { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
		await ctx.addInitScript(MIC);
		const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
		await p.goto(`${base}/#/s/${A}`); await p.waitForSelector('#convo-btn:not([hidden])'); await sleep(800);
		await p.click('#convo-btn');
		const live = await until(() => p.evaluate(() => document.querySelector('#convo iframe')?.contentWindow?.voicePhase?.() === 'on'), 15000);
		ok(live, `${kind}: the bar is listening in A`, JSON.stringify(await p.evaluate(() => ({ html: document.getElementById('convo').outerHTML.slice(0, 200), st: document.querySelector('#convo iframe')?.contentDocument?.getElementById('status')?.textContent, url: location.hash }))));
		const b0 = await bar(p);
		await until(async () => convoMics(await st(A)).length === 1, 4000);
		if (kind === 'desktop') {
			await p.click(`#sessions .srow[data-id="${B}"]`);
			await until(async () => (await bar(p))?.session === B && (await st(B)).convo, 6000);
			const b1 = await bar(p);
			ok(b1?.same && b1.id === B && b1.session === B && b1.phase === 'on' && !b1.hidden && b1.pressed === 'true', 'desktop: after clicking B the same frame listens, bound to B', JSON.stringify(b1));
			ok(b1?.gum === b0.gum, `desktop: the microphone was not reopened (getUserMedia ${b0.gum} → ${b1?.gum})`);
			await until(async () => convoMics(await st(B)).length === 1 && !convoMics(await st(A)).length, 5000);
			const [sa, sb] = [await st(A), await st(B)];
			ok(sb.convo && !sa.convo, `desktop: conversation mode is on for B and off for A (A ${sa.convo}, B ${sb.convo})`);
			ok(convoMics(sb).length === 1 && convoMics(sa).length === 0, `desktop: the bar's microphone is listed under B, not A (A ${convoMics(sa).length}, B ${convoMics(sb).length})`);
			ok(await p.evaluate(() => Boolean(document.getElementById('tconvo'))), 'desktop: B\'s header shows the conversation mark');
			// muted stays muted, and the move back works
			await p.evaluate(() => document.querySelector('#convo iframe').contentWindow.document.getElementById('talk').click());
			await until(() => bar(p).then((b) => b?.muted), 3000);
			await p.click(`#sessions .srow[data-id="${A}"]`);
			await until(async () => (await bar(p))?.session === A && (await st(A)).convo, 6000);
			const b2 = await bar(p);
			ok(b2?.same && b2.session === A && b2.phase === 'on' && b2.muted === true, 'desktop: clicking back to A moves the same (muted) bar back', JSON.stringify(b2));
			await until(async () => convoMics(await st(A))[0]?.muted === true, 4000);
			const sa2 = await st(A), sb2 = await st(B);
			ok(sa2.convo && !sb2.convo && convoMics(sa2)[0]?.muted === true, `desktop: A on and its mic listed muted, B off (${JSON.stringify(convoMics(sa2))}, B ${sb2.convo})`);
			// A→B→A in quick succession (before B's switch settles): the bar ends up in A, B off (the reviewer's race, voice.js `target`)
			await p.evaluate(([A, B]) => { location.hash = `#/s/${B}`; setTimeout(() => { location.hash = `#/s/${A}`; }, 20); }, [A, B]);
			await sleep(2500);
			const b3 = await bar(p), sa3 = await st(A), sb3 = await st(B);
			ok(b3?.same && b3.session === A && b3.id === A && b3.phase === 'on' && sa3.convo && !sb3.convo && convoMics(sa3).length === 1 && !convoMics(sb3).length, `desktop: A→B→A quickly leaves the bar in A, B off (${JSON.stringify(b3)}, A ${sa3.convo}/${convoMics(sa3).length}, B ${sb3.convo}/${convoMics(sb3).length})`);
		} else {
			await p.evaluate((id) => { location.hash = `#/s/${id}`; }, B); await sleep(1500);
			const b1 = await bar(p);
			ok(!b1 && !(await st(B)).convo && (await st(A)).convo, 'phone: a plain chat switch drops the bar as before (A keeps the mode)', JSON.stringify(b1));
			await p.evaluate((id) => { location.hash = `#/s/${id}`; }, A); await p.waitForSelector('#convo iframe'); await sleep(500);
			await p.evaluate(() => document.querySelector('#convo iframe').contentWindow.voiceStart());
			await until(() => p.evaluate(() => document.querySelector('#convo iframe')?.contentWindow?.voicePhase?.() === 'on'), 15000);
			const g0 = await p.evaluate(() => { window.__fr0 = document.querySelector('#convo iframe'); return window.__fr0.contentWindow.__gum; });
			const vf = p.frames().find((f) => f.url().includes(`/voice/?embed=1&session=${A}`)); // posted from the bar's own window, as voice.js does
			await vf.evaluate(([A, B]) => parent.postMessage({ t: 'voice-command', action: 'open', id: B, from: A, fromConvo: true }, location.origin), [A, B]);
			await until(async () => (await bar(p))?.session === B, 6000);
			const b2 = await bar(p);
			ok(b2?.same && b2.session === B && b2.phase === 'on' && b2.gum === g0, 'phone: a spoken switch carries the same listening bar to B', JSON.stringify(b2));
			await until(async () => !(await st(A)).convo, 3000);
			ok((await st(B)).convo && !(await st(A)).convo, 'phone: after the spoken switch the mode is on for B, off for A');
		}
		ok(!errs.length, `${kind}: no page errors ${errs.join(' | ')}`);
		await ctx.close();
	}
} finally { await br.close(); }
