// Usage: node app/test/firefox-typing-jitter.mjs <instance base> <scratch dir>     (FF_SHOW=1 shows the window on $DISPLAY)
// Typing must not move the transcript, in REAL Firefox (David, 2026-12-17, Firefox on Windows: "the page jitters while I type").
// Chromium never showed it, so test/typing-jitter-stub.mjs checks the cause there; this runs a throwaway instance's page in Firefox
// through WebDriver BiDi (built into Firefox, no geckodriver or Playwright build needed) and checks the effect. It opens a new empty chat
// (no message is sent, so no claude runs), makes the transcript taller than the window, puts a four-line draft in the box, scrolls to the
// end and types real keys. Before the fix (master 63baf63e, Firefox 162): every keystroke left the transcript 57 px short of its end (78 px in a 1280x800 window)
// (with a busy chat the follow then glided it back at the clock's next tick, which was the jitter David filmed); after: 0 px.
// FIREFOX picks the binary (default: firefox on PATH, else ~/.local/opt/firefox/firefox).
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { end } from './lib/end.mjs';

const [base, scratch] = process.argv.slice(2);
if (!base || !scratch) { console.error('usage: node app/test/firefox-typing-jitter.mjs <instance base> <scratch dir>'); end(2); }
else await main();

async function main() {
	const local = path.join(os.homedir(), '.local/opt/firefox/firefox');
	const exe = process.env.FIREFOX || (existsSync(local) ? local : 'firefox');
	const prof = mkdtempSync(path.join(os.tmpdir(), 'ff-jitter-'));
	const ff = spawn(exe, [...(process.env.FF_SHOW ? [] : ['--headless']), '--no-remote', '--profile', prof, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
	let failed = 0; const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
	let ws = null;
	try {
		const url = await new Promise((ok, no) => {
			let err = ''; const t = setTimeout(() => no(new Error('Firefox did not start WebDriver BiDi in 30 s: ' + err.slice(-300))), 30000);
			ff.stderr.on('data', (d) => { err += d; const m = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(err); if (m) { clearTimeout(t); ok(m[1]); } });
			ff.on('exit', (c) => { clearTimeout(t); no(new Error(`Firefox exited (${c}): ${err.slice(-300)}`)); });
		});
		ws = new WebSocket(`${url}/session`);
		let n = 0; const wait = new Map();
		ws.onmessage = (m) => { const d = JSON.parse(m.data); const w = wait.get(d.id); if (!w) return; wait.delete(d.id); if (d.type === 'error') w.no(new Error(`${d.error}: ${d.message}`)); else w.ok(d.result); };
		await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('BiDi socket failed')); });
		const bidi = (method, params = {}) => new Promise((ok, no) => { const id = ++n; wait.set(id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
		await bidi('session.new', { capabilities: {} });
		const context = (await bidi('browsingContext.getTree', {})).contexts[0].context;
		const js = async (expression) => { const r = await bidi('script.evaluate', { expression, target: { context }, awaitPromise: true, resultOwnership: 'none' }); if (r.type === 'exception') throw new Error(r.exceptionDetails?.text || 'script error'); return r.result?.value; };
		const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
		const keys = async (text) => { for (const ch of text) { await bidi('input.performActions', { context, actions: [{ type: 'key', id: 'kb', actions: [{ type: 'keyDown', value: ch }, { type: 'keyUp', value: ch }] }] }); await sleep(60); } };

		const made = await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: scratch }) }).then((r) => r.json());
		if (!made.id) throw new Error('could not make a chat: ' + JSON.stringify(made).slice(0, 200));
		await bidi('browsingContext.setViewport', { context, viewport: { width: 1000, height: 560 } });
		await bidi('browsingContext.navigate', { context, url: `${base}/#/s/${made.id}`, wait: 'complete' });
		for (let i = 0; i < 100 && !(await js(`(() => { const t = document.getElementById('input'); return Boolean(t && t.offsetHeight && !t.disabled); })()`)); i++) await sleep(100);
		console.log(`   ${await js('navigator.userAgent')}`);
		await sleep(1500); // the chat's own draft (empty) loads once its stream is in: put ours in after that
		// the same probes as test/typing-jitter-stub.mjs: the transcript's height change while the box measures itself, and its distance
		// from the end once per drawn frame
		const draft = 'while those work, lets put together a quick plan for a review dashboard.\\nwhere the buttons are located in the top right, add a new one.\\nwe want to display items that: Need My Review,\\nRejected, and Waiting for Others.';
		await js(`(() => {
			const l = document.getElementById('log'), t = document.getElementById('input'); let before = null;
			const tall = document.createElement('div'); tall.style.height = '3000px'; l.append(tall);
			t.value = '${draft}'; t.dispatchEvent(new Event('input'));
			window.__leak = []; window.__far = [];
			addEventListener('input', () => { before = l.clientHeight; }, true);
			const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
			Object.defineProperty(t, 'scrollHeight', { configurable: true, get() { if (before != null) { window.__leak.push(l.clientHeight - before); before = null; } return d.get.call(this); } });
			const tick = () => { requestAnimationFrame(() => { setTimeout(() => { window.__far.push(Math.round(l.scrollHeight - l.clientHeight - l.scrollTop)); tick(); }, 0); }); }; tick();
			t.focus(); t.setSelectionRange(t.value.length, t.value.length); return 1;
		})()`);
		await sleep(300);
		const tallBox = await js(`document.getElementById('input').offsetHeight`);
		check('Firefox: the four-line draft is in the box', tallBox > 80, `${tallBox} px tall`);
		await js(`(() => { document.getElementById('log').scrollTop = 1e6; window.__leak = []; window.__far = []; return 1; })()`);
		await sleep(100);
		await keys(' test test test');
		await sleep(400);
		const r = JSON.parse(await js('JSON.stringify({ leak: window.__leak, far: window.__far, lines: Math.round(document.getElementById("input").offsetHeight) })'));
		const leaks = r.leak.filter((x) => x !== 0), worst = Math.max(0, ...r.far);
		check('Firefox: while the box measures itself the transcript keeps its height', r.leak.length >= 10 && !leaks.length, `${r.leak.length} measurements; changed by ${leaks.slice(0, 8).join(',') || 'none'} px`);
		check('Firefox: typing never leaves the transcript short of its end', r.far.length > 10 && worst <= 1, `worst ${worst} px from the end over ${r.far.length} frames; the box is ${r.lines} px tall at the end`);
		// David's own case (his follow-up the same day: "Only after the draft wraps"; master: nothing while one line, then 146 of 230 keys dropped
		// the transcript 17-37 px): from an empty box, typing until the draft wraps onto
		// more lines, so the box also grows a line at a time while he types
		await js(`(() => { const t = document.getElementById('input'); t.value = ''; t.dispatchEvent(new Event('input')); return 1; })()`);
		await sleep(200);
		await js(`(() => { document.getElementById('log').scrollTop = 1e6; window.__leak = []; window.__far = []; return 1; })()`);
		const h0 = await js(`document.getElementById('input').offsetHeight`);
		await keys('while those work lets put together a quick plan for a review dashboard accessible by all users where the buttons are in the top right and we add a new one that lists what needs my review what was rejected and what waits for others');
		await sleep(400);
		const w = JSON.parse(await js('JSON.stringify({ leak: window.__leak, far: window.__far, h: Math.round(document.getElementById("input").offsetHeight) })'));
		const wLeaks = w.leak.filter((x) => x !== 0), wWorst = Math.max(0, ...w.far);
		check('Firefox, typing until the draft wraps: the box grew a line at a time', w.h > h0 + 30, `${h0} px, then ${w.h} px`);
		check('Firefox, typing until the draft wraps: while the box measures itself the transcript keeps its height', w.leak.length >= 100 && !wLeaks.length, `${w.leak.length} measurements; changed by ${wLeaks.slice(0, 8).join(',') || 'none'} px (${wLeaks.length} times)`);
		check('Firefox, typing until the draft wraps: the transcript stays at its end', w.far.length > 10 && wWorst <= 1, `worst ${wWorst} px from the end over ${w.far.length} frames; ${w.far.filter((x) => x > 1).length} frames off it`);
	} catch (e) { check('Firefox run', false, e.message); }
	finally {
		try { ws?.close(); } catch {}
		ff.kill('SIGTERM'); await new Promise((r) => { if (ff.exitCode != null) r(); else { ff.on('exit', r); setTimeout(r, 5000); } });
		rmSync(prof, { recursive: true, force: true });
	}
	console.log(failed ? `\n${failed} FAILED` : '\nall passed');
	end(failed ? 1 : 0);
}
