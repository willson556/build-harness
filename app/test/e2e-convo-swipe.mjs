// Usage: node app/test/e2e-convo-swipe.mjs <throwaway base> <its scratch dir>
// A swipe down on the conversation-mode bar switches conversation mode off: the iPhone app's bar drawn by the page
// (nativeBar(), with a stand-in for the app's message handler) and the browser's framed voice bar. Real touch input over CDP.
// With the keyboard up (the message box focused) the same swipe only puts the keyboard away and the mode stays on (2026-11-28).
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base, scratch] = process.argv.slice(2);
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
ok(/^[0-9a-f-]{36}$/.test(id || ''), 'made a session');
const convo = async () => (await api('GET', `/api/sessions/${id}`)).convo ?? (await api('GET', `/api/sessions/${id}`)).status?.convo;

const b = await chromium.launch({ executablePath: SHELL_EXE });
async function phone(native) {
	const ctx = await b.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
	if (native) await ctx.addInitScript(() => { window.__posts = []; window.webkit = { messageHandlers: { build: { postMessage: (m) => window.__posts.push(m) } } }; });
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	const cdp = await ctx.newCDPSession(p);
	const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
	const stroke = async ([x, y], dx, dy, midway) => {
		await touch('touchStart', x, y); const n = Math.max(1, Math.round(Math.hypot(dx, dy) / 6));
		for (let k = 1; k <= n; k++) { await touch('touchMove', x + dx * k / n, y + dy * k / n); await p.waitForTimeout(16); if (midway && k === Math.round(n / 2)) await midway(); }
		await touch('touchEnd'); await p.waitForTimeout(500);
	};
	return { ctx, p, errs, stroke };
}
const typeIn = (p) => p.evaluate(() => { const i = document.querySelector('#composer textarea'); i.value = 'half a thought'; i.focus(); });
const focused = (p) => p.evaluate(() => document.activeElement === document.querySelector('#composer textarea'));
const centre = async (p, sel) => { const r = await p.locator(sel).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };

