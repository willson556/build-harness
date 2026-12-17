// What's new (js/whats-new.js, lib/release-notes.mjs; docs/features/release-notes.md), on a THROWAWAY instance: with a page open,
// a deploy drop file is ingested; the toast "Updated · 1 new thing" appears with a "What's new" button, the button opens #/whats-new,
// the list shows the note under Voice, Voice is a filter chip, a tap opens the note's detail, and the unseen count (Settings row, the
// server's /unseen) is 0 after the page was opened. Usage: node app/test/e2e-whats-new.mjs (starts and stops its own instance; a smoke check)
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-whats-new.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
const req = async (m, p, b) => (await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: b && JSON.stringify(b) })).json().catch(() => ({}));
let browser;
try {
	browser = await launch();
	const page = await (await ctx(browser, 'phone')).newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(base + '/#/'); await page.waitForSelector('#sessions', { state: 'attached' }); await sleep(1500);
	check('no toast before anything is ingested', await page.$eval('#toast', (t) => t.hidden));
	const now = Date.now(), sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
	const inbox = `${D}/data/release-notes/inbox`; mkdirSync(inbox, { recursive: true });
	writeFileSync(`${inbox}/t.tmp`, JSON.stringify({ kind: 'deploy', at: now, to: sha, commits: [{ sha, at: now, subject: 'voice: wait 2 s', notes: [{ text: 'Conversation mode waits 2 seconds.', area: 'Voice', fixed: false }], none: false }] }));
	renameSync(`${inbox}/t.tmp`, `${inbox}/t.json`);
	const ing = await req('POST', '/api/release-notes/ingest'); check('the server ingested the drop file', ing.added === 1, JSON.stringify(ing));
	await page.waitForFunction(() => { const t = document.getElementById('toast'); return t && !t.hidden && /Updated/.test(t.innerText); }, null, { timeout: 25000 }).catch(() => {});
	const tt = await page.$eval('#toast', (t) => ({ hidden: t.hidden, text: t.innerText }));
	check('the toast appears with the count and the first note', !tt.hidden && /Updated · 1 new thing/.test(tt.text) && /Conversation mode waits 2 seconds/.test(tt.text), tt.text.replace(/\n/g, ' | '));
	await page.click('#toast button'); await sleep(800);
	check('its button opens #/whats-new', await page.evaluate(() => location.hash) === '#/whats-new');
	await page.waitForSelector('#wn-list .wn-note', { timeout: 8000 }).catch(() => {});
	const txt = await page.$eval('#wnview', (v) => v.innerText);
	check('the page lists the note under Voice', /Voice/.test(txt) && /Conversation mode waits 2 seconds\./.test(txt) && /Today/.test(txt), txt.replace(/\n/g, ' | ').slice(0, 160));
	check('the entry carries the unseen bar', Boolean(await page.$('.wn-entry.unseen')));
	await page.click('#wn-chips button:has-text("Voice")'); await sleep(200);
	check('the Voice chip keeps the note', Boolean(await page.$('.wn-note')));
	await page.click('#wn-chips button:has-text("Fixed")'); await sleep(200);
	check('the Fixed chip hides it', !(await page.$('.wn-note')));
	await page.click('#wn-chips button:has-text("All")'); await sleep(200);
	await page.click('.wn-note'); await sleep(200);
	check('a tap opens the note’s detail', /voice: wait 2 s/.test(await page.$eval('.wn-more', (e) => e.innerText)));
	await sleep(500);
	const u = await req('GET', '/api/release-notes/unseen'); check('opening the page marked everything seen', u.count === 0, JSON.stringify(u));
	await page.keyboard.press('Escape'); await sleep(400);
	check('Esc goes back to the chat list view', (await page.evaluate(() => location.hash)) !== '#/whats-new');
	await page.goto(base + '/#/'); await sleep(2500);
	check('no second toast after a reload (seen)', await page.$eval('#toast', (t) => t.hidden));
	// paging: 34 more entries (older days) make the list longer than one page of 30; "Show older" brings the rest, each once
	const old = Array.from({ length: 34 }, (_, i) => { const s = (0x1000 + i).toString(16).padStart(40, 'd'); const at = now - (i + 2) * 86400_000; return { kind: 'deploy', at, to: s, commits: [{ sha: s, at, subject: `old ${i}`, notes: [{ text: `Older change ${i}.`, area: 'Files', fixed: false }], none: false }] }; });
	writeFileSync(`${inbox}/o.tmp`, JSON.stringify({ entries: old })); renameSync(`${inbox}/o.tmp`, `${inbox}/o.json`);
	await req('POST', '/api/release-notes/ingest');
	await page.evaluate(() => { location.hash = '#/whats-new'; }); await page.waitForSelector('.wn-entry'); await sleep(300);
	const first = await page.$$eval('.wn-entry', (l) => l.length);
	check('the first page holds 30 entries and offers Show older', first === 30 && Boolean(await page.$('.wn-older button')), `entries ${first}`);
	await page.click('.wn-older button'); await page.waitForFunction(() => document.querySelectorAll('.wn-entry').length > 30, null, { timeout: 5000 }).catch(() => {});
	const all = await page.$$eval('.wn-entry', (l) => l.length), ids = await page.$$eval('.wn-note', (l) => l.map((n) => n.innerText));
	check('Show older brings the rest, none twice, and goes away', all === 35 && new Set(ids).size === ids.length && !(await page.$('.wn-older button')), `entries ${all}, notes ${ids.length}`);
	check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) { check('ran to the end', false, e.stack || e.message); }
finally { await browser?.close().catch(() => {}); if (own) try { execFileSync('bash', [INST, 'stop', D]); } catch {} }
summary();
