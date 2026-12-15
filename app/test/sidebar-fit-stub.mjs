// Stubbed-page check that the phone sidebar fits its drawer at phone widths (Ben, 2026-12-01: "layout broken on mobile"): the account
// row (All, profiles, the status chip with two-digit counts) ends before the folder button, the foot's icons stay inside the drawer, and the
// update bar lines up with the search box. At 320 px the status chip ran 41 px under the folder button and the gear stuck out past the
// drawer's edge. No server. node test/sidebar-fit-stub.mjs  (SHOT=/tmp/x saves a picture per width)
import { launch, ctx, check, summary } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const id = (n) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = Date.now(), H = 3600e3;
const mk = (n, o = {}) => ({ id: id(n), cwd: '/tmp/smoke', account: n % 3 ? 'personal' : 'work', project: n % 2 ? 'alpha' : 'beta', title: `Chat ${n}`, last: now - n * H, createdAt: now - 99 * H, state: 'asleep', bg: 0, asks: 0, queued: 0, unread: false, pinned: false, ...o });
// 12 unread and 11 working: both counts are two digits, the widest the status chip gets in practice
const list = Array.from({ length: 30 }, (_, i) => mk(i + 1, i < 12 ? { unread: true } : i < 23 ? { state: 'running' } : {}));

const browser = await launch();
try {
	for (const width of [320, 341, 350, 359, 360, 375, 390, 430]) {
		const page = await (await ctx(browser, 'phone', { viewport: { width, height: width < 360 ? 568 : 844 }, serviceWorkers: 'block' })).newPage();
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: list, archived: 0 },
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
				'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 14, ram: { percent: 69, used: 1, total: 2 }, gpu: null }, 'GET /api/prefs': {},
				'GET /api/restart': { pending: true, by: 'perm-jump-bar', busy: [{ id: id(13), title: 'Chat 13', why: 'working' }] },
				'POST /api/previews': (r) => ({ previews: Object.fromEntries(JSON.parse(r.body).ids.map((i) => [i, 'preview'])) }),
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }] },
		});
		await page.goto(stub.url('#/'));
		await page.waitForSelector('#sessions .srow');
		if (!(await page.evaluate(() => document.getElementById('app').classList.contains('drawer-open')))) await page.locator('#menu').click(); // #/ opens it already
		await page.waitForFunction(() => !document.getElementById('rsbar-side').hidden, null, { timeout: 5000 }).catch(() => {}); // a miss fails the update-bar check below
		// the failover and usage lines as they look on a failover day (their own data paths are not under test here)
		await page.evaluate(() => {
			const fo = document.getElementById('failover'); fo.className = 'failover api'; fo.innerHTML = '<span class="fdot"></span><span>Failover: 11 chats on "api" · billed per token</span>'; fo.hidden = false;
			const u = document.getElementById('usage'); u.innerHTML = ['personal · Week|100% · resets Wed 1:00 PM', 'work · Week|9% · resets Sun 5:59 AM'].map((t) => `<div class="uline"><div class="utext"><span>${t.split('|')[0]}</span><span>${t.split('|')[1]}</span></div><div class="ubar"><i style="width:50%"></i></div></div>`).join(''); u.hidden = false;
		});
		const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // two frames: the injected lines are laid out
		await page.waitForFunction(() => { const d = document.getElementById('drawer'), x = d.getBoundingClientRect().left; return x === 0 && !d.getAnimations().length; }, null, { timeout: 5000 }); // the drawer has finished sliding open
		await settle();
		const measure = () => page.evaluate(() => {
			const R = (e) => e.getBoundingClientRect(), $ = (s) => document.querySelector(s);
			const drawer = R($('#drawer')), acct = $('#chips-acct'), st = $('#chips-acct .stchip'), proj = $('#projbtn');
			const foot = [...document.querySelectorAll('.drawer-foot button')].filter((b) => b.offsetParent).map((b) => ({ id: b.id, l: R(b).left, r: R(b).right, w: R(b).width }));
			return {
				drawerR: drawer.right, nums: st ? [...st.querySelectorAll('.stn')].map((x) => x.textContent) : null,
				acctOver: acct.scrollWidth - acct.clientWidth, stR: st ? R(st).right : null, projL: R(proj).left, projR: R(proj).right,
				foot, footOver: $('.drawer-foot').scrollWidth - $('.drawer-foot').clientWidth,
				rsL: R($('#rsbar-side')).left, rsR: R($('#rsbar-side')).right, rsShown: !$('#rsbar-side').hidden, sqL: R($('.sqbox')).left, sqR: R($('.sqbox')).right,
				listH: R($('#sesswrap')).height, docOver: document.documentElement.scrollWidth - innerWidth,
			};
		});
		const m = await measure();
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${width}.png` });
		const J = JSON.stringify;
		check(`${width}: two-digit counts in the status chip`, J(m.nums) === '["12","11"]', J(m.nums));
		check(`${width}: the account row does not scroll`, m.acctOver <= 0, `over ${m.acctOver}`);
		check(`${width}: the status chip ends before the folder button`, m.stR !== null && m.stR <= m.projL, `chip ${m.stR} button ${m.projL}`);
		check(`${width}: the folder button is inside the drawer and lines up with the search box`, m.projR <= m.drawerR && Math.abs(m.projR - m.sqR) <= 1, `button ends ${m.projR}, search ${m.sqR}, drawer ${m.drawerR}`);
		const out = m.foot.filter((b) => b.r > m.drawerR + 0.5);
		check(`${width}: every foot icon is inside the drawer`, m.footOver <= 0 && !out.length, `over ${m.footOver}; ${J(out)}`);
		check(`${width}: foot icons keep a 30 px tap width`, m.foot.every((b) => b.w >= 29.5), J(m.foot.map((b) => Math.round(b.w))));
		const dl = m.foot.map((b, i) => i ? b.l - m.foot[i - 1].r : 0).slice(1);
		check(`${width}: foot icons do not overlap`, dl.every((d) => d >= -0.5), J(dl));
		check(`${width}: the update bar shows and lines up with the search box`, m.rsShown && Math.abs(m.rsL - m.sqL) <= 1 && Math.abs(m.rsR - m.sqR) <= 1, `bar ${m.rsL}-${m.rsR} search ${m.sqL}-${m.sqR}`);
		check(`${width}: the page does not scroll sideways`, m.docOver <= 0, `over ${m.docOver}`);
		check(`${width}: the list keeps some room`, m.listH >= 100, `list ${Math.round(m.listH)} px`);
		// the Board icon shows when the board has cards: nine foot icons, which still fit without overlapping
		await page.evaluate(() => { document.getElementById('open-board').hidden = false; }); await settle();
		const mb = await measure(), gaps = mb.foot.map((b, i) => i ? b.l - mb.foot[i - 1].r : 0).slice(1);
		check(`${width}: with Board shown, nine foot icons fit the drawer without overlapping`, mb.foot.length === 9 && mb.footOver <= 0 && mb.foot.every((b) => b.r <= mb.drawerR + 0.5) && gaps.every((d) => d >= -0.5), J(mb.foot.map((b) => [Math.round(b.l), Math.round(b.w)])));
		await page.context().close();
	}
} finally { await browser.close(); }
summary();
