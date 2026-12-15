// Usage: node app/test/e2e-convo-mark.mjs <throwaway base> <its scratch dir> [shot dir]
// The little conversation-mode mark (convoMark()/syncConvoMark() in js/convo.js): a mic after the title on the chat's sidebar row and in
// its header while conversation mode is on, gone when it is off; in the iPhone app (stand-in message handler) also on the chat the
// app is talking in, and it follows that conversation to another chat.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
import { mkdirSync } from 'node:fs';
const [base, scratch, shots = '/tmp/e2e-convo-mark'] = process.argv.slice(2);
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
mkdirSync(shots, { recursive: true });
const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const a = (await api('POST', '/api/sessions', { cwd: scratch })).id, b = (await api('POST', '/api/sessions', { cwd: scratch })).id;
await api('PATCH', `/api/sessions/${a}`, { title: 'Alpha chat' }); await api('PATCH', `/api/sessions/${b}`, { title: 'Bravo chat' });
const br = await chromium.launch({ executablePath: SHELL_EXE });
const rowMark = (p, id) => p.locator(`.srow[data-id="${id}"] .convomark`).count();
const headMark = (p) => p.locator('#tconvo').count();
const until = async (f, want, ms = 4000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await f(); if (v === want) return v; await new Promise((r) => setTimeout(r, 100)); } return v; };

{ // browser, desktop layout (sidebar on screen)
	const ctx = await br.newContext({ viewport: { width: 1200, height: 800 } });
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	await p.goto(`${base}/#/s/${a}`); await p.waitForSelector(`.srow[data-id="${a}"]`); await p.waitForTimeout(800);
	ok((await rowMark(p, a)) === 0 && (await headMark(p)) === 0, 'off: no mark on the row or in the header');
	await p.click('#convo-btn');
	ok((await until(() => headMark(p), 1)) === 1, 'on: the header shows the mark');
	ok((await until(() => rowMark(p, a), 1)) === 1, 'on: its sidebar row shows the mark');
	ok((await rowMark(p, b)) === 0, 'on: other rows do not');
	await p.screenshot({ path: `${shots}/browser-on.png` });
	await p.click(`.srow[data-id="${b}"]`); await p.waitForTimeout(800);
	ok((await headMark(p)) === 0 && (await rowMark(p, a)) === 1, 'another chat open: no header mark, the first chat\'s row keeps its mark');
	await p.click(`.srow[data-id="${a}"]`); await p.waitForTimeout(800);
	await p.click('#convo-btn');
	ok((await until(() => headMark(p), 0)) === 0, 'off again: the header mark goes');
	ok((await until(() => rowMark(p, a), 0)) === 0, 'off again: the row mark goes');
	ok(!errs.length, `browser: no page errors ${errs.join(' | ')}`);
	await ctx.close();
}
{ // iPhone app: the app's conversation marks the chat it talks in, wherever the page is
	const ctx = await br.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
	await ctx.addInitScript(() => { window.webkit = { messageHandlers: { build: { postMessage: () => {} } } }; });
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	await p.goto(`${base}/#/s/${a}`); await p.waitForTimeout(1500);
	await p.evaluate((id) => window.buildNative.state({ phase: 'on', id, title: 'Alpha chat', text: 'Listening', look: 'listening' }), a);
	ok((await until(() => headMark(p), 1)) === 1, 'app: the header of the chat it talks in shows the mark');
	ok((await rowMark(p, a)) === 1 && (await rowMark(p, b)) === 0, 'app: that chat\'s row shows it, the other does not');
	await p.evaluate((id) => window.buildNative.state({ id, title: 'Bravo chat' }), b);
	ok((await until(() => rowMark(p, b), 1)) === 1 && (await rowMark(p, a)) === 0, 'app: the mark follows the conversation to another chat');
	ok((await headMark(p)) === 0, 'app: the open chat is no longer the one talking: no header mark');
	await p.evaluate(() => window.buildNative.state({ phase: 'off', id: '' }));
	ok((await until(() => rowMark(p, b), 0)) === 0, 'app: ended, the mark goes');
	ok(!errs.length, `app: no page errors ${errs.join(' | ')}`);
	await ctx.close();
}
await br.close();
