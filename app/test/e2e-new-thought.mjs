// node test/e2e-new-thought.mjs [base]: "New" opens the Quick thought box first (2026-12-06), whose "New chat in a project" chip (or ⌃N) lists
// profiles and folders; that list (⌃N straight there) offers "Quick thought" too, which goes to the concierge.
// base: a THROWAWAY instance with two accounts. POST /api/concierge/thought (and /api/board) is intercepted (nothing reaches the concierge), and no session is created.
import { chromium } from 'playwright';
const BASE = process.argv[2] || 'http://127.0.0.1:3996';
import { SHELL_EXE as EXE } from './lib/chrome-path.mjs';
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function mk(phone) {
	const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage(); const errors = [], posts = [], created = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.route(/\/api\/(board|concierge\/thought)$/, (route) => { if (route.request().method() === 'POST') { posts.push({ ...route.request().postDataJSON(), _to: new URL(route.request().url()).pathname }); return route.fulfill({ status: 201, json: {} }); } return route.continue(); });
	await page.route('**/api/sessions', (route) => { if (route.request().method() === 'POST') { created.push(1); return route.fulfill({ status: 500, json: { error: 'blocked by test' } }); } return route.continue(); });
	await page.goto(BASE + '/#/'); await sleep(1200);
	return { ctx, page, errors, posts, created };
}
const rows = (page) => page.$$eval('.keylist .optc', (els) => els.map((e) => ({ t: e.querySelector('b')?.textContent, hl: e.classList.contains('hl') })));

