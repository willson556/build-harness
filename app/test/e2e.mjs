// node test/e2e-chat.mjs [base] [shotsDir] — drives the chat page in a phone-sized Chromium
// against a THROWAWAY server instance (scratch data, Haiku). Never the real one.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import os from 'node:os';

const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const SHOTS = process.argv[3] || '/tmp/build-proto-shots';
mkdirSync(SHOTS, { recursive: true });
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };

import { pdf } from './pdf.mjs';
function png(rgb) {
	const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td)); return Buffer.concat([len, td, crc]); };
	const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 2;
	const raw = Buffer.concat(Array(64).fill(Buffer.concat([Buffer.from([0]), Buffer.concat(Array(64).fill(Buffer.from(rgb)))])));
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' });
const page = await ctx.newPage();
// a finger through CDP: the browser runs its own scroll/gesture logic, so cancelable + preventDefault behave as on a phone.
// Chrome takes the timestamps as given, so stepMs is the simulated time between finger positions (a flick is a few ms).
const cdp = await ctx.newCDPSession(page);
const swipe = async (x, y0, y1, steps = 8, stepMs = 16) => {
	let ts = Date.now() / 1000;
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }], timestamp: ts });
	for (let i = 1; i <= steps; i++) { ts += stepMs / 1000; await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + (y1 - y0) * i / steps }], timestamp: ts }); }
	ts += stepMs / 1000; await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: ts });
};
const sheetState = () => page.evaluate(() => { const s = document.getElementById('sheet'); return { hidden: s.hidden, transform: s.style.transform, scrollTop: s.scrollTop, scrollable: s.scrollHeight > s.clientHeight, top: s.getBoundingClientRect().top }; });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
const shot = (name) => page.screenshot({ path: path.join(SHOTS, name + '.png') });
const idle = () => page.waitForFunction(() => /^(idle|asleep)$/.test(document.getElementById('sub').dataset.state) && !document.querySelector('.working'), null, { timeout: 120_000 });
const say = async (text) => { await page.fill('#input', text); await page.click('#send'); };

