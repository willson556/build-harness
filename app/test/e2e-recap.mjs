// The weekly recap (lib/recap.mjs, routes/recap.mjs, js/memory-recap.js), end to end on a THROWAWAY instance it starts itself:
// POST a recap from this box (a local caller), see the band on #/projects on desktop and phone, expand it (per profile, waiting
// links), the Older fold, and the push's click URL (/?recap=<week>#/projects) opening that week expanded. No page errors.
//   node app/test/e2e-recap.mjs [outdir]
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor } from './lib/browser.mjs';

const OUT = process.argv[2] || '/tmp/e2e-recap';
const HERE = import.meta.dirname;
await fs.mkdir(OUT, { recursive: true });
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-recaptest-'));
await fs.mkdir(path.join(F, 'p', 'projects'), { recursive: true });
const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', `ACCOUNTS=personal:${path.join(F, 'p')}`, `PROJECTS_DIR=${F}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
if (!vars.BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); process.exitCode = 1; }
const BASE = vars.BASE, errs = [];
const post = (b) => fetch(BASE + '/api/recap', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
const browser = BASE ? await launch() : null;
try {
	if (BASE) {
		const prof = { name: 'personal', chats: '- Fixed the **sidebar** drift\n- Wrote the recap', learned: '- A rule about *tests*', counts: { sessions: 12, projects: 3, notesChanged: 4, corrections: 2, skills: 1, auditReverts: 0 } };
		let r = await post({ week: '2026-11-24', headline: 'The older week', profiles: [prof], push: false });
		check('post (local caller) 200', r.status === 200); const old = await r.json(); check('answer has ok, week, waiting, pushed', old.ok && old.week === '2026-11-24' && old.waiting && old.pushed === false, JSON.stringify(old));
		r = await post({ week: '2026-12-01', headline: 'A big week: 12 chats, 4 notes tidied', profiles: [prof, { ...prof, name: 'work', chats: '- Work thing' }] });
		const j = await r.json(); check('second post pushes through the (gated) router without failing', r.status === 200 && j.ok, JSON.stringify(j));
		check('bad post is a 400', (await post({ week: 'nope' })).status === 400);
		const stored = JSON.parse(await fs.readFile(path.join(vars.D, 'data', 'recaps', '2026-12-01.json'), 'utf8'));
		check('stored under DATA_DIR/recaps', stored.week === '2026-12-01' && stored.profiles.length === 2 && 'waiting' in stored);
		check('list newest first', JSON.stringify((await (await fetch(BASE + '/api/recaps')).json()).list.map((x) => x.week)) === '["2026-12-01","2026-11-24"]');

		const page = await (await ctx(browser, 'desktop')).newPage();
		page.on('pageerror', (e) => errs.push(`desktop: ${e.message}`));
		await page.goto(BASE + '/#/projects'); await page.waitForSelector('#mm-recap', { timeout: 15000 });
		const txt = await page.locator('#mm-recap').textContent();
		check('band: week, headline, waiting line', /Weekly recap/.test(txt) && /A big week/.test(txt) && /Nothing waiting on you|Waiting on you/.test(txt), txt.slice(0, 120));
		check('band is above the project list', await page.evaluate(() => { const b = document.getElementById('mm-recap'), g = [...document.querySelectorAll('#mm-body .jb-group')]; return g[0] === b; }));
		check('collapsed: no profile body', await page.locator('.mm-rc-body').count() === 0);
		await page.screenshot({ path: `${OUT}/desktop-band.png` });
		await page.locator('.mm-rc-h').click(); await page.waitForSelector('.mm-rc-body');
		check('expanded: both profiles, chats and learned', (await page.locator('.mm-rc-prof .acctag').allTextContents()).map((s) => s.trim().toLowerCase()).join() === 'personal,work' && /sidebar/.test(await page.locator('.mm-rc-body').textContent()) && await page.locator('.mm-rc-body strong').count() >= 1 && /Learned/.test(await page.locator('.mm-rc-body').textContent()));
		check('expanded: counts line', /12 chats/.test(await page.locator('.mm-rc-body').textContent()));
		check('expanded: Waiting on you block', await page.locator('.mm-rc-wait h4').count() === 1);
		await page.screenshot({ path: `${OUT}/desktop-open.png` });
		await page.locator('.mm-rc-older summary').click(); await page.locator('.mm-rc-old').click();
		await waitFor(async () => (await page.locator('#mm-recap').getAttribute('data-week')) === '2026-11-24');
		check('Older recaps: an older week opens', /The older week/.test(await page.locator('#mm-recap').textContent()));
		await page.close();

		// the push's click URL: /?recap=<week>#/projects opens that week expanded, and the query leaves the address
		const click = `${BASE}/?recap=2026-11-24#/projects`;
		const p2 = await (await ctx(browser, 'desktop')).newPage(); p2.on('pageerror', (e) => errs.push(`click: ${e.message}`));
		await p2.goto(click); await p2.waitForSelector('.mm-rc-body', { timeout: 15000 });
		check('click URL: that week, expanded', (await p2.locator('#mm-recap').getAttribute('data-week')) === '2026-11-24');
		check('click URL: query dropped, still on #/projects', !/recap=/.test(p2.url()) && /#\/projects$/.test(p2.url()), p2.url());
		await p2.close();

		const ph = await (await ctx(browser, 'phone')).newPage(); ph.on('pageerror', (e) => errs.push(`phone: ${e.message}`));
		await ph.goto(BASE + '/#/projects'); await ph.waitForSelector('#mm-recap', { timeout: 15000 });
		check('phone: band fits the screen', await ph.evaluate(() => { const b = document.getElementById('mm-recap').getBoundingClientRect(); return b.width > 200 && b.right <= innerWidth + 1; }));
		await ph.screenshot({ path: `${OUT}/phone-band.png` });
		await ph.locator('.mm-rc-h').click(); await ph.waitForSelector('.mm-rc-body');
		check('phone: no sideways scroll when open', await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
		await ph.screenshot({ path: `${OUT}/phone-open.png`, fullPage: false });
		await ph.close();
	}
} catch (e) { check('ran without throwing', false, e.stack); }
finally {
	check('no page errors', !errs.length, errs.join(' | '));
	await browser?.close();
	if (vars.D) spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D]);
	await fs.rm(F, { recursive: true, force: true });
}
summary();
