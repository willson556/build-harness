// Stubbed-page check of the sidebar's status chip (Ben, 2026-11-30: "a button to filter by unread/waiting or active with a counter ...
// preserve height utilization ... don't need the jobs button"; he picked one toggle showing both counts): no server.
// node test/status-chip-stub.mjs
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const id = (n) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = Date.now(), H = 3600e3;
const mk = (n, o = {}) => ({ id: id(n), cwd: '/tmp/smoke', account: 'personal', project: 'alpha', title: `Chat ${n}`, last: now - n * H, createdAt: now - 99 * H, state: 'asleep', bg: 0, asks: 0, queued: 0, unread: false, pinned: false, ...o });
const rows = () => {
	const r = [mk(1, { pinned: true, pinOrder: 0, title: 'Pinned quiet' }), mk(2, { pinned: true, pinOrder: 1, title: 'Pinned unread', unread: true })];
	for (let n = 3; n <= 20; n++) r.push(mk(n));
	const by = (n, o) => Object.assign(r.find((x) => x.id === id(n)), o);
	by(3, { state: 'running', title: 'Working' });
	by(4, { state: 'requires_action', title: 'Waiting' });
	by(5, { asks: 1, title: 'Asking' });
	by(6, { unread: true, state: 'running', title: 'Working unread' }); // the spinner shows on its row: it counts as working
	by(7, { bg: 2, title: 'Background', account: 'work', project: 'beta' });
	by(8, { unread: true, title: 'Work unread', account: 'work', project: 'beta' });
	by(9, { project: 'Scratch', state: 'running', title: 'Scratch working' }); // hidden by hideScratch, but shown by the filter
	by(10, { job: 'memory-dream', state: 'running', title: 'Job working' }); // a hidden job run: not counted, not shown
	by(11, { job: 'memory-dream', unread: true, title: 'Job unread' }); // a kept job run (unread): counted, shown
	by(12, { project: 'Scratch', title: 'Scratch quiet' });
	return r;
};

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const list = rows();
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); localStorage.setItem('hideScratch', '1'); localStorage.removeItem('showJobs'); } catch {} });
		const perId = {};
		for (let n = 0; n <= 20; n++) { const sid = id(n); perId['/api/sessions/' + sid] = { status: { id: sid, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'm', chosen: null, mode: 'default', context: null, title: 'Chat', account: 'personal' } }; perId['/api/sessions/' + sid + '/older'] = { events: [], older: 0 }; perId['/api/sessions/' + sid + '/seen'] = {}; }
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': (r) => ({ sessions: r.url.searchParams.get('scope') === 'archive' ? [mk(40, { archivedRow: true, title: 'Old' })] : list, archived: 1 }),
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
				'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null }, 'GET /api/prefs': { hideScratch: true }, 'GET /api/pulse': { chats: [{ id: id(3), working: true, think: true, cpu: 40, ram: 3e8, subs: 0, prog: 0.4, health: { s: 'ok' }, calls: [], files: [] }] }, // the Working chat's living mark
				'POST /api/previews': (r) => ({ previews: Object.fromEntries(JSON.parse(r.body).ids.map((i) => [i, 'preview'])) }),
				'POST /api/search': (r) => { const q = JSON.parse(r.body).q.toLowerCase(), m = list.filter((x) => x.title.toLowerCase().includes(q)); return { rows: m, total: m.length }; },
				...perId,
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [/\/api\/sessions\/[^/]+\/events/]: [] },
		});
		await page.goto(stub.url('#/'));
		await page.waitForSelector('#sessions .srow'); await sleep(400);
		const names = () => page.evaluate(() => [...document.querySelectorAll('#sessions .srow .name')].map((x) => x.textContent));
		const chip = () => page.evaluate(() => { const _w = [...document.querySelectorAll('#chips-acct .chip-f')].map((c) => Math.round(c.getBoundingClientRect().width));  const c = document.querySelector('#chips-acct .stchip'); if (!c) return null; const r = c.getBoundingClientRect(), box = c.parentElement.getBoundingClientRect(); return { on: c.classList.contains('on'), pressed: c.getAttribute('aria-pressed'), nums: [...c.querySelectorAll('.stn')].map((x) => x.textContent), inside: r.right <= box.right + 0.5, widths: _w, boxW: Math.round(box.width), rows: [...document.querySelectorAll('.chips:not([hidden])')].length }; });
		const proj = () => page.evaluate(() => { const b = document.getElementById('projbtn'); return { hidden: b.hidden, row: !document.getElementById('chips').hidden, exp: b.getAttribute('aria-expanded'), on: b.classList.contains('on'), name: b.querySelector('.projname').textContent }; });
		check(`${kind}: no Jobs chip any more`, !(await page.$('.jobchip')));
		let c = await chip();
		check(`${kind}: the status chip ends the account row`, c && await page.evaluate(() => document.querySelector('#chips-acct').lastElementChild.classList.contains('stchip')));
		// unread/waiting: Pinned unread, Waiting, Asking, Work unread, Job unread = 5; working: Working, Working unread, Background, Scratch working = 4
		check(`${kind}: counts 5 needing him, 4 working`, JSON.stringify(c.nums) === '["5","4"]', JSON.stringify(c));
		const wk = await page.evaluate(() => { const i = getComputedStyle(document.querySelector('#chips-acct .stchip .active i')); return { bg: i.backgroundImage, t: i.borderTopColor, r: i.borderRightColor, b: i.borderBottomColor, w: i.borderTopWidth, br: i.borderRadius }; });
		check(`${kind}: the working count's icon is a partly drawn orange ring (not a pie)`, wk.bg === 'none' && wk.t === 'rgb(242, 166, 64)' && wk.r === 'rgb(242, 166, 64)' && /^(rgba\(242, 166, 64, 0\.3\)|color\(srgb [^)]* \/ 0\.3\))$/.test(wk.b) && wk.w === '2px' && wk.br === '50%', JSON.stringify(wk));
		if (process.env.SHOT) await page.locator('#chips-acct .stchip').screenshot({ path: `${process.env.SHOT}-chip-${kind}.png` });
		const sizes = await page.evaluate(() => { const r = (el, ps) => { const c = getComputedStyle(el, ps); return [c.width, c.height]; }; const i = document.querySelector('#chips-acct .stchip .active i'); return { attn: r(document.querySelector('#chips-acct .stchip .attn i')), active: r(i), acct: r(document.querySelector('#chips-acct .acctchip'), '::before'), stroke: getComputedStyle(i).borderTopWidth }; });
		check(`${kind}: unread dot, working ring and account dots are all 8 px; the ring's stroke is 2 px`, ['attn', 'active', 'acct'].every((k) => sizes[k][0] === '8px' && sizes[k][1] === '8px') && sizes.stroke === '2px', JSON.stringify(sizes));
		check(`${kind}: the chip fits the row (no scrolling off the edge)`, c.inside, JSON.stringify(c));
		check(`${kind}: one chip row: the folder row starts shut`, c.rows === 1, JSON.stringify(c));
		let pj = await proj();
		check(`${kind}: the folder button shows, shut, no name`, !pj.hidden && !pj.row && pj.exp === 'false' && !pj.on && pj.name === '', JSON.stringify(pj));
		const all = await names();
		check(`${kind}: off, the list is the normal one`, all.includes('Chat 13') && !all.includes('Scratch working') && !all.includes('Job working'), all.join(','));
		await page.locator('#chips-acct .stchip').click(); await sleep(300);
		c = await chip(); const live = await names();
		check(`${kind}: on, the chip is pressed`, c.on && c.pressed === 'true');
		const want = ['Pinned unread', 'Working', 'Waiting', 'Asking', 'Working unread', 'Background', 'Work unread', 'Scratch working', 'Job unread'];
		check(`${kind}: on, only unread/waiting/working chats, pinned first`, JSON.stringify(live) === JSON.stringify(want), live.join(','));
		check(`${kind}: on, no Archived or Scheduled fold`, await page.evaluate(() => !document.querySelector('.archfold, .jobfold')));
		// the account chip narrows it, and the counts follow
		await page.locator('#chips-acct .acct-work').click(); await sleep(300);
		c = await chip();
		check(`${kind}: work only: counts 1 and 1, rows follow`, JSON.stringify(c.nums) === '["1","1"]' && JSON.stringify(await names()) === '["Background","Work unread"]', JSON.stringify(c) + (await names()).join(','));
		await page.locator('#chips-acct .chip-f').first().click(); await sleep(200);
		c = await chip();
		check(`${kind}: All also turns the status filter off, and is the lit chip`, !c.on && await page.evaluate(() => { const on = [...document.querySelectorAll('#chips-acct .chip-f.on')]; return on.length === 1 && on[0].textContent === 'All'; }) && (await names()).includes('Chat 14'), JSON.stringify(c));
		await page.locator('#chips-acct .stchip').click(); await sleep(300);
		check(`${kind}: with only the status filter on, All is not lit and the row keeps one Tab stop`, await page.evaluate(() => !document.querySelector('#chips-acct .chip-f.on:not(.stchip)') && document.querySelectorAll('#chips-acct .chip-f[tabindex="0"]').length === 1));
		await page.locator('#chips-acct .chip-f').first().click(); await sleep(200);
		// a count changes while the keyboard is on the (off) status chip: it is rebuilt with new text and keeps the focus; 1/20 vs 12/0 style collisions are told apart
		await page.locator('#chips-acct .stchip').focus();
		list.find((x) => x.id === id(13)).state = 'running';
		await stub.push('/api/feed', { t: 'changed' }); await sleep(900);
		c = await chip();
		check(`${kind}: a feed change updates the count (5, 5)`, JSON.stringify(c.nums) === '["5","5"]', JSON.stringify(c));
		check(`${kind}: and the focus stays on the status chip`, await page.evaluate(() => document.activeElement?.classList.contains('stchip')));
		list.find((x) => x.id === id(13)).state = 'asleep'; await stub.push('/api/feed', { t: 'changed' }); await sleep(900);
		// the open chat stays listed under the filter (opening an unread chat marks it read), and is not counted
		await page.locator('#chips-acct .stchip').click(); await sleep(300);
		await page.evaluate((sid) => { location.hash = '#/s/' + sid; }, id(14)); await sleep(700);
		if (kind === 'phone') { await page.locator('#menu').click(); await sleep(500); }
		check(`${kind}: the open (quiet) chat stays in the filtered list`, (await names()).includes('Chat 14'), (await names()).join(','));
		check(`${kind}: and is not counted`, JSON.stringify((await chip()).nums) === '["5","4"]', JSON.stringify(await chip()));
		await page.locator('#chips-acct .stchip').click(); await sleep(300);
		// Esc in the open folder row shuts it and returns to the button
		if (kind === 'desktop') {
			await page.locator('#projbtn').focus(); await page.keyboard.press('Enter'); await sleep(250); await page.keyboard.press('Escape'); await sleep(250);
			check('desktop: Esc shuts the folder row, focus on the button', (await page.evaluate(() => document.getElementById('chips').hidden && document.activeElement?.id === 'projbtn')));
		}
		// searching dims the folder button
		await page.fill('#sq', 'Chat'); await sleep(400);
		check(`${kind}: the folder button is dimmed while searching`, await page.evaluate(() => getComputedStyle(document.getElementById('projbtn')).pointerEvents === 'none'));
		await page.fill('#sq', ''); await sleep(300);
		// search still sees every conversation
		await page.fill('#sq', 'Chat 1'); await sleep(500);
		check(`${kind}: search ignores the filter`, (await names()).some((n) => /^Chat 1\d?$/.test(n) && n !== 'Chat 13'), (await names()).join(','));
		await page.fill('#sq', ''); await sleep(300);
		// the folder drop-down: opens the row, a pick shuts it and names the folder on the button, the filter applies
		await page.locator('#projbtn').click(); await sleep(250); pj = await proj();
		check(`${kind}: the folder button opens the row`, pj.row && pj.exp === 'true', JSON.stringify(pj));
		await page.locator('#chips .chip-f', { hasText: 'beta' }).click(); await sleep(300); pj = await proj();
		check(`${kind}: a pick shuts it, the button names the folder, lit`, !pj.row && pj.on && pj.name === 'beta', JSON.stringify(pj));
		check(`${kind}: the list is that folder (live filter still on)`, JSON.stringify(await names()) === '["Background","Work unread"]', (await names()).join(','));
		await page.locator('#projbtn').click(); await sleep(250);
		await page.locator('#chips .chip-f', { hasText: 'All' }).click(); await sleep(300); pj = await proj();
		check(`${kind}: All clears it`, !pj.row && !pj.on && pj.name === '', JSON.stringify(pj));
		// ⌃] / ⌃⇧] cycle the profile chips (Ben, 2026-12-03): All → personal → work → All, Shift backward; a toast says which; tooltips name it; not in a terminal
		const acctOn = () => page.evaluate(() => document.querySelector('#chips-acct .chip-f.on:not(.stchip)')?.textContent || '(none)');
		check(`${kind}: the profile chips' tooltips name ⌃] and ⌃⇧]`, await page.evaluate(() => [...document.querySelectorAll('#chips-acct .chip-f:not(.stchip)')].every((c) => /(⌃|Ctrl\+)\] next profile, (⌃⇧|Ctrl\+Shift\+)\] previous$/.test(c.title))));
		const seq = [];
		for (let i = 0; i < 3; i++) { await page.keyboard.press('Control+BracketRight'); await sleep(250); seq.push(await acctOn()); }
		check(`${kind}: ⌃] cycles All → personal → work → All`, JSON.stringify(seq) === '["personal","work","All"]', JSON.stringify(seq));
		await page.keyboard.press('Control+Shift+BracketRight'); await sleep(250); const back = await acctOn();
		check(`${kind}: ⌃⇧] goes back (All → work)`, back === 'work', back);
		check(`${kind}: the cycle says where it is (a toast)`, await page.evaluate(() => { const t = document.getElementById('toast'); return !t.hidden && /Sidebar: work/.test(t.textContent); }));
		await page.keyboard.press('Control+BracketRight'); await sleep(250);
		check(`${kind}: and on to All again`, (await acctOn()) === 'All');
		const zoomEv = await page.evaluate(() => { const ev = new KeyboardEvent('keydown', { code: 'BracketRight', key: '+', ctrlKey: true, bubbles: true, cancelable: true }); document.body.dispatchEvent(ev); return ev.defaultPrevented; }); await sleep(250);
		check(`${kind}: on a layout where that key types + (German), ⌃+ stays zoom: no cycle, not prevented`, (await acctOn()) === 'All' && !zoomEv, String(zoomEv));
		await page.evaluate(() => { const d = document.createElement('div'); d.className = 'xterm'; d.id = 'fakexterm2'; d.innerHTML = '<textarea></textarea>'; document.body.append(d); d.querySelector('textarea').focus(); });
		await page.keyboard.press('Control+BracketRight'); await sleep(250);
		check(`${kind}: ⌃] in a terminal is left to the terminal`, (await acctOn()) === 'All');
		await page.evaluate(() => document.getElementById('fakexterm2').remove());
		// ⌃U toggles the status filter (Ben, 2026-12-02): from the list, from the message box, not from the terminal; the chip's tooltip names it; the shortcuts sheet lists it
		check(`${kind}: the chip's tooltip names ⌃U`, await page.evaluate(() => /(⌃|Ctrl\+)U$/.test(document.querySelector('#chips-acct .stchip').title)));
		const wasOn = (await chip()).on;
		await page.keyboard.press('Control+KeyU'); await sleep(300);
		check(`${kind}: ⌃U turns the status filter on`, (await chip()).on === !wasOn && !wasOn);
		check(`${kind}: ⌃U says what it did (a toast)`, await page.evaluate(() => { const t = document.getElementById('toast'); return !t.hidden && /only unread, waiting and working/.test(t.textContent); }));
		await page.keyboard.press('Control+KeyU'); await sleep(300);
		check(`${kind}: ⌃U again turns it off`, !(await chip()).on);
		await page.locator('#input').focus(); await page.keyboard.press('Control+KeyU'); await sleep(300);
		check(`${kind}: ⌃U works from the message box too`, (await chip()).on);
		await page.keyboard.press('Control+KeyU'); await sleep(300);
		await page.evaluate(() => { const d = document.createElement('div'); d.className = 'xterm'; d.id = 'fakexterm'; d.innerHTML = '<textarea></textarea>'; document.body.append(d); d.querySelector('textarea').focus(); });
		await page.keyboard.press('Control+KeyU'); await sleep(300);
		check(`${kind}: ⌃U in the terminal is left to the terminal`, !(await chip()).on);
		await page.evaluate(() => document.getElementById('fakexterm').remove());
		if (kind === 'desktop') {
			await page.locator('#sessions .srow').first().focus(); await page.keyboard.press('?'); await sleep(400);
			check('desktop: the shortcuts sheet lists ⌃]', await page.evaluate(() => [...document.querySelectorAll('#sheet .krow')].some((r) => /⌃\]|Ctrl\+\]/.test(r.querySelector('kbd')?.textContent || '') && /profile/.test(r.textContent))));
			check('desktop: the shortcuts sheet lists ⌃U', await page.evaluate(() => [...document.querySelectorAll('#sheet .krow')].some((r) => /⌃U|Ctrl\+U/.test(r.querySelector('kbd')?.textContent || '') && /unread/.test(r.textContent))));
			await page.keyboard.press('Escape'); await sleep(300);
		}
		if (kind === 'desktop') { // by keyboard: Enter on the button opens the row onto the chosen chip, ←→ Enter picks, focus returns to the button
			await page.locator('#projbtn').focus(); await page.keyboard.press('Enter'); await sleep(250);
			check('desktop: Enter opens it, focus on the row', await page.evaluate(() => document.activeElement?.parentElement?.id === 'chips'));
			await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter'); await sleep(300); pj = await proj();
			check('desktop: Enter picks; shut, focus back on the button', !pj.row && pj.on && await page.evaluate(() => document.activeElement?.id === 'projbtn'), JSON.stringify(pj));
			await page.keyboard.press('Enter'); await sleep(200); await page.keyboard.press('Home'); await page.keyboard.press('Enter'); await sleep(300);
			check('desktop: back to All by keyboard', !(await proj()).on);
			// the button ends the account row: → from its last chip reaches it, ← goes back
			await page.locator('#chips-acct .stchip').focus(); await page.keyboard.press('ArrowRight');
			const r1 = await page.evaluate(() => document.activeElement?.id); await page.keyboard.press('ArrowLeft');
			check('desktop: → from the status chip is the folder button, ← back to it', r1 === 'projbtn' && await page.evaluate(() => document.activeElement?.classList.contains('stchip')), r1);
			// ← and → between two chips of a row still walk it (a mid-line comment once swallowed the ← branch)
			await page.locator('#chips-acct .acct-work').focus(); await page.keyboard.press('ArrowLeft');
			const l1 = await page.evaluate(() => document.activeElement?.textContent); await page.keyboard.press('ArrowRight');
			check('desktop: ← and → walk the account chips', l1 === 'personal' && await page.evaluate(() => document.activeElement?.classList.contains('acct-work')), String(l1));
		}
		// Space on the focused chip turns it off again
		await page.locator('#chips-acct .stchip').focus(); await page.keyboard.press('Space'); await sleep(300);
		check(`${kind}: Space turns it on`, (await chip()).on);
		await page.keyboard.press('Space'); await sleep(300);
		check(`${kind}: keyboard toggles it off, focus stays on it`, !(await chip()).on && await page.evaluate(() => document.activeElement?.classList.contains('stchip')));
		check(`${kind}: off again, the full list is back`, (await names()).includes('Chat 14'));
		// folder colours (2026-11-30: first a corner badge, then a glow plus a bottom/left outline on the identicon): one colour per
		// folder on the identicon, its tag and its chip; no badge element; while the living mark draws its frame (.lm-on.lm-frame) the frame's track carries the edge and the glow stays
		const fol = await page.evaluate(() => { const by = {}; for (const r of document.querySelectorAll('#sessions .srow')) { const tag = [...r.querySelectorAll('.l3 .tag')].at(-1), id = r.querySelector('.ident'); (by[tag.textContent] ||= []).push([id.classList.contains('fc') ? id.style.getPropertyValue('--fc') : null, tag.style.getPropertyValue('--fc'), getComputedStyle(id).boxShadow, (() => { const a = getComputedStyle(id, '::before'); return { content: a.content }; })(), r.classList.contains('lm-on')]); } const chips = Object.fromEntries([...document.querySelectorAll('#chips .pchip')].map((c) => [c.textContent, c.style.getPropertyValue('--fc')])); return { by, chips, badges: document.querySelectorAll('.fbadge').length }; });
		const same = Object.entries(fol.by).every(([, v]) => v.every(([b, t]) => b && b === v[0][0] && t === b));
		check(`${kind}: one identicon colour per folder, the tag matches`, same && fol.by.alpha && fol.by.beta && fol.by.alpha[0][0] !== fol.by.beta[0][0], JSON.stringify(fol.by).slice(0, 400));
		const hexRgb = (hx) => `rgb(${[1, 3, 5].map((i) => parseInt(hx.slice(i, i + 2), 16)).join(', ')})`;
		const glow = (sh) => /(rgba?\((?!0, 0, 0[,)])[^)]*\)|color\(srgb (?!0 0 0 )[^)]*\)) -2px 2px 6px 0px/.test(sh); // the offset box's glow (color-mix computes to color(srgb …))
		// the edge: a hard drop shadow, the identicon's own rounded square offset 2 px down and left, no blur, in the folder colour
		const hard = (sh, fc) => sh.includes(`${hexRgb(fc)} -2px 2px 0px 0px`), hardOff = (sh) => /rgba\(0, 0, 0, 0\) -2px 2px 0px 0px/.test(sh);
		check(`${kind}: the identicon has a hard offset drop shadow and its glow, no badge dot, no ring`, fol.badges === 0 && fol.by.alpha.every(([fc, , sh, e, lmOn]) => (lmOn ? hardOff(sh) : hard(sh, fc)) && glow(sh) && e.content === 'none'), JSON.stringify(fol.by.alpha[0]));
		check(`${kind}: the folder chips carry the same colour`, fol.chips.alpha === fol.by.alpha[0][0] && fol.chips.beta === fol.by.beta[0][0], JSON.stringify(fol.chips));
		// the real living mark on the Working chat (pulse): its identicon keeps the glow and the frame's track takes the folder colour on the bottom/left run
		await page.waitForFunction((sid) => document.querySelector(`#sessions .srow.lm-on[data-id="${sid}"] .ident svg.lm`), id(3), { timeout: 6000 }).catch(() => {});
		await sleep(600);
		const lmRow = await page.evaluate((sid) => { const r = document.querySelector(`#sessions .srow[data-id="${sid}"]`), id = r?.querySelector('.ident'), tr = id?.querySelector('svg.lm .lm-track'), cs = tr && getComputedStyle(tr); return { on: r?.classList.contains('lm-on'), sh: id && getComputedStyle(id).boxShadow,  fc: id?.style.getPropertyValue('--fc'), track: cs && { stroke: cs.stroke, dash: cs.strokeDasharray, op: cs.strokeOpacity } }; }, id(3));
		check(`${kind}: the working chat's living mark is drawn; the hard shadow is off the frame's edge, the glow stays`, lmRow.on && hardOff(lmRow.sh) && glow(lmRow.sh), JSON.stringify(lmRow));
		check(`${kind}: the frame's track carries the folder colour on the bottom/left run`, lmRow.track && lmRow.track.stroke === hexRgb(lmRow.fc) && /^0(px)?, 38\.5(px)?, 48(px)?, 13\.5(px)?$/.test(lmRow.track.dash), JSON.stringify(lmRow.track) + ' fc ' + lmRow.fc);
		const hl = await page.evaluate((sid) => { const tr = document.querySelector(`#sessions .srow[data-id="${sid}"] .ident svg.lm .lm-track`); if (!tr) return null; tr.setAttribute('stroke', 'rgba(240,106,106,0.5)'); tr.classList.add('lm-hl'); const c = getComputedStyle(tr).stroke; tr.classList.remove('lm-hl'); return c; }, id(3));
		check(`${kind}: a throttled/stuck tint on the track (.lm-hl) wins over the folder colour`, hl === 'rgba(240, 106, 106, 0.5)', String(hl));
		if (process.env.SHOT) await page.locator('#sessions').screenshot({ path: `${process.env.SHOT}-${kind}.png` });
		const lm = await page.evaluate(async () => { const r = document.querySelector('#sessions .srow'), id = r.querySelector('.ident'); r.classList.add('lm-on', 'lm-frame'); const on = getComputedStyle(id).boxShadow; r.classList.remove('lm-on', 'lm-frame'); await new Promise((f) => setTimeout(f, 600)); return { on, off: getComputedStyle(id).boxShadow, fc: id.style.getPropertyValue('--fc') }; });
		check(`${kind}: a living mark's frame (.lm-on.lm-frame) takes the hard shadow off at once (the track has it) and keeps the glow; back after`, hardOff(lm.on) && glow(lm.on) && hard(lm.off, lm.fc) && glow(lm.off), JSON.stringify(lm));
		// the ⌃-hold number plate is the identicon's ::after: the folder colour must not mask or hide it
		const plate = await page.evaluate(async () => { const sx = document.getElementById('sessions'), id = document.querySelector('#sessions .srow .ident.fc'); sx.classList.add('keyhints'); id.dataset.key = '1'; await new Promise((f) => setTimeout(f, 700)); const a = getComputedStyle(id, '::after'); const o = { content: a.content, mask: a.maskImage || a.webkitMaskImage, op: a.opacity }; sx.classList.remove('keyhints'); delete id.dataset.key; return o; });
		check(`${kind}: the ⌃-hold number plate on a folder-coloured row is whole (no mask, not hidden)`, plate.content === '"1"' && (!plate.mask || plate.mask === 'none') && plate.op === '1', JSON.stringify(plate));
		if (kind === 'desktop') { // Ben 2026-12-02 (P1-2): the Terminal/Desktops/Agents buttons were crushed to 17 px slivers at the default width
			await page.focus('#drawer-resize');
			for (const w of [320, 288, 240]) { // the handle's own keys (ArrowLeft = 16 px) so the width classes in app.js are the real ones; 240 is its minimum
				while ((await page.evaluate(() => Math.round(document.getElementById('drawer').getBoundingClientRect().width))) > w) await page.keyboard.press('ArrowLeft');
				await sleep(150);
				const fb = await page.evaluate(() => { const f = document.querySelector('.drawer-foot'), fr = f.getBoundingClientRect(); return { dw: Math.round(document.getElementById('drawer').getBoundingClientRect().width), over: f.scrollWidth - f.clientWidth, scroll: getComputedStyle(f).overflowX, doc: document.documentElement.scrollWidth - innerWidth, bs: [...f.querySelectorAll('button')].filter((b) => b.offsetParent).map((b) => { const r = b.getBoundingClientRect(); return { id: b.id, w: Math.round(r.width), out: r.right > fr.right + 0.5 }; }) }; });
				const fits = fb.over <= 0 && fb.bs.every((b) => !b.out); // too narrow for one line: the row wraps (html.sb-tight), never crushes
				check(`${kind}: at ${w} px (drawer ${fb.dw}) every visible foot button is at least 28 px wide, and the row fits inside the foot`, fb.bs.length >= 7 && fb.bs.every((b) => b.w >= 28) && fits && fb.doc <= 0, JSON.stringify(fb));
			}
		}
		check(`${kind}: no page errors`, stub.errors.length === 0, stub.errors.join('; '));
		await page.context().close();
	}
} finally { await browser.close(); }
summary();
