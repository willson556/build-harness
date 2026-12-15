// Stubbed-page check of the chat header's squeeze order (Ben, 2026-12-02 design review: "why is stuff truncated when 'default' model.
// default should still indicate what is actually being used"): the model label never reads "Default ·" and never truncates, the folder
// name keeps at least 8 characters, and when space is short the profile word leaves the chip before the folder shrinks.
// Then (Ben, 2026-12-03): the title on the header's own centre line (desktop with the sidebar, the files pane open, a docked desktop
// beside the chat, the pop-out window, phone, phone pop-out), the chip's text never cut off at its edge, no profile dot in the header,
// and the header's identicon carrying the folder colour the sidebar's does (.fc).
// node test/header-fit-stub.mjs   (SHOT=/tmp/x saves pictures)
import { launch, check, summary, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const sid = 'a0000000-0000-4000-8000-000000000001', now = Date.now();
const row = { id: sid, cwd: '/tmp/smoke', account: 'personal', project: 'a-rather-long-project-folder', title: 'A fairly long chat title that will certainly need to be ellipsised on a narrow header', last: now, createdAt: now, state: 'asleep', bg: 0, asks: 0, queued: 0, unread: false, pinned: false };
const MODELS = [{ value: 'default', resolvedModel: 'claude-opus-5-5', name: 'Default (recommended)', description: 'Opus 5.5 with 1M context', efforts: ['low', 'medium', 'high'] }, { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', name: 'Haiku', description: '' }];
const ST = { id: sid, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: null, effort: 'high', chosen: null, mode: 'default', context: { percent: 42 }, title: row.title, account: 'personal' } ;
const browser = await launch();
try {
	for (const [w, h] of [[390, 844], [1000, 800]]) {
		const kind = w < 600 ? 'phone' : 'desktop';
		const page = await browser.newPage({ viewport: { width: w, height: h }, ...(kind === 'phone' ? { isMobile: true, hasTouch: true } : {}), serviceWorkers: 'block' });
		page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row], archived: 0 },
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' }, '/api/models': { models: MODELS },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
				'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null }, 'GET /api/prefs': {},
				['/api/sessions/' + sid]: { status: ST },
				['/api/sessions/' + sid + '/older']: { events: [], older: 0 }, ['/api/sessions/' + sid + '/seen']: {}, ['/api/sessions/' + sid + '/refs']: { files: [], links: [], media: [], older: 0 },
				'/api/file': { path: '/tmp/smoke', name: 'smoke', kind: 'dir', entries: [] },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], '/events': [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, partial: null, project: row.project, models: MODELS, status: ST}, { t: 'caughtup' }] },
		});
		await page.goto(stub.url('#/s/' + sid)); await page.waitForSelector('#sub .s2'); await sleep(500);
		const read = () => page.evaluate(() => {
			const s2 = document.querySelector('#sub .s2'), tp = document.querySelector('#sub .tagpair.s0'), pj = tp?.querySelector('.projtag'), tb = document.getElementById('titlebox').getBoundingClientRect(), t = document.getElementById('title');
			const vis = (el) => { const r = el.getBoundingClientRect(), p = tp.getBoundingClientRect(); return Math.max(0, Math.min(r.right, p.right) - r.left); };
			return { model: s2.textContent, s2cut: s2.scrollWidth > s2.clientWidth + 1, s2in: s2.getBoundingClientRect().right <= tb.right + 1, tight: tp.classList.contains('tight'), folderVis: Math.round(vis(pj)), chPx: parseFloat(getComputedStyle(pj).fontSize) * 0.55, titleCut: t.scrollWidth > t.clientWidth, title: document.getElementById('title').textContent, acctW: Math.round(tp.querySelector('.acctag')?.getBoundingClientRect().width || 0) };
		});
		let r = await read();
		check(`${kind}: the model reads what the default resolves to, with the effort, no "Default ·"`, r.model === 'Opus 5.5 · high', r.model);
		check(`${kind}: model + context are not truncated and stay inside the title box`, !r.s2cut && r.s2in, JSON.stringify(r));
		check(`${kind}: the folder keeps at least 8 characters`, r.folderVis >= 8 * r.chPx - 2, JSON.stringify(r));
		check(`${kind}: the title still ellipsises on one line`, r.titleCut);
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-header-${kind}.png`, clip: { x: 0, y: 0, width: w, height: 70 } });
		if (kind === 'desktop') { // squeeze the header to a files-pane-open width
			await page.evaluate(() => { document.getElementById('titlebox').style.cssText += ';flex:0 0 210px;width:210px;max-width:210px'; }); await sleep(500); r = await read(); // what the files pane open beside the chat does to it
			check('desktop narrow: the profile word leaves the chip first (no dot)', r.tight && r.acctW === 0, JSON.stringify(r));
			check('desktop narrow: model not truncated, folder still has 8 characters', !r.s2cut && r.s2in && r.folderVis >= 8 * r.chPx - 2, JSON.stringify(r));
			if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-header-desktop-squeezed.png`, clip: { x: 0, y: 0, width: 1000, height: 70 } });
		}
		await page.close();
	}
	// the title centred on the whole header, the chip clean, no dot, the folder glow: in every layout
	const shortSt = { ...ST, title: 'Short title' };
	const LAYOUTS = [['phone', 390, 844, ''], ['phone pop-out', 390, 844, '?pop=1'], ['desktop', 1000, 800, ''], ['desktop wide', 1400, 800, ''], ['desktop pop-out', 900, 700, '?pop=1'], ['desktop files pane', 1000, 800, '', 'files'], ['desktop docked desktop', 1100, 800, '', 'dock'], ['desktop docked desktop, narrow', 1100, 800, '', 'narrow'], ['phone, Home', 390, 844, '', '', 'Home'], ['desktop, Home', 1000, 800, '', '', 'Home']];
	for (const [name, w, h, q, extra, proj] of LAYOUTS) {
		const short = { ...row, title: 'Short title', project: proj || row.project };
		const phone = w < 600, page = await browser.newPage({ viewport: { width: w, height: h }, ...(phone ? { isMobile: true, hasTouch: true } : {}), serviceWorkers: 'block' });
		page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [short], archived: 0 }, '/api/accounts': { accounts: ['personal', 'work'], default: 'personal' }, '/api/models': { models: MODELS },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
				'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null }, 'GET /api/prefs': {},
				['/api/sessions/' + sid]: { status: shortSt }, ['/api/sessions/' + sid + '/older']: { events: [], older: 0 }, ['/api/sessions/' + sid + '/seen']: {}, ['/api/sessions/' + sid + '/refs']: { files: [], links: [], media: [], older: 0 },
				'/api/file': { path: '/tmp/smoke', name: 'smoke', kind: 'dir', entries: [] },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], '/events': [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, partial: null, project: short.project, models: MODELS, status: shortSt }, { t: 'caughtup' }] },
		});
		await page.goto(stub.url(q + '#/s/' + sid)); await page.waitForSelector('#sub .s2'); await sleep(400);
		if (extra === 'files') { await page.locator('#files').click(); await page.waitForSelector('#viewer:not([hidden])'); await sleep(600); }
		if (extra === 'narrow') { await page.evaluate(() => { const c = document.getElementById('chat'); c.style.setProperty('--dockw', '0.6'); c.classList.add('dock-side', 'dock-narrow'); c.style.setProperty('--dockpx', '470px'); }); await sleep(400); }
		if (extra === 'dock') { await page.evaluate(() => { const c = document.getElementById('chat'); c.classList.add('dock-side'); c.style.setProperty('--dockpx', '420px'); }); await sleep(400); }
		const r = await page.evaluate(() => {
			const box = (el) => el && el.getClientRects().length ? el.getBoundingClientRect() : null;
			const top = box(document.getElementById('top')), t = document.getElementById('title'), tr = box(t), tp = document.querySelector('#sub .tagpair.s0');
			// the centre of the identicon and the title block together (Ben, 2026-12-04: "include the icon in the centering")
			const tid0 = box(document.getElementById('tident')), tc = box(document.querySelector('.titlebox .tcol')), txt = { left: Math.min(tid0 ? tid0.left : Infinity, tc.left), right: tc.right };
			const shown = tp && box(tp) ? tp : null, pad = shown ? parseFloat(getComputedStyle(tp).paddingRight) : 0, inner = shown ? box(tp).right - pad + 0.5 : 0;
			const parts = shown ? [...tp.querySelectorAll('.tag')].filter((e) => getComputedStyle(e).display !== 'none') : [];
			const padded = parts.filter((e) => { const rg = document.createRange(); rg.selectNodeContents(e); return box(e).width - rg.getBoundingClientRect().width > 2 && e.scrollWidth <= e.clientWidth + 1; }).map((e) => e.textContent); // a box wider than its whole word: blanks beside it
			const clipped = parts.filter((e) => box(e).right > inner || (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis')).map((e) => e.textContent);
			const dot = parts.some((e) => e.classList.contains('acctag') && (parseFloat(getComputedStyle(e).fontSize) === 0 || box(e).width < 12));
			const hit = (el) => { const b = box(el); return b ? [b.left, b.right] : null; };
			const tb = box(document.getElementById('titlebox')), btns = [document.getElementById('menu'), ...document.querySelectorAll('#top .hacts > *')].map(hit).filter(Boolean);
			const overlap = btns.some(([l, r2]) => r2 > tb.left + 1 && l < tb.right - 1);
			const tid = document.getElementById('tident'), gone = !!tp?.classList.contains('gone');
			return { padded, off: Math.round(((txt.left + txt.right) / 2 - (top.left + top.right) / 2) * 10) / 10, clipped, dot, overlap, tr: tr && Math.round(tr.width), fc: tid.classList.contains('fc') && /rgb/.test(getComputedStyle(tid).boxShadow) && getComputedStyle(tid).boxShadow.includes('-2px 2px 0px'), tidShown: !!box(tid), centred: document.getElementById('top').classList.contains('hcenter'), gone, folderW: Math.round(box(tp?.querySelector('.projtag'))?.width || 0), folderWhole: (() => { const e = tp?.querySelector('.projtag'); return !!e && e.scrollWidth <= e.clientWidth + 1; })() };
		});
		if (extra === 'narrow') check(`${name}: no identicon; the title box covers no button`, !r.tidShown && !r.overlap, JSON.stringify(r));
		else if (extra) check(`${name}: too narrow to centre, so the title takes the room beside the buttons`, !r.centred && r.tr >= 60, JSON.stringify(r)); // ~340 px header, the buttons on the right take half of it
		else check(`${name}: the title is centred on the whole header`, r.centred && Math.abs(r.off) <= 1.5, JSON.stringify(r));
		check(`${name}: the title box covers no header button`, !r.overlap, JSON.stringify(r));
		if (extra !== 'narrow') check(`${name}: no word in the chip has blanks beside it (the box fits it)`, !r.padded.length, JSON.stringify(r));
		if (extra !== 'narrow') check(`${name}: the chip's text is not cut off at its edge, no profile dot`, !r.clipped.length && !r.dot, JSON.stringify(r));
		if (extra !== 'narrow') check(`${name}: the chip shows at least a few letters of the folder, or is not there`, r.gone || r.folderW >= 30 || r.folderWhole, JSON.stringify(r));
		if (r.tidShown) check(`${name}: the header's identicon has the folder glow and edge`, r.fc, JSON.stringify(r));
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-layout-${name.replace(/ /g, '-')}.png`, clip: { x: 0, y: 0, width: w, height: 70 } });
		await page.close();
	}
} finally { await browser.close(); }
summary();
