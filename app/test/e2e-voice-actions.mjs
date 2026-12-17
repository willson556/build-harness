// Usage: node app/test/e2e-voice-actions.mjs <throwaway base> <its scratch dir>
// Voice intents stage 2 (2026-12-08): spoken screen actions and the correction chip on the chat page, and show_chat.
//   1. /api/voice/turn: "show me the files" / "search for ..." are commands for a page that can carry them out (caps=page), and only a
//      spoken answer for one that cannot (caps empty: the standalone /voice/ page)
//   2. the page (js/voice-actions.js): show files opens the files pane, search fills the sidebar search, close shuts it, board goes to #/board
//   3. the chip: shows the words with Undo and Send as message; a tap posts /api/voice/correct with the decision
//   4. show_chat (POST /api/voice/show) on a chat with no conversation moves a page showing it to the other chat
import { chromium, chromeExe } from './lib/browser.mjs';
const [base, scratch] = process.argv.slice(2);
if (!base || !scratch) { console.error('usage: e2e-voice-actions.mjs <base> <scratch>'); process.exitCode = 2; throw new Error('usage'); }
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const api = (m, p, body) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
const { id: other } = await api('POST', '/api/sessions', { cwd: scratch });
await api('PATCH', `/api/sessions/${id}`, { convo: true });

let r = await api('POST', `/api/voice/turn?session=${id}&caps=page`, { text: 'show me the files' });
ok(r.command === 'show', `turn: "show me the files" is a page command (${JSON.stringify(r).slice(0, 120)})`);
r = await api('POST', `/api/voice/turn?session=${id}&caps=page`, { text: 'search my chats for ratgdo' });
ok(r.command === 'search', 'turn: "search my chats for ratgdo" is a page command');
r = await api('POST', `/api/voice/turn?session=${id}&caps=`, { text: 'show the board' });
ok(!r.command, 'turn: on the standalone page "show the board" goes to Claude as words');

const b = await chromium.launch({ executablePath: chromeExe() || undefined });
const p = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const corrected = [];
await p.route('**/api/voice/correct**', (q) => { corrected.push({ url: q.request().url(), body: q.request().postDataJSON() }); q.fulfill({ status: 200, contentType: 'application/json', body: '{"done":true}' }); });
await p.goto(`${base}/#/s/${id}`); await p.waitForFunction(() => document.getElementById('files') && document.getElementById('sq'));
await p.waitForTimeout(500);
const act = (ev) => p.evaluate((ev) => import('/js/voice-actions.js').then((m) => m.pageAction(ev, { go: (h) => { location.hash = h; }, S: { current: ev.cur } })), ev);
await act({ action: 'show', what: 'files', cur: id }); await p.waitForTimeout(400);
ok(await p.evaluate(() => { const v = document.getElementById('viewer'); return Boolean(v && !v.hidden && v.querySelector('.fdir')); }), 'show files: the files pane opened');
await act({ action: 'show', what: 'files', cur: id }); await p.waitForTimeout(300);
ok(await p.evaluate(() => { const v = document.getElementById('viewer'); return Boolean(v && !v.hidden && v.querySelector('.fdir')); }), 'show files again: still open (not toggled shut)');
await act({ action: 'search', q: 'ratgdo', cur: id }); await p.waitForTimeout(300);
ok(await p.evaluate(() => document.getElementById('sq').value === 'ratgdo'), 'search: the sidebar search holds the words');
await act({ action: 'show', what: 'board', cur: id }); await p.waitForTimeout(300);
ok(await p.evaluate(() => location.hash.startsWith('#/board')), 'show board: went to the board');
await act({ action: 'show', what: 'close', cur: id }); await p.waitForTimeout(300);
ok(await p.evaluate((id) => location.hash === `#/s/${id}`, id), 'close: back to the chat from the board');

await p.evaluate((id) => import('/js/voice-actions.js').then((m) => m.chip({ text: 'Switching to Kitchen remodel plan.', heard: 'next chat', decision: 7, undo: true, ms: 20000, session: id }, { S: { current: id } })), id);
const chipText = await p.locator('.vchip').textContent().catch(() => '');
ok(/Voice: Switching to Kitchen remodel plan\./.test(chipText) && /Undo/.test(chipText) && /Send as message/.test(chipText), `chip shows the words and both buttons (${chipText})`);
await p.locator('.vchip button', { hasText: 'Send as message' }).click(); await p.waitForTimeout(300);
ok(corrected.length === 1 && corrected[0].body.decision === 7 && corrected[0].body.how === 'message' && corrected[0].url.includes(id), 'chip: Send as message posts the decision to /api/voice/correct');
ok(!(await p.locator('.vchip').count()), 'chip: gone after the tap');

await p.goto(`${base}/#/s/${other}`); await p.waitForTimeout(1200);
const sh = await api('POST', '/api/voice/show', { from: other, id });
ok(sh.shown && sh.via === 'page', `show_chat: answered (${JSON.stringify(sh)})`);
ok(await p.waitForFunction((id) => location.hash === `#/s/${id}`, id, { timeout: 5000 }).then(() => true, () => false), 'show_chat: the page showing the chat moved to the other chat');
ok(!errs.length, `no page errors ${errs.join(' | ')}`);
await b.close();
