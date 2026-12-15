// Stubbed-page check, no server: node test/send-centre-stub.mjs
// The send button sits vertically centred in the message box and in the Quick thought box while the text is one line, and at the
// bottom once it wraps (Ben, 2026-11-30, twice: the fix 09c0a2d was lost in a later merge, 14c37d8, so this measures it in a real
// browser, phone and desktop, both themes).
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-bbbbbbbbbbbb';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Centre chat', account: 'personal' };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Centre chat', firstPrompt: 'x', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const LONG = 'a line of text that is long enough to wrap onto several lines in the box '.repeat(4);

/* centre offset of the button from its box's content box, and its gap to the box's bottom (px) */
const measure = (page, boxSel, btnSel) => page.evaluate(([b, s]) => {
	const box = document.querySelector(b), btn = document.querySelector(s);
	if (!box || !btn) return null;
	const r = box.getBoundingClientRect(), q = btn.getBoundingClientRect(), cs = getComputedStyle(box);
	const top = r.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop), bot = r.bottom - parseFloat(cs.borderBottomWidth) - parseFloat(cs.paddingBottom);
	return { off: +(((q.top + q.bottom) / 2) - ((top + bot) / 2)).toFixed(2), gapBottom: +(bot - q.bottom).toFixed(2), boxH: +r.height.toFixed(1), multi: box.classList.contains('multi') };
}, [boxSel, btnSel]);
const centred = (m) => m && !m.multi && Math.abs(m.off) <= 1;
const atBottom = (m) => m && m.multi && m.off > 10 && m.gapBottom <= 4; // the button's margin is 2 px; the box is well over one line tall

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		for (const theme of ['obsidian', 'classic']) {
			const tag = `${kind}/${theme}`;
			const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
			page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
			const stub = await installStub(page, {
				api: {
					'GET /api/sessions': { sessions: [row] }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
					'/api/accounts': { accounts: ['personal'], default: 'personal' }, 'GET /api/prefs': {}, 'PUT /api/prefs': { at: now },
					'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
				},
				streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u1', seq: 1, text: 'hi' }, { t: 'caughtup' }] },
			});
			await page.goto(stub.url(`#/s/${A}`));
			await waitFor(() => page.locator('#input').isVisible());
			await page.evaluate((t) => { document.documentElement.dataset.theme = t; if (t !== 'obsidian') document.documentElement.classList.remove('shine'); }, theme);
			await sleep(150);

			let m = await measure(page, '#composer .box', '#send');
			check(`${tag}: message box, empty: send centred`, centred(m), JSON.stringify(m));
			await page.fill('#input', 'one line'); await page.dispatchEvent('#input', 'input'); await sleep(100);
			m = await measure(page, '#composer .box', '#send');
			check(`${tag}: message box, one line: send centred`, centred(m), JSON.stringify(m));
			await page.fill('#input', LONG); await page.dispatchEvent('#input', 'input'); await sleep(100);
			m = await measure(page, '#composer .box', '#send');
			check(`${tag}: message box, wrapped: send at the bottom`, atBottom(m), JSON.stringify(m));
			await page.fill('#input', ''); await page.dispatchEvent('#input', 'input'); await sleep(100);
			m = await measure(page, '#composer .box', '#send');
			check(`${tag}: message box, emptied again: send centred`, centred(m), JSON.stringify(m));
			if (kind === 'phone' && theme === 'obsidian') await page.locator('#composer').screenshot({ path: '/tmp/send-centre-composer.png' });

			await page.evaluate(() => document.activeElement?.blur());
			await page.keyboard.press('Control+Shift+N');
			const open = await waitFor(() => page.locator('.thoughtsheet .tbox').isVisible(), { timeout: 3000 });
			check(`${tag}: ⌃⇧N opens the Quick thought sheet`, open);
			if (open) {
				let last = null; await waitFor(async () => { const y = await page.evaluate(() => document.querySelector('.thoughtsheet .send').getBoundingClientRect().top); const still = y === last; last = y; return still; }, { every: 80, timeout: 3000 }); // the sheet's slide-in has ended
				m = await measure(page, '.thoughtsheet .tbox', '.thoughtsheet .send');
				check(`${tag}: Quick thought, empty: ↑ centred`, centred(m), JSON.stringify(m));
				await page.locator('.thoughtsheet textarea').fill('one line'); await page.dispatchEvent('.thoughtsheet textarea', 'input'); await sleep(100);
				m = await measure(page, '.thoughtsheet .tbox', '.thoughtsheet .send');
				check(`${tag}: Quick thought, one line: ↑ centred`, centred(m), JSON.stringify(m));
				if (kind === 'phone' && theme === 'obsidian') await page.locator('.thoughtsheet').screenshot({ path: '/tmp/send-centre-thought.png' });
				await page.locator('.thoughtsheet textarea').fill(LONG); await page.dispatchEvent('.thoughtsheet textarea', 'input'); await sleep(100);
				m = await measure(page, '.thoughtsheet .tbox', '.thoughtsheet .send');
				check(`${tag}: Quick thought, wrapped: ↑ at the bottom`, atBottom(m), JSON.stringify(m));
			}
			check(`${tag}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
			await page.context().close();
		}
	}
} finally { await browser.close(); }
summary();