try {
	await page.goto(BASE + '/');
	await page.waitForSelector('.welcome');
	await page.waitForTimeout(400);
	// with sessions already in the list the phone layout opens on the drawer
	await page.click((await page.locator('#app.drawer-open').count()) ? '#new' : '.welcome .primary'); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n');
	await page.waitForSelector('#sheet:not([hidden]) .opt');
	check('project picker lists Scratch and Home', (await page.locator('#sheet .opt b').allInnerTexts()).includes('Scratch') && (await page.locator('#sheet .opt b').allInnerTexts()).includes('Home'));
	await page.locator('#sheet .opt', { hasText: 'Scratch' }).click();
	await page.waitForFunction(() => location.hash.startsWith('#/s/'));
	await page.waitForSelector('.welcome');
	await shot('01-new-session');

	await say('Reply with exactly this markdown and nothing else:\n\n**hello from the prototype**\n\n- apple\n- banana\n- cherry');
	await page.waitForSelector('.user .bubble');
	await idle();
	check('markdown reply rendered', (await page.locator('.prose strong').count()) > 0 && (await page.locator('.prose li').count()) >= 3, await page.locator('.prose').first().innerText().then((t) => t.slice(0, 50)));
	check('composer meta shows model, mode and context', /runs freely.*context/.test(await page.locator('#meta').innerText()), await page.locator('#meta').innerText());

	await say('Do these as separate steps: write a file notes.txt containing two lines "alpha" and "beta"; then edit it to change "beta" to "gamma"; then run `cat notes.txt`. Then tell me the final contents in one sentence.');
	// while the turn runs (2026-10-22): the steps are on screen without a tap, the working line names the phase, and a clock runs
	const phase = await page.waitForFunction(() => { const t = document.querySelector('.working .wl')?.textContent || ''; return /Waiting for Claude|Thinking|Running|Writing|Editing|Reading|Working/.test(t) ? t : null; }, null, { timeout: 60_000 }).then((j) => j.jsonValue()).catch(() => '');
	check('working line names the phase Claude is in', /Waiting for Claude|Thinking|Running|Writing|Editing|Reading/.test(phase), phase);
	const clock = await page.locator('.working .wt').innerText().catch(() => '');
	check('working line carries the turn clock', /^\d+s$|^\d+m \d\ds$/.test(clock), clock);
	await page.waitForSelector('.group');
	const openWhileWorking = await page.waitForSelector('.group.open .steps', { timeout: 60_000 }).then(() => true).catch(() => false);
	check('steps show as they happen: the group is open while it runs', openWhileWorking);
	await shot('01b-working');
	await idle();
	// Haiku sometimes narrates between steps, which splits the work into several summary chips
	const sums = (await page.locator('.group .gsum').allInnerTexts()).join(' | ');
	check('tool work folded into summary lines', /dited|rote/.test(sums) && /an /.test(sums), sums.slice(0, 140));
	check('steps fold away once the turn is done', !(await page.locator('.group .steps').last().isVisible()));
	for (const chip of await page.locator('.group .gchip').all()) await chip.click();
	await page.locator('.step .shead', { hasText: 'Edited' }).first().click();
	check('edit opens as a readable diff', (await page.locator('.diff .a').count()) > 0 && (await page.locator('.diff .d').count()) > 0, await page.locator('.diff').first().innerText().then((t) => t.replace(/\n/g, ' | ').slice(0, 60)));
	await shot('02-steps-and-diff');

	// a write under ~/.claude/projects/<project>/memory/ is a memory, and says so (test/cleanup.mjs removes the folder)
	const sid = await page.evaluate(() => location.hash.split('/').pop());
	const cwd = (await (await fetch(`${BASE}/api/sessions/${sid}`)).json()).status.cwd;
	const memDir = path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
	await say(`Use the Write tool to create the file ${memDir}/e2e-note.md containing the single line "hello from the e2e test". Then reply with one word.`);
	await page.waitForSelector('.working'); // idle() would pass straight through before the turn is seen to start
	await idle();
	for (const chip of await page.locator('.group .gchip').all()) if ((await chip.getAttribute('aria-expanded')) !== 'true') await chip.click();
	const memLabels = await page.locator('.step .shead', { hasText: 'memory' }).allInnerTexts(); // Haiku may read the file first when a previous run left it
	check('a write under the memory folder reads as "Saved a memory"', memLabels.some((l) => /Saved a memory: e2e-note/.test(l)), memLabels.join(' | ') || (await page.locator('.group .gsum').last().innerText()));
	check('the summary line counts it as a memory, not a file', !/edited \d+ file|Wrote e2e-note/.test(await page.locator('.group .gsum').last().innerText()), await page.locator('.group .gsum').last().innerText());

	await say('Run exactly this and nothing else: docker volume rm proto-e2e-does-not-exist');
	await page.waitForSelector('.card.danger');
	check('danger card explains itself', /volumes/i.test(await page.locator('.card.danger .why').innerText()), await page.locator('.card.danger .why').innerText());
	check('header marks waiting for you', (await page.locator('#sub').getAttribute('data-state')) === 'requires_action');
	await shot('03-danger-card');
	await page.locator('.card.danger .btn', { hasText: 'Deny' }).click();
	await page.waitForSelector('.card.danger .done');
	await idle();
	check('deny recorded on the card', /denied/.test(await page.locator('.card.danger .done').innerText()));

	await say('Use the AskUserQuestion tool to ask me one question: which fruit I prefer, with options Apple, Banana, Cherry (give each a short description). Then reply "Noted: <fruit>".');
	await page.waitForSelector('.card .qopt');
	await shot('04-question-card');
	await page.locator('.card .qopt', { hasText: 'Banana' }).click();
	await page.locator('.card .btn.go').click();
	await idle();
	check('answer went back to Claude', /Noted: Banana/i.test(await page.locator('.prose').last().innerText()), await page.locator('.prose').last().innerText().then((t) => t.slice(0, 40)));
	// since 2026-10-23 an answered question folds into a chip (question → pick) that opens to the record; Haiku's wording of the question varies
	const qa = page.locator('.group.qdone', { hasText: /fruit/i });
	check('an answered question folds into a chip with the pick, nothing stray (no "null")', /→ Banana/.test(await qa.locator('.gchip').innerText()) && !/\bnull\b/.test(await qa.innerText()), (await qa.locator('.gchip').innerText().catch(() => '(no chip)')).replace(/\n/g, ' | '));
	await qa.locator('.gchip').click();
	check('the chip opens to the question as asked, with the pick marked', /✓ Banana/.test(await qa.locator('.qrecord').innerText()), (await qa.locator('.qrecord').innerText().catch(() => '')).replace(/\n/g, ' | ').slice(0, 120));

	await page.setInputFiles('#file', { name: 'shot.png', mimeType: 'image/png', buffer: png([40, 170, 70]) });
	await page.waitForSelector('#thumbs .thumb img');
	await say('What single color fills this image? One word.');
	await page.waitForSelector('.user .imgs img');
	await idle();
	check('screenshot attached and understood', /green/i.test(await page.locator('.prose').last().innerText()), await page.locator('.prose').last().innerText());

	// a PDF through the same + button (Sean, 2026-10-20)
	await page.setInputFiles('#file', { name: 'brief.pdf', mimeType: 'application/pdf', buffer: pdf(['Build notes', 'The secret word is PELICAN'], 2) });
	await page.waitForSelector('#thumbs .thumb.file');
	check('PDF shows as a chip in the composer, with its size', /brief\.pdf[\s\S]*KB/.test(await page.locator('#thumbs').innerText()), (await page.locator('#thumbs').innerText()).replace(/\n/g, ' '));
	check('the picker now accepts PDFs', /pdf/.test(await page.getAttribute('#file', 'accept')));
	await shot('04b-pdf-attached');
	await say('What is the secret word in the attached PDF? Reply with the word only.');
	await page.waitForSelector('.user .fchip');
	const fchip = page.locator('.user .fchip').last();
	check('sent PDF shows as a chip that opens the upload', /^\/uploads\/.+-brief\.pdf$/.test(await fchip.getAttribute('href')) && /brief\.pdf[\s\S]*2 pages/.test(await fchip.innerText()), (await fchip.innerText()).replace(/\n/g, ' '));
	check('composer is empty again', (await page.locator('#thumbs .thumb').count()) === 0);
	await idle();
	check('PDF read and understood', /pelican/i.test(await page.locator('.prose').last().innerText()), await page.locator('.prose').last().innerText());

	await say('Run `timeout 6 tail -f /dev/null; echo slow-done` and then reply "slow turn finished".');
	await page.waitForSelector('.working');
	check('Stop is offered while working', await page.locator('.working .stop').isVisible() && (await page.locator('#send').getAttribute('data-mode')) === 'stop');
	await page.fill('#input', 'Reply with exactly: queued-ok');
	// (no Queue button any more, Ben 2026-11-18: one Send, which goes into the running turn)
	check('one button while Claude works: Send now, no Queue', (await page.locator('#queue-btn').count()) === 0 && (await page.locator('#send').getAttribute('aria-label')) === 'Send now');
	await shot('05-working-send');
	await page.click('#send');
	await page.waitForFunction(() => [...document.querySelectorAll('.prose')].some((p) => /queued-ok/.test(p.textContent)), null, { timeout: 120_000 });
	await idle();

	const before = await page.locator('#log > *').count();
	await page.reload();
	await page.waitForSelector('.user .bubble');
	await page.waitForTimeout(600);
	const after = await page.locator('#log > *').count();
	check('reload rebuilds the same conversation', after === before, `${before} → ${after} blocks`);
	check('title came from Claude Code', !/New chat/.test(await page.locator('#title').innerText()), await page.locator('#title').innerText());

	await page.click('#menu');
	await page.waitForSelector('#app.drawer-open .srow');
	await shot('06-drawer');
	const row = page.locator('.srow').first();
	check('row shows project, context and model', /Scratch/.test(await row.innerText()) && /% context/.test(await row.innerText()), (await row.innerText()).replace(/\n/g, ' · ').slice(0, 90));
	// Sean, 2026-09-30: with a project chip selected, "New chat" skips the picker and starts in that project ("All" still asks,
	// as the top of this run shows). Chips need sessions in two projects: the instance runs with PROJECTS_DIR=$D/projects, which
	// holds a folder "alpha" (see CLAUDE.md); a session created there (never spoken to) is enough to make the chips appear.
	const here = await page.evaluate(() => location.hash);
	await page.evaluate(async () => { const ps = (await (await fetch('/api/projects')).json()).projects; const alpha = ps.find((p) => p.name === 'alpha'); await fetch('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: alpha.path }) }); });
	await page.waitForSelector('#chips .chip-f', { timeout: 15_000 });
	await page.locator('#chips .chip-f', { hasText: /^Scratch$/ }).click();
	check('tapping a project chip filters the list to it', (await page.locator('.srow .tag').allInnerTexts()).every((t) => t === 'Scratch'), (await page.locator('.srow .tag').allInnerTexts()).join(','));
	await page.click('#new'); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n');
	await page.waitForFunction((h) => location.hash.startsWith('#/s/') && location.hash !== h, here);
	await page.waitForSelector('.welcome');
	check('with a project chip selected, New chat goes straight into it, no picker', (await page.locator('#sheet').isHidden()) && /New chat in Scratch/.test(await page.locator('.welcome').innerText()), (await page.locator('.welcome').innerText()).slice(0, 40));
	await page.evaluate((h) => { location.hash = h; }, here);
	await page.waitForSelector('.user .bubble');
	await page.click('#menu');
	await page.waitForSelector('#app.drawer-open .srow');
	await page.locator('#chips .chip-f', { hasText: /^All$/ }).click(); // back to "All" so the rest of the run sees every session
	await page.locator('#scrim').click({ position: { x: 370, y: 400 } });

	await page.click('#titlebox');
	await page.waitForSelector('#sheet:not([hidden])');
	await shot('07-settings-sheet');
	// Sean asked for Model above the permission list on 2026-09-24; the headings are in that order.
	// the stylesheet uppercases these, so compare on lowercase, not on the source spelling
	const headings = (await page.locator('#sheet h3').allInnerTexts()).map((t) => t.trim().toLowerCase());
	check('Model sits above the permission list, which is named Claude permission level', headings.includes('model') && headings.includes('claude permission level') && headings.indexOf('model') < headings.indexOf('claude permission level'), headings.join(' → '));
	check('settings sheet has modes and models', (await page.locator('#sheet .opt b', { hasText: 'Plan mode' }).count()) === 1 && (await page.locator('#sheet .opt').count()) >= 8);
	// The page was reloaded above, so the list must survive a fresh connection (it used to fall back to four bare names).
	const modelRows = page.locator('#sheet [data-group=model] .opt');
	const modelNames = await modelRows.locator('b').allInnerTexts();
	check('model rows are the ones Claude Code lists, with names and descriptions', modelNames.some((n) => /^Default/.test(n)) && modelNames.some((n) => /Sonnet/.test(n)) && /Sonnet 5/.test(await modelRows.filter({ hasText: 'Sonnet' }).first().innerText()), modelNames.join(' | '));
	const olderLabel = await page.locator('#sheet [data-group=model] .older-models').count();
	const haikuAt = modelNames.findIndex((n) => /^Haiku/.test(n));
	check('models listed after Haiku sit under an "Older models" divider', haikuAt < 0 || haikuAt === modelNames.length - 1 ? olderLabel === 0 : olderLabel === 1, `${modelNames.length} rows, divider ×${olderLabel}`);
	// since 2026-10-23 nothing is pinned unless Sean picks it: with no pick the Default row is marked, whatever the session runs (Haiku here, named in the composer)
	check('with nothing picked the Default row is marked, and the composer still names the model in use', /^Default/.test(await page.locator('#sheet [data-group=model] .opt.on').innerText().catch(() => '')) && /Haiku/.test(await page.locator('#meta').innerText()), `${await page.locator('#sheet [data-group=model] .opt.on').innerText().catch(() => 'none')} / ${await page.locator('#meta').innerText()}`);
	await modelRows.filter({ hasText: 'Sonnet' }).first().click();
	await page.waitForFunction(() => /Sonnet 5/.test(document.getElementById('meta').textContent));
	check('picking a model shows its real name in the composer meta', true, await page.locator('#meta').innerText());
	await page.waitForTimeout(800); // the CLI echoes the switch as a user message; that must not read as a turn starting
	check('switching the model leaves the session ready, not working', !/working/.test(await page.locator('#sub').innerText()), await page.locator('#sub').innerText());
	await page.click('#titlebox'); await page.waitForSelector('#sheet:not([hidden])');
	check('the picked row is marked after the switch', /Sonnet/.test(await page.locator('#sheet [data-group=model] .opt.on').innerText().catch(() => '')));
	await page.locator('#sheet [data-group=model] .opt').filter({ hasText: 'Haiku' }).click(); // back to the cheap one for the rest of the run
	await page.waitForFunction(() => /Haiku 4\.5/.test(document.getElementById('meta').textContent));
	await page.click('#titlebox'); await page.waitForSelector('#sheet:not([hidden])');
	await page.locator('#sheet .opt', { hasText: 'Plan mode' }).click();
	await page.waitForFunction(() => /plan mode/.test(document.getElementById('meta').textContent));
	check('switching permission mode on a live session', true, await page.locator('#meta').innerText());
	await page.click('#titlebox'); await page.locator('#sheet .opt', { hasText: 'Run freely' }).click();
	await page.waitForFunction(() => /runs freely/.test(document.getElementById('meta').textContent));

	// swipe down to dismiss (Sean, 2026-10-13: the grab handle promised it; only ✕ worked)
	await page.click('#titlebox'); await page.waitForSelector('#sheet:not([hidden]) .opt'); await page.waitForTimeout(100);
	let sst = await sheetState(); const sheetTop = sst.top;
	check('the session sheet scrolls here (the scrolled-sheet check below needs that)', sst.scrollable, JSON.stringify(sst));
	await swipe(195, sheetTop + 30, sheetTop + 70); await page.waitForTimeout(350); sst = await sheetState();
	check('a short drag down snaps the sheet back', !sst.hidden && sst.transform === '', JSON.stringify(sst));
	await swipe(195, sheetTop + 300, sheetTop + 100); await page.waitForTimeout(300); sst = await sheetState();
	check('a swipe up scrolls the sheet, never dismisses it', !sst.hidden && sst.transform === '' && sst.scrollTop > 0, JSON.stringify(sst));
	await swipe(195, sheetTop + 300, sheetTop + 500); await page.waitForTimeout(400); sst = await sheetState();
	check('a swipe down on a scrolled sheet scrolls it instead of dismissing', !sst.hidden && sst.transform === '', JSON.stringify(sst));
	await page.evaluate(() => { document.getElementById('sheet').scrollTop = 0; }); await page.waitForTimeout(50);
	await swipe(195, sheetTop + 30, sheetTop + 250); await page.waitForTimeout(400); sst = await sheetState();
	check('a long drag down from the top dismisses the sheet', sst.hidden && (await page.locator('#sheet-scrim').isHidden()) && !(await page.evaluate(() => document.getElementById('app').inert)), JSON.stringify(sst));
	await page.click('#titlebox'); await page.waitForSelector('#sheet:not([hidden]) .opt'); await page.waitForTimeout(100);
	await swipe(195, sheetTop + 40, sheetTop + 100, 3, 8); await page.waitForTimeout(400); sst = await sheetState();
	check('a quick flick dismisses too', sst.hidden, JSON.stringify(sst));
	await page.click('#titlebox'); await page.waitForSelector('#sheet:not([hidden]) .opt'); sst = await sheetState();
	check('a reopened sheet carries nothing over from the swipe', !sst.hidden && sst.transform === '', JSON.stringify(sst));
	await page.locator('#sheet .opt', { hasText: 'Plan mode' }).tap(); await page.waitForFunction(() => /plan mode/.test(document.getElementById('meta').textContent));
	check('a tap on a row is still a tap (picked Plan mode)', (await sheetState()).hidden);
	await page.click('#titlebox'); await page.locator('#sheet .opt', { hasText: 'Run freely' }).click();
	await page.waitForFunction(() => /runs freely/.test(document.getElementById('meta').textContent));

	// rewind: tap my own message, go back to it
	const bubbles = await page.locator('.user .bubble').count();
	await page.locator('.user .bubble').nth(bubbles - 2).click();
	await page.locator('#sheet .opt', { hasText: 'Rewind to here' }).first().click();
	await page.waitForFunction((n) => document.querySelectorAll('.user .bubble').length < n, bubbles, { timeout: 20_000 });
	check('rewind drops the later messages and refills the box', (await page.locator('.user .bubble').count()) === bubbles - 2 && (await page.inputValue('#input')).length > 5, `${bubbles} → ${await page.locator('.user .bubble').count()} of my messages`);
	await page.fill('#input', 'Reply with exactly: after-rewind. Then on a new line say which fruit I told you I prefer, or "unknown".');
	await page.click('#send');
	await page.waitForFunction(() => [...document.querySelectorAll('.prose')].some((p) => /after-rewind/.test(p.textContent)), null, { timeout: 120_000 });
	await idle();
	check('conversation continues from the rewind point with earlier memory', /banana/i.test(await page.locator('.prose').last().innerText()), (await page.locator('.prose').last().innerText()).replace(/\n/g, ' '));

	// Settings → Usage (Sean, 2026-10-04): the plan's limits as Claude Code's /usage reports them. This instance runs on the real login.
	await page.click('#menu'); await page.click('#open-settings');
	await page.locator('#claude-usage .use').first().waitFor({ timeout: 30_000 });
	const use = await page.locator('#claude-usage .use').allInnerTexts();
	check('Settings shows usage: the session and the week, each with a percentage and a reset time', use.length >= 2 && /^Current session/.test(use[0]) && use.every((t) => /\b\d{1,3}% used/.test(t) && /Resets .+ at \d/.test(t)), use.map((t) => t.replace(/\n/g, ' · ')).join(' | '));
	await page.locator('#claude-usage').scrollIntoViewIfNeeded(); await shot('07b-settings-usage');
	await page.keyboard.press('Escape');

	await ctx.close();
	const dark = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
	const p2 = await dark.newPage(); await p2.goto(page.url()); await p2.waitForSelector('.user .bubble'); await p2.waitForTimeout(500);
	await p2.screenshot({ path: path.join(SHOTS, '08-dark.png') });
	const wide = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
	const p3 = await wide.newPage(); await p3.goto(page.url()); await p3.waitForSelector('.user .bubble'); await p3.waitForTimeout(500);
	check('desktop shows the drawer as a sidebar', await p3.locator('#drawer .srow').first().isVisible());
	await p3.screenshot({ path: path.join(SHOTS, '09-desktop.png') });
} catch (err) { failed++; console.log(`${ms()} FAIL ${err.message.split('\n')[0]}`); await shot('zz-failure').catch(() => {}); }

check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