// --- iPhone app: the page's own bar
{
	await api('PATCH', `/api/sessions/${id}`, { convo: false });
	const { ctx, p, errs, stroke } = await phone(true);
	await p.goto(`${base}/#/s/${id}`); await p.waitForTimeout(1500);
	const live = () => p.evaluate((id) => window.buildNative.state({ phase: 'listening', id, title: 't', text: 'Listening', look: 'listening' }), id);
	await live(); await p.waitForSelector('#convo .nbar');
	const posts = () => p.evaluate(() => window.__posts.map((m) => m.t));

	await stroke(await centre(p, '#convo .nbar'), 0, 20);
	ok(!(await posts()).includes('end'), 'native: a 20 px pull does not end it');
	ok(await p.evaluate(() => document.querySelector('#convo .nbar').style.transform === ''), 'native: the bar slides back after a short pull');

	await stroke(await centre(p, '#convo .nbar'), 40, 30);
	ok(!(await posts()).includes('end'), 'native: a sideways stroke does not end it');

	await p.locator('#convo .ntext').tap(); await p.waitForTimeout(200);
	ok((await posts()).includes('mute'), 'native: a plain tap on the bar still pauses the mic');

	// the app pushes a new state halfway through the stroke (the bar is redrawn under the finger)
	let before = (await posts()).length;
	await stroke(await centre(p, '#convo .nbar'), 0, 70, () => p.evaluate(() => window.buildNative.state({ text: 'Hearing you', look: 'hearing' })));
	const mid = await p.evaluate(() => ({ t: document.querySelector('#convo .nbar').style.transform, look: document.querySelector('#convo .nbar').className }));
	ok(/hearing/.test(mid.look) && /translateY\(\d/.test(mid.t), `native: the redrawn bar keeps following the finger (${mid.look}, ${mid.t})`);
	ok((await posts()).slice(before).includes('end'), 'native: a redraw mid-swipe still ends it on release');
	await live(); await p.waitForTimeout(300);
	ok(await p.evaluate(() => document.querySelector('#convo .nbar').style.transform === ''), 'native: with no reply from the app the bar is put back');

	// keyboard up: the swipe is the keyboard's (no end, no mute, the bar does not move); a short pull does nothing at all
	before = (await posts()).length; await typeIn(p);
	await stroke(await centre(p, '#convo .nbar'), 0, 20);
	ok(await focused(p), 'native, keyboard up: a 20 px pull leaves the keyboard up');
	await stroke(await centre(p, '#convo .nbar'), 0, 70, async () => ok(await p.evaluate(() => document.querySelector('#convo .nbar').style.transform === ''), 'native, keyboard up: the bar does not follow the finger'));
	ok(!(await focused(p)), 'native, keyboard up: a swipe down on the bar puts the keyboard away');
	let kbPosts = (await posts()).slice(before);
	ok(!kbPosts.includes('end') && !kbPosts.includes('mute'), `native, keyboard up: the swipe neither ends nor mutes (${kbPosts.join(',')})`);
	ok(await p.locator('#convo .nbar').isVisible(), 'native, keyboard up: the bar stays');
	await typeIn(p); before = (await posts()).length;
	await stroke(await centre(p, '#composer .box'), 0, 70);
	ok(!(await focused(p)) && !(await posts()).slice(before).includes('end'), 'native: the message box swipe still puts the keyboard away, mode on');
	await typeIn(p); before = (await posts()).length;
	await stroke(await centre(p, '#convo .nbar'), 0, -70);
	ok((await focused(p)) && !(await posts()).slice(before).length, 'native, keyboard up: a swipe up on the bar does nothing');
	await p.evaluate(() => document.activeElement.blur());

	before = (await posts()).length;
	await stroke(await centre(p, '#convo .nbar'), 0, 70);
	const after = (await posts()).slice(before);
	ok(after.includes('end'), `native, live: a swipe down posts end to the app (${after.join(',')})`);
	ok(!after.includes('mute'), 'native: the swipe is not also taken as a tap');

	// on in this chat but the app not talking: the page switches meta convo off itself, like the bar's ✕
	await p.evaluate(() => window.buildNative.state({ phase: 'off', id: '', text: '', look: 'off' }));
	await api('PATCH', `/api/sessions/${id}`, { convo: true });
	await p.reload(); await p.waitForTimeout(1500); await p.waitForSelector('#convo .nbar.off');
	await stroke(await centre(p, '#convo .nbar'), 0, 70);
	await p.waitForTimeout(400);
	ok((await convo()) === false, 'native, not live: a swipe down switches conversation mode off for the chat');
	ok(await p.locator('#convo').isHidden(), 'native, not live: the bar goes away');
	ok(!errs.length, `native: no page errors ${errs.join(' | ')}`);
	await ctx.close();
}

// --- browser: the framed voice bar (regression)
{
	await api('PATCH', `/api/sessions/${id}`, { convo: true });
	const { ctx, p, errs, stroke } = await phone(false);
	await p.goto(`${base}/#/s/${id}`); await p.waitForSelector('#convo iframe'); await p.waitForTimeout(2500);
	await typeIn(p);
	await stroke(await centre(p, '#convo iframe'), 0, 60);
	await p.waitForTimeout(300);
	ok(!(await focused(p)), 'browser, keyboard up: a swipe down on the framed bar puts the keyboard away');
	ok((await convo()) === true && (await p.locator('#convo iframe').count()) === 1, 'browser, keyboard up: conversation mode stays on');
	// iOS may move focus into the frame when the finger lands: the keyboard was up at touchstart, so the stroke is still the keyboard's
	await typeIn(p);
	{ const [x, y] = await centre(p, '#convo iframe'); const cdp = await ctx.newCDPSession(p);
		const touch = (type, yy) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: yy }] });
		await touch('touchStart', y); await p.waitForTimeout(100); await p.evaluate(() => document.activeElement.blur());
		for (let k = 1; k <= 10; k++) { await touch('touchMove', y + 6 * k); await p.waitForTimeout(16); }
		await touch('touchEnd'); await p.waitForTimeout(500); }
	ok((await convo()) === true, 'browser: focus lost when the finger landed still counts as a keyboard stroke, mode stays on');
	await typeIn(p);
	await stroke(await centre(p, '#composer .box'), 0, 70);
	ok(!(await focused(p)) && (await convo()) === true, 'browser: the message box swipe still puts the keyboard away, mode on');
	// a focused control that shows no keyboard (a checkbox) does not count: the swipe ends the mode as before (next check)
	await p.evaluate(() => { const c = document.createElement('input'); c.type = 'checkbox'; c.id = 'kbx'; document.body.append(c); c.focus(); });
	await stroke(await centre(p, '#convo iframe'), 0, 60);
	await p.waitForTimeout(500);
	ok((await convo()) === false, 'browser: a swipe down on the framed bar switches conversation mode off');
	ok((await p.locator('#convo iframe').count()) === 0, 'browser: the frame is removed');
	ok(!errs.length, `browser: no page errors ${errs.join(' | ')}`);
	await ctx.close();
}
await b.close();
