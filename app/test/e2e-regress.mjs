// node test/e2e-regress.mjs [base] [secondBase] — one test per bug the 2026-09-17 QA pass found.
// base: a THROWAWAY instance. secondBase: a second instance started on the SAME data + scratch
// dirs, used to see history exactly as it looks when rebuilt from disk.
import { chromium } from 'playwright';
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const SECOND = process.argv[3] || '';
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
// keep a handle on every EventSource the page opens, so a test can break one the way a phone unlock does
await ctx.addInitScript(() => { const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
const idle = () => page.waitForFunction(() => /^(idle|asleep)$/.test(document.getElementById('sub').dataset.state) && !document.querySelector('.working'), null, { timeout: 150_000 });
const say = async (text) => { await page.fill('#input', text); await page.click('#send'); };
const turn = async (text) => { const n = await page.locator('.user .bubble').count(); await say(text); await page.waitForFunction((k) => document.querySelectorAll('.user .bubble').length > k, n); await idle(); };
const gap = () => page.evaluate(() => { const l = document.getElementById('log'); return Math.round(l.scrollHeight - l.scrollTop - l.clientHeight); });
const newSession = async () => { await page.goto(BASE + '/#/'); await page.waitForTimeout(500); await page.click((await page.locator('#app.drawer-open').count()) ? '#new' : '.welcome .primary'); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n'); await page.locator('#sheet .opt', { has: page.locator('b', { hasText: /^Scratch$/ }) }).click(); await page.waitForFunction(() => location.hash.startsWith('#/s/')); await page.waitForSelector('.welcome'); return page.evaluate(() => location.hash.slice(4)); };
const toastText = () => page.locator('#toast:not([hidden])').innerText({ timeout: 8000 }).catch(() => '');

try {
	/* ---- 1. rewind and fork still hit the right message after a compaction ---- */
	const sid = await newSession();
	await turn('Reply with exactly: zero');
	await turn('Reply with exactly: one');
	await turn('Use the AskUserQuestion tool to ask me one question: tea or coffee (two options). After I answer, reply "Noted".').catch(() => {});
	if (await page.locator('.card .qopt').count()) { await page.locator('.card .qopt', { hasText: /coffee/i }).first().click(); await page.locator('.card .btn.go').click(); await idle(); }
	await say('/compact');
	await page.waitForSelector('.divider', { timeout: 120_000 }); await idle();
	check('compaction shows as a folded row', /Context compacted/i.test(await page.locator('.compaction').last().innerText()));
	await turn('Reply with exactly: four');
	await turn('Reply with exactly: five');
	const bubbles = page.locator('.user .bubble');
	await bubbles.filter({ hasText: '/compact' }).click();
	check('a command bubble offers Copy only', (await page.locator('#sheet .opt').count()) === 1);
	await page.click('.sheet-close');
	await bubbles.filter({ hasText: 'exactly: one' }).click();
	await page.locator('#sheet .opt', { hasText: 'Rewind to here' }).first().click();
	const refused = await toastText();
	check('a message from before the compaction is refused, clearly', /compacted/i.test(refused) && (await bubbles.filter({ hasText: 'exactly: five' }).count()) === 1, refused.slice(0, 70));
	if (!(await page.locator('#sheet').isHidden())) await page.click('.sheet-close');
	await bubbles.filter({ hasText: 'exactly: four' }).click();
	await page.locator('#sheet .opt', { hasText: 'Rewind to here' }).first().click();
	await page.waitForFunction(() => ![...document.querySelectorAll('.user .bubble')].some((b) => /exactly: five/.test(b.textContent)), null, { timeout: 20_000 });
	check('rewinding to "four" refills the box with "four" and drops "four" and "five"', /exactly: four/.test(await page.inputValue('#input')) && (await bubbles.filter({ hasText: 'exactly: four' }).count()) === 0, await page.inputValue('#input'));
	await page.fill('#input', 'Reply with exactly: after-rewind');
	await page.click('#send');
	await page.waitForFunction(() => [...document.querySelectorAll('.prose')].some((p) => /after-rewind/.test(p.textContent)), null, { timeout: 120_000 }); await idle();
	check('the conversation continues from there', true);

	/* ---- 9. the same history rebuilt from disk: divider, no summary bubble, the question card with its answer ---- */
	if (SECOND) {
		const p2 = await ctx.newPage();
		await p2.goto(`${SECOND}/#/s/${sid}`); await p2.waitForSelector('.user .bubble', { timeout: 30_000 }); await p2.waitForTimeout(800);
		const all = await p2.locator('#log').innerText();
		check('from disk: no "This session is being continued" bubble, a divider instead', !/This session is being continued/.test(all) && (await p2.locator('.divider').count()) >= 1);
		check('from disk: header has the real title, not "New chat"', !/^New chat$/.test(await p2.locator('#title').innerText()), await p2.locator('#title').innerText());
		await p2.close();
	}

	/* ---- 2. growing the text box must not stop the chat following ---- */
	await newSession();
	await turn('Without using any tools, write a 250 word story about a lighthouse keeper.');
	check('at the bottom after a long reply', (await gap()) < 6, `${await gap()} px`);
	await page.fill('#input', Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n'));
	await page.waitForTimeout(400);
	check('still at the bottom after the text box grew 10 lines', (await gap()) < 6, `${await gap()} px`);
	await page.fill('#input', '');
	await say('Without using any tools, write a 450 word story about a night train. Start with the exact words: BEGINSTORY once upon');
	await page.waitForSelector('.prose.live');
	await page.fill('#input', Array.from({ length: 12 }, (_, i) => `typing while it streams ${i}`).join('\n'));
	await page.waitForTimeout(1500);
	check('follows the streaming reply while typing a long draft', (await gap()) < 40 && (await page.locator('#jump').isHidden()), `${await gap()} px`);
	// and the opposite must still hold: reading upwards during a stream is respected
	await page.locator('#log').dispatchEvent('wheel', { deltaY: -400 }); await page.evaluate(() => { document.getElementById('log').scrollTop -= 500; });
	await page.waitForTimeout(1200);
	check('scrolling up while it streams is not yanked back down', (await gap()) > 200 && (await page.locator('#jump').isVisible()), `${await gap()} px`);
	await page.click('#jump'); await page.waitForTimeout(300);
	check('the jump button re-sticks', (await gap()) < 40);
	/* ---- 6. a reconnect in the middle of a streamed reply must not double the text ---- */
	await page.evaluate(() => window.__es.filter((e) => /\/events/.test(e.url)).at(-1).onerror(new Event('error')));
	await page.waitForTimeout(1500);
	const doubled = await page.evaluate(() => { const t = [...document.querySelectorAll('.prose')].at(-1)?.textContent || ''; return { len: t.length, starts: t.split('BEGINSTORY').length - 1 }; });
	check('reconnect mid-stream does not duplicate the text', doubled.starts === 1, JSON.stringify(doubled));
	await page.fill('#input', ''); await idle();
	/* ---- 17. box back to one line after sending ---- */
	check('text box is one line tall when empty', (await page.locator('#input').evaluate((e) => e.offsetHeight)) < 50);

	/* ---- 8 + 3. background task: Output button, and archiving a busy session is refused ---- */
	await turn('Start `for i in 1 2 3 4 5 6 7 8 9; do echo tick-$i; sleep 6; done` as a BACKGROUND bash task (run_in_background true). Do not wait. Reply "started".');
	await page.waitForSelector('#bgbar:not([hidden])');
	await page.click('#bgbar'); await page.waitForSelector('#sheet .opt');
	check('background task offers Output', (await page.locator('#sheet .pill-btn', { hasText: 'Output' }).count()) === 1);
	await page.locator('#sheet .pill-btn', { hasText: 'Output' }).click();
	await page.waitForFunction(() => /tick-1/.test(document.querySelector('.outpre')?.textContent || ''), null, { timeout: 15_000 }).catch(() => {});
	check('and shows what the monitor printed', /tick-1/.test(await page.locator('.outpre').innerText()), (await page.locator('.outpre').innerText()).slice(0, 40).replace(/\n/g, ' '));
	await page.click('.sheet-close');
	const busyId = await page.evaluate(() => location.hash.slice(4));
	const arch = await page.evaluate(async (id) => { const r = await fetch(`/api/sessions/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ archived: true }) }); return { status: r.status, body: await r.json() }; }, busyId);
	check('archiving a session with live background work is refused', arch.status === 409, arch.body.error);
	await page.click('#bgbar'); await page.locator('#sheet .pill-btn', { hasText: 'Stop' }).click(); await page.waitForSelector('#bgbar', { state: 'hidden', timeout: 20_000 });

	/* ---- 4. drawer row text ---- */
	await page.click('#menu'); await page.waitForSelector('#app.drawer-open .srow');
	const l3 = await page.locator('.srow .l3').first().innerText();
	check('row details are separated, not run together', !/context[A-Z]|you\d|working[A-Z]/.test(l3) && (await page.locator('.srow .l3').first().locator('.bit').count()) >= 2, l3.replace(/\n/g, ' '));
	check('closed drawer is inert, open drawer is not', (await page.evaluate(() => document.getElementById('drawer').inert)) === false);
	await page.locator('#scrim').click({ position: { x: 375, y: 400 } });
	check('drawer becomes inert when closed', await page.evaluate(() => document.getElementById('drawer').inert));

	/* ---- 12. a link to a session that does not exist ---- */
	await page.goto(`${BASE}/#/s/00000000-0000-4000-8000-00000000dead`);
	await page.waitForFunction(() => location.hash === '#/', null, { timeout: 15_000 }).catch(() => {});
	check('a dead session link says so and goes home', (await page.evaluate(() => location.hash)) === '#/');

	/* ---- 10. toast can use the width of the screen ---- */
	await page.evaluate(() => { const t = document.getElementById('toast'); t.textContent = 'Archived "A fairly long session title that used to wrap into a pill"'; t.hidden = false; });
	const tw = await page.locator('#toast').evaluate((e) => e.getBoundingClientRect().width);
	check('toast is not capped at half the screen', tw > 250, `${Math.round(tw)} px`);
} catch (err) { failed++; console.log(`${ms()} FAIL ${err.message.split('\n')[0].slice(0, 300)}`); await page.screenshot({ path: '/tmp/claude-1000/-home-sean/e71d440d-d6ef-4f18-b682-24323bda5ba1/scratchpad/shots/zz-regress-failure.png' }).catch(() => {}); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 2).join(' | '));
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
