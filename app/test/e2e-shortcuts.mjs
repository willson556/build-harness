// Keyboard shortcuts (Ben's task board, 2026-12-14; js/shortcuts.js, docs/features/keyboard-shortcuts.md), on a THROWAWAY instance:
// ⌃/ from the message box opens the shortcut list (grouped, with "Buttons on this screen"), typing filters it, Enter runs the entry
// (Scheduled jobs → #/jobs); ? opens it when not typing; the page keys ⌥⇧J / ⌥⇧E / ⌥⇧P go to the page and back; F2 and ⌃X ⌃X act on
// the FOCUSED row (rename sheet with its name; archived, then ⌥Z presses the toast's Undo); ⌥⇧L puts the focus in the transcript and Esc
// brings it back; ⌥⇧U opens the file picker; a sheet keeps Tab inside it. No claude turn runs (chats are made, never sent a message).
// Usage: node app/test/e2e-shortcuts.mjs (starts and stops its own instance; a smoke check), or against one you started:
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-shortcuts.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-shortcuts.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
const req = async (m, p, b) => (await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: b && JSON.stringify(b) })).json().catch(() => ({}));
let browser;
try {
	const A = `${D}/sc-alpha`; mkdirSync(A, { recursive: true });
	const ids = []; for (let i = 0; i < 3; i++) ids.push((await req('POST', '/api/sessions', { cwd: A, account: 'personal' })).status.id);
	browser = await launch();
	const page = await (await ctx(browser, 'desktop')).newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(base + `/#/s/${ids[0]}`); await page.waitForSelector(`.srow[data-id="${ids[1]}"]`); await sleep(700);
	const st = () => page.evaluate(() => { const a = document.activeElement, sh = document.getElementById('sheet'); return { focus: a?.closest?.('.srow')?.dataset.id || a?.id || a?.tagName, open: !sh.hidden, text: sh.hidden ? '' : sh.innerText, hash: location.hash, inSheet: sh.contains(a) }; });
	const esc = async () => { await page.keyboard.press('Escape'); await sleep(250); };
	// ⌃/ from the message box
	await page.focus('#input'); await page.keyboard.press('Control+/'); await sleep(400);
	let s = await st();
	check('⌃/ from the message box opens the shortcut list', s.open && /Keyboard shortcuts/.test(s.text) && /Pages/i.test(s.text) && /Message box/i.test(s.text), s.text.slice(0, 80));
	check('it lists the buttons on this screen', /Buttons on this screen/i.test(s.text));
	check('its filter box has the focus', await page.evaluate(() => document.activeElement?.classList.contains('kfilter')));
	const rowsAll = await page.$$eval('#sheet .krow', (r) => r.length);
	await page.keyboard.type('scheduled jobs'); await sleep(200);
	const rowsF = await page.$$eval('#sheet .krow', (r) => r.length);
	check('typing filters the list', rowsF > 0 && rowsF < rowsAll, `${rowsAll} → ${rowsF}`);
	await page.keyboard.press('Enter'); await sleep(600);
	s = await st(); check('Enter runs the highlighted entry (Scheduled jobs)', !s.open && s.hash === '#/jobs', s.hash);
	await page.keyboard.press('Alt+Shift+KeyJ'); await sleep(500);
	check('⌥⇧J again: back to the chat', (await st()).hash === `#/s/${ids[0]}`, (await st()).hash);
	for (const [k, h] of [['KeyE', '#/meetings'], ['KeyP', '#/projects']]) {
		await page.keyboard.press(`Alt+Shift+${k}`); await sleep(600); check(`⌥⇧${k.slice(3)} opens ${h}`, (await st()).hash.startsWith(h), (await st()).hash);
		await page.keyboard.press(`Alt+Shift+${k}`); await sleep(600); check(`⌥⇧${k.slice(3)} again goes back`, (await st()).hash === `#/s/${ids[0]}`, (await st()).hash);
	}
	await page.focus('#sq'); await page.keyboard.press('Alt+Shift+KeyE'); await sleep(400);
	check('in another text box (the search box) a page key stands aside', (await st()).hash === `#/s/${ids[0]}`, (await st()).hash);
	await page.keyboard.press('Escape'); await sleep(150);
	// ? when not typing
	await page.locator(`.srow[data-id="${ids[0]}"]`).focus(); await sleep(100); await page.keyboard.press('Shift+Slash'); // a focused row: not typing (with nothing focused, the first key goes into the box) await sleep(400);
	check('? (not typing) opens the same list', /Keyboard shortcuts/.test((await st()).text));
	await esc(); if ((await st()).open) await esc();
	// F2 on a focused row: that row's rename
	await page.focus('#input'); await page.keyboard.press('ArrowLeft'); await sleep(200);
	await page.locator(`.srow[data-id="${ids[1]}"]`).focus(); await sleep(150); // one of this test's own chats (the instance also lists real ones: never act on those)
	const target = (await st()).focus;
	check('the list has a focused row that is not the open chat', target && target !== ids[0] && ids.includes(target), target);
	await page.keyboard.press('F2'); await sleep(400);
	s = await st(); const nm = await page.$eval('#sheet input[aria-label="Chat name"]', (i) => i.value).catch(() => null);
	const tTitle = await page.evaluate((id) => document.querySelector(`.srow[data-id="${id}"]`)?._s?.title ?? null, target);
	check('F2 on a focused row: the rename sheet for THAT chat', s.open && nm !== null && (tTitle === null || nm === tTitle), `${nm} / ${tTitle}`);
	await esc();
	// Tab stays inside a sheet
	await page.keyboard.press('Control+Comma'); await sleep(600);
	let inside = true; for (let i = 0; i < 4; i++) { await page.keyboard.press('Shift+Tab'); await sleep(40); if (!(await st()).inSheet) inside = false; }
	check('a sheet keeps ⇧Tab inside it', inside);
	await esc(); if ((await st()).open) await esc();
	// ⌃X ⌃X on a focused row archives it; ⌥Z presses Undo
	await page.locator(`.srow[data-id="${target}"]`).focus(); await sleep(100);
	await page.keyboard.press('Control+KeyX'); await sleep(150); await page.keyboard.press('Control+KeyX'); await sleep(900);
	s = await st();
	check('⌃X ⌃X on a focused row archives that row (not the open chat)', !(await page.$(`#sessions .srow[data-id="${target}"]:not(.archived)`)) && s.hash === `#/s/${ids[0]}`, s.hash);
	const undo = await page.$eval('#toast', (t) => t.querySelector('button')?.textContent || '').catch(() => '');
	check('the toast offers Undo', /undo/i.test(undo), undo);
	await page.keyboard.press('Alt+KeyZ'); await sleep(1000);
	check('⌥Z presses it: the chat is back', Boolean(await page.$(`#sessions .srow[data-id="${target}"]`)));
	// ⌥⇧L: into the transcript, Esc back
	await page.focus('#input'); await page.keyboard.press('Alt+Shift+KeyL'); await sleep(200);
	check('⌥⇧L: the transcript has the focus', (await st()).focus === 'log', (await st()).focus);
	// a pane reached by key flashes its ring once, then reads without one (Ben, 2026-12-14: "flash on arrival")
	const ring = () => page.evaluate(() => { const l = document.getElementById('log'), c = getComputedStyle(l); return { style: c.outlineStyle, color: c.outlineColor, focus: document.activeElement === l }; });
	const r0 = await ring(); check('⌥⇧L: the transcript flashes its focus ring', r0.style === 'solid' && !/rgba\(0, 0, 0, 0\)/.test(r0.color), JSON.stringify(r0));
	await sleep(1600); const r1 = await ring();
	check('…and after a moment it keeps the focus with no ring', r1.focus && (r1.style === 'none' || /rgba\(\d+, \d+, \d+, 0\)/.test(r1.color)), JSON.stringify(r1));
	await page.keyboard.press('ArrowDown'); await sleep(100); const r2 = await ring();
	check('…and a key pressed while reading does not bring it back', r2.focus && r2.style === 'none', JSON.stringify(r2));
	await esc(); check('Esc: back in the message box, the transcript no longer focusable', (await st()).focus === 'input' && !(await page.$('#log[tabindex]')), (await st()).focus);
	// ⌥⇧U: the file picker
	const fc = page.waitForEvent('filechooser', { timeout: 2000 }).then(() => true, () => false);
	await page.keyboard.press('Alt+Shift+KeyU'); check('⌥⇧U opens the file picker', await fc);
	// ⌃⇧1-9 (2026-12-16): chat N of the list as drawn; holding ⌃⇧ shows the numbers on the rows (opening a chat changes nothing in it)
	{ await page.keyboard.press('Escape'); await page.focus('#input'); await sleep(100);
		const order = await page.$$eval('#sessions .srow[data-id]:not(.fold-leaving *)', (r) => r.map((x) => x.dataset.id));
		await page.keyboard.press('Control+Shift+Digit2'); await sleep(600);
		check('⌃⇧2 opens the second chat of the list as drawn', (await st()).hash === `#/s/${order[1]}`, `${(await st()).hash} vs ${order[1]}`);
		await page.keyboard.press('Control+Shift+Digit1'); await sleep(600);
		check('⌃⇧1 the first', (await st()).hash === `#/s/${order[0]}`, (await st()).hash);
		await page.keyboard.down('Control'); await page.keyboard.down('Shift'); await sleep(800);
		const hints = await page.$$eval('#sessions .srow .ident[data-key]', (a) => a.map((x) => [x.closest('.srow').dataset.id, x.dataset.key]));
		check('holding ⌃⇧ shows 1-9 on the first rows, in the same order', hints.length >= 2 && hints[0][0] === order[0] && hints[0][1] === '1' && hints[1][0] === order[1] && hints[1][1] === '2', JSON.stringify(hints.slice(0, 3)));
		await page.keyboard.press('Digit3'); await sleep(500);
		check('…⌃⇧3 while they show opens the third and keeps them', (await st()).hash === `#/s/${order[2]}` && Boolean(await page.$('#sessions.keyhints')), (await st()).hash);
		await page.keyboard.up('Shift'); await page.keyboard.up('Control'); await sleep(200);
		check('…letting go hides them', !(await page.$('#sessions .ident[data-key]')));
		await page.goto(base + `/#/s/${ids[0]}`); await page.waitForSelector(`.srow[data-id="${ids[1]}"]`); await sleep(700); }
	// ⌥⇧T: meeting mode (2026-12-16). The PATCH is answered here and the transcript frame is a blank page: no meeting service, no microphone
	{ const pat = []; await page.route('**/api/sessions/*', (r) => { const b = r.request().method() === 'PATCH' ? JSON.parse(r.request().postData() || '{}') : null; if (b && 'meeting' in b) { pat.push([r.request().url().split('/').pop(), b.meeting]); return r.fulfill({ json: {} }); } return r.continue(); });
		await page.route('**/meeting/?session=*', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>stub</title>' }));
		await page.keyboard.press('Escape'); await page.focus('#input'); await sleep(100);
		await page.keyboard.press('Alt+Shift+KeyT'); await sleep(700);
		check('⌥⇧T from the message box starts a meeting in the open chat', pat.length === 1 && pat[0][0] === ids[0] && pat[0][1] === true, JSON.stringify(pat));
		check('…its transcript panel appears, a toast says so, the focus stays in the box', Boolean(await page.$(`#meeting iframe[data-id="${ids[0]}"]`)) && /Meeting started/.test(await page.$eval('#toast', (t) => t.textContent).catch(() => '')) && (await st()).focus === 'input', (await st()).focus);
		await page.keyboard.press('Alt+Shift+KeyT'); await sleep(500);
		check('⌥⇧T again closes it', pat.length === 2 && pat[1][1] === false, JSON.stringify(pat));
		await page.locator(`.srow[data-id="${ids[2]}"]`).focus(); await sleep(100); await page.keyboard.press('Alt+Shift+KeyT'); await sleep(900);
		check('⌥⇧T on a focused row starts it in THAT chat and opens it', pat.length === 3 && pat[2][0] === ids[2] && pat[2][1] === true && (await st()).hash === `#/s/${ids[2]}`, JSON.stringify([pat, (await st()).hash]));
		await page.focus('#input'); await page.keyboard.press('Control+/'); await sleep(300); await page.keyboard.type('start a meeting'); await sleep(150);
		const first = await page.$eval('#sheet .krow.hl', (r) => r.textContent).catch(() => '');
		check('the shortcut list finds it ("start a meeting") with its key', /Start a meeting/.test(first) && /T/.test(first), first.slice(0, 80));
		await page.keyboard.press('Escape'); await sleep(200);
		await page.unroute('**/api/sessions/*'); }
	check('no page errors', !errors.length, errors.join(' | '));
} catch (e) { check('ran to the end', false, e.message); }
finally { await browser?.close().catch(() => {}); if (own) try { execFileSync('bash', [INST, 'stop', D]); } catch {} }
summary();
