// Stubbed-page check of conversation mode in the transcript (js/spoken-view.js, 2026-12-13): node test/spoken-view-stub.mjs
// A chat in conversation mode with two replies (one split by a "---" line, with a spoken record whose playback was cut; one plain),
// and an ordinary text chat whose reply uses "---" as a rule. Checks, on a phone and a desktop: the split reply's spoken part sits
// in a collapsed "Spoken" fold and its shown-only part is open below it (Ben, 2026-12-13: "always have the shown only be shown and the
// spoken be hidden"); the fold's Exact words button opens the words as they were spoken, build's own words in italics, what was not
// heard dimmed; the sentence the conversation bar is playing is marked; the text chat's reply is drawn as before and asks for nothing.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '11111111-2222-4333-8444-bbbbbbbbbbbb', NOW = Date.now();
const status = (id, extra = {}) => ({ id, cwd: '/tmp/sv', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, follows: [], ...extra });
const row = (id, title, last, extra = {}) => ({ id, cwd: '/tmp/sv', account: 'personal', project: 'sv', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, ...extra });
const HELLO = (id, extra = {}) => ({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status(id, extra), partial: null, project: 'sv', models: [] });
const EV = (id) => `/api/sessions/${id}/events`;
const SPLIT = 'The report is written, and costs dropped about 8%. The file is in the chat.\n\n---\n`/tmp/sv/report.md`\n\n- **Detail:** shown only';
const RECORD = { uuid: 'a1', block: 0, s: ['The report is written, and costs dropped about eight percent.', 'The file is in the chat.', 'The rest is in the chat.'], rescue: [2], how: 'divider', at: NOW, cut: { i: 1, k: 2, why: 'they started talking over it' } };

