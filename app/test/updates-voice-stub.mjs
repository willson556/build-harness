// Stubbed-page check of Settings → Updates' voice row (js/updates.js voiceRow), no server: node test/updates-voice-stub.mjs
// The sheet only opens where an updater sidecar exists, so it is opened straight from the module with stubbed /api/updates answers:
// the voice service's version beside the app's, a notice when they differ, "not running" when nothing answered.
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const base = { supported: true, version: '2026.12.16-1', channel: 'stable', mode: 'auto', phase: 'idle', history: [], paused: false, lastCheck: Date.now(), claude: null };
const cases = [
	['same', { ...base, voice: { version: '2026.12.16-1', stt: 'parakeet-tdt-0.6b-v2-int8', tts: 'pocket', turn: true, state: 'same' } }, /^Voice service 2026\.12\.16-1 · parakeet-tdt-0\.6b-v2-int8 · Smart Turn$/, false],
	['differs', { ...base, voice: { version: '2026.12.15-5', stt: 'parakeet-tdt-0.6b-v2-int8', tts: 'pocket', turn: true, state: 'differs' } }, /runs 2026\.12\.15-5, the app 2026\.12\.16-1/, true],
	['down', { ...base, voice: null }, /not running/, false],
];
const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		let answer = cases[0][1];
		const stub = await installStub(page, { api: { 'GET /api/updates': () => answer, 'GET /api/sessions': { sessions: [] } }, streams: { '/api/feed': [{ t: 'version', version: 'test' }] } });
		await page.goto(stub.url('#/'));
		await sleep(300);
		for (const [name, v, want, bad] of cases) {
			answer = v;
			const got = await page.evaluate(async () => {
				const m = await import('/js/updates.js');
				let sheet = null;
				const u = m.initUpdates({ openSheet: (el) => { document.querySelector('#upd-test')?.remove(); el.id ||= 'upd-test'; sheet = el; document.body.append(el); } });
				u.updatesSheet();
				for (let i = 0; i < 50 && !sheet?.querySelector('#updates-voice'); i++) await new Promise((r) => setTimeout(r, 20));
				const row = sheet?.querySelector('#updates-voice');
				const out = row ? { text: row.textContent, bad: row.classList.contains('bad') } : null;
				sheet?.remove();
				return out;
			});
			check(`${kind} ${name}: voice row "${got?.text}"`, Boolean(got) && want.test(got.text) && got.bad === bad);
		}
		check(`${kind}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await page.close();
	}
} finally { await browser.close(); }
summary();