/* desktop, keyboard: ⌃N → account list has Quick thought last; pick it with its digit, type, Enter */
{
	const { ctx, page, errors, posts, created } = await mk(false);
	await page.keyboard.press('Control+n'); await sleep(500);
	let r = await rows(page);
	check('account list ends with Quick thought', r.at(-1)?.t === 'Quick thought', JSON.stringify(r));
	check('an account is still highlighted first', r[0]?.hl && r[0].t !== 'Quick thought');
	await page.keyboard.press(String(r.length)); await sleep(400);
	check('its digit opens the thought box, focused', await page.evaluate(() => document.activeElement?.classList.contains('thought')));
	await page.keyboard.type('remember to rotate the logs'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('weekly');
	await page.keyboard.press('Enter'); await sleep(500);
	check('Enter sends it to the concierge', posts.length === 1 && posts[0]._to === '/api/concierge/thought' && posts[0].text === 'remember to rotate the logs\nweekly' && !posts[0].account, JSON.stringify(posts));
	check('the sheet closes', await page.evaluate(() => document.getElementById('sheet').hidden));
	// account first, then the folder list: Quick thought on top, the most recent folder highlighted, account carried
	await page.keyboard.press('Control+n'); await sleep(400);
	await page.keyboard.press('Enter'); await sleep(500);
	r = await rows(page);
	check('folder list starts with Quick thought', r[0]?.t === 'Quick thought', JSON.stringify(r.slice(0, 3)));
	check('but Enter would pick the first folder', r[1]?.hl && !r[0].hl);
	await page.keyboard.type('quick'); await sleep(200);
	r = await rows(page);
	check('filtering "quick" finds it', r[0]?.t === 'Quick thought' && r[0].hl);
	await page.keyboard.press('Enter'); await sleep(400);
	await page.keyboard.press('Enter'); await sleep(300);
	check('an empty thought is not sent', posts.length === 1);
	await page.keyboard.type('check the backups'); await page.keyboard.press('Enter'); await sleep(500);
	check('sent with the chosen account', posts[1]?.text === 'check the backups' && posts[1].account === 'personal', JSON.stringify(posts[1]));
	await page.keyboard.press('Control+n'); await sleep(400); await page.keyboard.press(String((await rows(page)).length)); await sleep(300);
	await page.keyboard.press('Escape'); await sleep(300);
	check('Esc closes the thought box', await page.evaluate(() => document.getElementById('sheet').hidden));
	check('no chat was created', created.length === 0);
	check('no page errors', !errors.length, errors.join(' | '));
	await ctx.close();
}
/* after choosing a profile, just type: a sentence moves straight into the thought box for that account */
{
	const { ctx, page, errors, posts, created } = await mk(false);
	const sheetTitle = () => page.evaluate(() => document.querySelector('#sheet h2')?.textContent);
	const active = () => page.evaluate(() => ({ cls: document.activeElement?.className || '', v: document.activeElement?.value }));
	await page.keyboard.press('Control+n'); await sleep(400);
	const acct = (await rows(page))[1].t;
	await page.keyboard.press('2'); await sleep(500); // the second account
	const n0 = (await rows(page)).length;
	// a word that matches folders: still a folder filter, the folder highlighted, the thought row kept on top
	const word = await page.evaluate(() => [...document.querySelectorAll('.keylist .optc b')][1].textContent.slice(0, 3));
	await page.keyboard.type(word); await sleep(200);
	let r = await rows(page);
	check('one word still filters folders', (await sheetTitle()).startsWith('New') && r.length < n0 + 1 && r[0].t === 'Quick thought' && !r[0].hl && r[1]?.hl, JSON.stringify(r.slice(0, 3)));
	for (let i = 0; i < word.length; i++) await page.keyboard.press('Backspace');
	// a lone word that matches nothing: only the thought row, showing the word; Enter opens the box with it, posts nothing
	await page.keyboard.type('zzqx'); await sleep(200);
	r = await rows(page);
	const desc = await page.$eval('.keylist .optc .od', (e) => e.textContent);
	check('a word matching nothing leaves the thought row, highlighted', r.length === 1 && r[0].t === 'Quick thought' && r[0].hl && desc.includes('zzqx'), JSON.stringify(r) + ' ' + desc);
	await page.keyboard.press('Enter'); await sleep(300);
	let a = await active();
	check('Enter opens the thought box with the word, nothing posted', a.cls.includes('thought') && a.v === 'zzqx' && posts.length === 0, JSON.stringify(a));
	// ⌫ through the text and once more: back to the folder list
	for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace'); await sleep(400);
	a = await active();
	check('Backspace in the emptied box returns to the folder list', a.cls.includes('kfilter') && (await rows(page)).length === n0, JSON.stringify(a));
	// a sentence, typed without stopping: lands in the thought box, no character lost
	await page.keyboard.type('fix the flaky sidebar test', { delay: 15 }); await sleep(300);
	a = await active();
	check('a sentence goes straight into the thought box', (await sheetTitle())?.startsWith('Quick thought') && a.cls.includes('thought') && a.v === 'fix the flaky sidebar test', JSON.stringify(a));
	check('nothing is posted until Enter', posts.length === 0);
	await page.screenshot({ path: '/tmp/new-thought-typed.png' });
	await page.keyboard.press('Enter'); await sleep(500);
	check('Enter posts it with the chosen profile', posts.length === 1 && posts[0].text === 'fix the flaky sidebar test' && posts[0].account === acct, JSON.stringify(posts));
	check('the sheet closes', await page.evaluate(() => document.getElementById('sheet').hidden));
	// several words that DO match a folder stay a filter
	await page.keyboard.press('Control+n'); await sleep(400); await page.keyboard.press('1'); await sleep(500);
	const two = await page.evaluate(() => { const el = [...document.querySelectorAll('.keylist .optc')][1]; const n = el.querySelector('b').textContent; return n.slice(0, 2) + ' ' + n.slice(-2); });
	await page.keyboard.type(two); await sleep(200);
	r = await rows(page);
	check('two words matching a folder stay a filter', (await sheetTitle()).startsWith('New') && r[1]?.hl, two + ' ' + JSON.stringify(r.slice(0, 3)));
	await page.keyboard.press('Escape'); await sleep(200);
	check('no chat was created', created.length === 0);
	check('no page errors', !errors.length, errors.join(' | '));
	await ctx.close();
}
/* desktop: just typing on the account list opens the Quick thought box with the text, not a chat in Home (Ben, 2026-11-19) */
{
	const { ctx, page, errors, posts, created } = await mk(false);
	await page.keyboard.press('Control+n'); await sleep(500);
	check('the hint says typing makes a quick thought', /start typing a quick thought/.test(await page.textContent('.keylist .khint')));
	await page.keyboard.type('fix the deploy script', { delay: 15 }); await sleep(400);
	check('typing opens the Quick thought box with every key in it', await page.$eval('textarea.thought', (e) => e.value).catch(() => null) === 'fix the deploy script');
	check('no chat was started in Home', created.length === 0);
	await page.keyboard.press('Enter'); await sleep(500);
	check('Enter sends it to the concierge, no profile', posts.length === 1 && posts[0]._to === '/api/concierge/thought' && posts[0].text === 'fix the deploy script' && !posts[0].account, JSON.stringify(posts));
	await page.keyboard.press('Control+n'); await sleep(500);
	await page.keyboard.type('x'); await sleep(300);
	await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace'); await sleep(400);
	check('⌫ in the emptied box comes back to the account list', (await rows(page)).at(-1)?.t === 'Quick thought' && !(await page.$('textarea.thought')));
	check('typing: no page errors', !errors.length, errors.join(' | '));
	await ctx.close();
}
/* phone: "New" opens the Quick thought box itself; send posts it with the profile chip's account (none: All), as ⌃⇧N does */
{
	const { ctx, page, errors, posts, created } = await mk(true);
	if (!(await page.locator('#app.drawer-open').count())) { await page.locator('#menu').tap(); await sleep(400); }
	await page.locator('#new').tap(); await sleep(500);
	check('phone: New opens the Quick thought box, focused, the drawer closed', await page.evaluate(() => document.activeElement?.classList.contains('thought') && !document.getElementById('app').classList.contains('drawer-open')));
	await page.screenshot({ path: '/tmp/new-thought-phone-box.png' });
	await page.locator('textarea.thought').fill('water the plants');
	await page.locator('.thoughtsheet button.send').tap(); await sleep(500);
	check('phone: its send arrow posts it to the concierge, no profile', posts.length === 1 && posts[0]._to === '/api/concierge/thought' && posts[0].text === 'water the plants' && !posts[0].account, JSON.stringify(posts));
	await page.evaluate(() => document.getElementById('new').click()); await sleep(400);
	await page.locator('textarea.thought').fill('half a thought');
	await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n'); await sleep(500);
	check('phone: the chip lists the profiles (two accounts, none chosen)', /New chat as/.test(await page.textContent('#sheet h2')));
	await page.locator('.keylist .optc').first().tap(); await sleep(500);
	check('phone: then the folders', /chat in/.test(await page.textContent('#sheet h2')));
	await page.locator('.keylist .optc').nth(1).tap(); await sleep(600);
	check('phone: picking a folder starts a chat (blocked here), nothing posted', created.length === 1 && posts.length === 1);
	await page.evaluate(() => document.getElementById('sheet').hidden || document.querySelector('.sheet-close')?.click()); await sleep(300);
	check('phone (New box): no page errors', !errors.filter((m) => !/blocked by test/.test(m)).length, errors.join(' | '));
	await ctx.close();
}
/* phone: chip → tap Quick thought → tap Add to board */
{
	const { ctx, page, errors, posts } = await mk(true);
	await page.evaluate(() => { document.getElementById('new').click(); }); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n'); await sleep(500);
	await page.locator('.keylist .optc', { hasText: 'Quick thought' }).tap(); await sleep(400);
	await page.locator('textarea.thought').fill('buy milk?');
	await page.locator('.thoughtsheet button.send').tap(); await sleep(500);
	check('phone: tap Add to board posts it', posts.length === 1 && posts[0].text === 'buy milk?', JSON.stringify(posts));
	await page.evaluate(() => { document.getElementById('new').click(); }); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n'); await sleep(500);
	await page.locator('.keylist .optc').first().tap(); await sleep(500); // first account
	await page.locator('.keylist .kfilter').fill('zzqx'); await sleep(200);
	await page.locator('.keylist .optc', { hasText: 'Quick thought' }).tap(); await sleep(400);
	check('phone: tapping the row carries the typed word', await page.$eval('textarea.thought', (e) => e.value) === 'zzqx');
	await page.locator('.sheet-close').tap(); await sleep(300);
	await page.screenshot({ path: '/tmp/new-thought-phone.png' });
	check('phone: no page errors', !errors.length, errors.join(' | '));
	await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