const browser = await launch();
try {
	for (const kind of ['phone', 'desktop']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const errors = []; page.on('pageerror', (e) => errors.push(e.stack || e.message));
		const asked = [];
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Voice chat', NOW, { convo: true }), row(B, 'Text chat', NOW - 1)] },
				[`/api/sessions/${A}`]: { status: status(A, { convo: true }) }, [`/api/sessions/${B}`]: { status: status(B) },
				'/api/board': { cards: [], accounts: [], now: NOW },
				'/api/voice/spoken': (req) => { asked.push(req.url.search); return req.url.search.includes(A) ? { items: [RECORD] } : { items: [] }; },
			},
			streams: {
				'/api/feed': [{ t: 'version', version: 'test' }],
				[EV(A)]: [HELLO(A, { convo: true }), { t: 'user', uuid: 'u1', text: 'how did the report go' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: SPLIT }] }, { t: 'user', uuid: 'u2', text: 'thanks' }, { t: 'assistant', uuid: 'a2', blocks: [{ type: 'text', text: 'You are welcome.' }] }, { t: 'caughtup' }],
				[EV(B)]: [HELLO(B), { t: 'user', uuid: 'b0', text: 'notes please' }, { t: 'assistant', uuid: 'b1', blocks: [{ type: 'text', text: 'Part one.\n\n---\n\nPart two after a rule.' }] }, { t: 'caughtup' }],
			},
		});
		await page.goto(stub.url(`#/s/${A}`));
		const ok = await waitFor(() => page.evaluate(() => Boolean(document.querySelector('#log .prose.reply .spokenbtn'))), { timeout: 8000 });
		check(`${kind}: the spoken reply gets a Spoken button`, ok);
		const r = await page.evaluate(() => {
			const box = [...document.querySelectorAll('#log .prose.reply')].find((x) => x.textContent.includes('The report is written'));
			const fold = box?.querySelector(':scope > details[data-spoken]');
			const plain = [...document.querySelectorAll('#log .prose.reply')].find((x) => x.textContent.includes('You are welcome'));
			const shown = [...(box?.children || [])].filter((x) => x !== fold).map((x) => x.textContent).join(' ');
			const btn = fold?.querySelector('.spokenbtn');
			return { fold: Boolean(fold), first: box?.firstElementChild === fold, open: fold?.open, summary: fold?.querySelector('summary')?.textContent, spokenInFold: fold?.textContent.includes('costs dropped about 8%'), shownOpen: shown.includes('report.md') && shown.includes('shown only') && !shown.includes('costs dropped'), hr: Boolean(box?.querySelector('hr')), btnInFold: btn?.textContent === 'Exact words' && btn.parentElement === fold && !box.querySelector(':scope > .spokenbtn'), plainBtn: Boolean(plain?.querySelector('.spokenbtn')), plainFold: Boolean(plain?.querySelector('details[data-spoken]')) };
		});
		check(`${kind}: the spoken part is in a collapsed "Spoken" fold at the top`, r.fold && r.first && r.open === false && r.summary === 'Spoken' && r.spokenInFold, JSON.stringify(r));
		check(`${kind}: the shown-only part is open, outside the fold`, r.shownOpen, JSON.stringify(r));
		check(`${kind}: no rule left where the divider was, the Exact words button sits inside the fold`, !r.hr && r.btnInFold, JSON.stringify(r));
		check(`${kind}: a reply with no record and nothing to fold is left alone`, !r.plainBtn && !r.plainFold, JSON.stringify(r));
		await page.click('#log details[data-spoken] > summary');
		await page.click('#log .spokenbtn');
		const p = await page.evaluate(() => { const pn = document.querySelector('#log .spokenpanel'); return { shown: pn && !pn.hidden, text: pn?.textContent, unheard: [...pn.querySelectorAll('.unheard')].map((x) => x.textContent.trim()), build: [...pn.querySelectorAll('.by-build')].map((x) => x.textContent.trim()), expanded: document.querySelector('#log .spokenbtn').getAttribute('aria-expanded') }; });
		check(`${kind}: Spoken opens the words as spoken`, p.shown && p.expanded === 'true' && p.text.includes('eight percent'), JSON.stringify(p));
		check(`${kind}: what was not heard is dimmed from the word playback stopped at`, p.unheard[0] === 'is in the chat.' && p.unheard.includes('The rest is in the chat.'), JSON.stringify(p.unheard));
		check(`${kind}: build's own words are marked`, p.build.length === 1 && p.build[0] === 'The rest is in the chat.', JSON.stringify(p.build));
		await page.evaluate((t) => window.postMessage({ t: 'voice-say', text: t }, location.origin), RECORD.s[0]);
		const now = await waitFor(() => page.evaluate(() => document.querySelector('#log .spokenpanel .sent.now')?.textContent.includes('eight percent') && document.querySelector('#log .spokenbtn.now') != null && document.querySelector('#log details[data-spoken] > summary.now') != null), { timeout: 2000 });
		check(`${kind}: the sentence being spoken is marked`, now);
		await page.evaluate(() => window.postMessage({ t: 'voice-say', text: null }, location.origin));
		await sleep(100);
		check(`${kind}: the mark goes when playback ends`, await page.evaluate(() => !document.querySelector('#log .sent.now, #log .spokenbtn.now, #log summary.now')));
		await page.click('#log .spokenbtn');
		check(`${kind}: Spoken closes again`, await page.evaluate(() => document.querySelector('#log .spokenpanel').hidden));
		// the text chat: its "---" stays a rule, nothing is asked for its records beyond one look (the reply looks split)
		await page.goto(stub.url(`#/s/${B}`)); await sleep(800);
		const b = await page.evaluate(() => { const box = [...document.querySelectorAll('#log .prose.reply')].find((x) => x.textContent.includes('Part one')); return { fold: Boolean(box?.querySelector('details[data-spoken]')), hr: Boolean(box?.querySelector('hr')), btn: Boolean(box?.querySelector('.spokenbtn')) }; });
		check(`${kind}: a text chat's "---" is left as a rule`, b.hr && !b.fold && !b.btn, JSON.stringify(b));
		check(`${kind}: no page errors`, !errors.length, errors.join(' | '));
		await page.context().close();
	}
} finally { await browser.close(); }
summary();
