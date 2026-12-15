// Native notifications (lib/notify.mjs, js/notices.js; Ben, 2026-11-29), end to end on a throwaway instance started with
// PUSH_STUB_FILE (Web Push sends are written there instead of leaving the box):
//   1. no page open: a chat that asks a question makes ONE Web Push (tag = the chat, renotify) after the hold;
//   2. a page in use on another chat: the next question is an in-app toast there, and no push;
//   3. the chat's bell sets its level and mute; App Settings sets the default level.
//   4. (with an APNs stub) the native iPhone app (2026-11-30): its page hands over the APNs token, build keeps it, Settings says on,
//      and the next question reaches the app through APNs (APNS_STUB_FILE), with no ntfy.
// Usage: eval "$(app/test/instance.sh start PUSH_STUB_FILE=/tmp/x/push.jsonl APNS_STUB_FILE=/tmp/x/apns.jsonl)"
//        node app/test/e2e-notify.mjs "$BASE" /tmp/x/push.jsonl [/tmp/x/apns.jsonl]
import { chromium } from 'playwright';
import os from 'node:os';
import { readFileSync } from 'node:fs';
import { apnsPayload } from '../lib/apns.mjs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
import { openAllSettings } from './lib/settings.mjs';
const [base, stubFile, apnsFile] = process.argv.slice(2);
if (!base || !stubFile) { console.error('usage: e2e-notify.mjs <base> <PUSH_STUB_FILE>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, f, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await f()) return true; } catch {} await sleep(500); } console.log(`(timed out waiting for ${what})`); return false; };
const pushes = () => { try { return readFileSync(stubFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const status = async (id) => (await req('GET', `/api/sessions/${id}`)).body.status;
const ASK = 'Automated test. Use the AskUserQuestion tool now to ask me one question: "Red or blue?" with the options Red and Blue. Do nothing else, and do not wait for the answer.';

const cwd = (await req('GET', '/api/projects')).body.projects.find((p) => p.name === 'Scratch')?.path;
const mk = async () => (await req('POST', '/api/sessions', { cwd })).body.id;
const [A, B, C] = [await mk(), await mk(), await mk()];
check('a device signs up', (await req('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://push.example.test/sub1', keys: { p256dh: 'p', auth: 'a' } }, device: 'Mac' })).status === 201);
check('bad level refused', (await req('PATCH', `/api/sessions/${A}`, { notify: 'loud' })).status === 400);
check('settings default is "asks"', (await req('GET', '/api/push/state')).body.settings?.level === 'asks');

// 1. no page: one push for the question
await req('POST', `/api/sessions/${A}/messages`, { text: ASK });
const asked = await until('A asks', async () => { const s = await status(A); return s.asks > 0 || s.state === 'requires_action'; }, 120_000);
check('chat A asked', asked);
if (asked) {
	await until('a push for A', () => pushes().some((p) => p.payload.tag === A), 30_000);
	const mine = pushes().filter((p) => p.payload.tag === A);
	check('one Web Push for A', mine.length === 1, JSON.stringify(mine.map((p) => p.payload)));
	check('it says it needs him and alerts again', /^Needs you/.test(mine[0]?.payload.body || '') && mine[0]?.payload.renotify === true && mine[0]?.payload.url === `/#/s/${A}`, JSON.stringify(mine[0]?.payload));
}

// 2. a page in use on chat B: C's question is a toast there, not a push
const browser = await chromium.launch({ executablePath: SHELL_EXE });
const page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
await page.addInitScript(() => localStorage.setItem('prefetch', '0'));
await page.goto(`${base}/#/s/${B}`);
await page.waitForSelector('.srow.current', { timeout: 15000 }); await page.waitForTimeout(800);
await page.mouse.click(650, 400); await page.waitForTimeout(500); // he is using it
const before = pushes().length;
await req('POST', `/api/sessions/${C}/messages`, { text: ASK });
const cAsked = await until('C asks', async () => { const s = await status(C); return s.asks > 0 || s.state === 'requires_action'; }, 120_000);
check('chat C asked', cAsked);
if (cAsked) {
	const toast = await page.waitForSelector(`.notice.k-ask[data-sid="${C}"]`, { timeout: 30000 }).then(() => true, () => false);
	check('a "needs you" toast for C on the page', toast);
	check('and no push for C', !pushes().slice(before).some((p) => p.payload.tag === C), JSON.stringify(pushes().slice(before).map((p) => p.payload.tag)));
	await page.screenshot({ path: '/tmp/e2e-notify-toast.png' });
	if (toast) { await page.click(`.notice.k-ask[data-sid="${C}"] .nmain`); await page.waitForTimeout(800); check('tapping the toast opens C', page.url().endsWith(`#/s/${C}`), page.url()); }
}

const openBell = async (p) => { await p.click('#titlebox'); await p.click('#sheet button[title^="When this chat notifies you"]'); }; // the header has no bell (2026-12-04): the chat's sheet opens it
// 3. the bell and App Settings
await page.goto(`${base}/#/s/${B}`); await page.waitForSelector('#bell:not([hidden])', { timeout: 10000 }).catch(() => {});
check('the bell is set up in a chat (its state drives the sheet\'s icon; the header hides it)', await page.locator('#bell:not([hidden])').count() === 1);
await openBell(page); await page.waitForSelector('#sheet:not([hidden]) h2:has-text("Notifications for this chat")', { timeout: 5000 }).catch(() => {});
check('the bell sheet opens', await page.locator('#sheet h2:has-text("Notifications for this chat")').count() === 1);
await page.click('#sheet .opt:has-text("Everything")'); await page.waitForTimeout(700);
check('Everything is stored on the chat', (await status(B)).notify === 'all');
check('the bell is lit', await page.locator('#bell.set').count() === 1);
await openBell(page); await page.waitForTimeout(300); await page.click('#sheet .opt:has-text("For 1 hour")'); await page.waitForTimeout(700);
const mu = (await status(B)).muteUntil;
check('mute for an hour', mu > Date.now() + 3500_000 && mu < Date.now() + 3700_000, String(mu));
await openBell(page); await page.waitForTimeout(300); await page.click('#sheet .opt:has-text("Default")'); await page.waitForTimeout(700);
check('back to the default', (await status(B)).notify === null);
await page.keyboard.press('Escape');
await page.click('#open-settings'); await page.waitForSelector('#app-settings', { timeout: 8000 }); await openAllSettings(page); await page.waitForSelector('#sheet:not([hidden]) h3:has-text("Notifications")', { timeout: 8000 }).catch(() => {});
const nsec = page.locator('#sheet .opt:has-text("Only when it needs me")');
check('App Settings lists the levels', await nsec.count() >= 1);
await page.locator('#sheet .opt:has-text("Everything")').first().click(); await page.waitForTimeout(900);
check('App Settings stores the default level', (await req('GET', '/api/push/state')).body.settings?.level === 'all');
check('the device list shows the Mac', await page.locator('#sheet .kv:has-text("Mac") .pill-btn:has-text("Remove")').count() >= 1);
await req('POST', '/api/push/settings', { level: 'asks' });
await page.screenshot({ path: '/tmp/e2e-notify-settings.png' });
// 4. the native app's own push
if (apnsFile) {
	// the desktop page was just used: it would get D's question as a toast (which is right), not a push. A headless close does not
	// reliably fire pagehide (which tells build the tab is gone), so fire it first, as a real tab closing does.
	const gone = async (p) => { await p.evaluate(() => dispatchEvent(new Event('pagehide'))); await p.waitForTimeout(400); await p.close(); };
	await gone(page);
	const app = await browser.newPage({ viewport: { width: 390, height: 844 } });
	await app.addInitScript(() => { window.__native = []; window.webkit = { messageHandlers: { build: { postMessage: (m) => window.__native.push(m) } } }; localStorage.setItem('prefetch', '0'); });
	await app.goto(`${base}/#/s/${B}`); await app.waitForTimeout(2500);
	const asked = await app.evaluate(() => window.__native.map((m) => m.t + (m.action ? ':' + m.action : '')));
	check('app: the page asks the app for its push state', asked.includes('push:state'), asked.join(','));
	const TOKEN = 'cd'.repeat(32);
	await app.evaluate((t) => window.buildNative.push({ status: 'granted', token: t, env: 'development' }), TOKEN); await app.waitForTimeout(800);
	const devs = (await req('GET', '/api/push/state')).body.devices;
	check('app: build keeps the token as an app device', devs.some((d) => d.kind === 'app' && d.device === 'iPhone app'), JSON.stringify(devs));
	await app.goto(`${base}/#/s/${B}`); await app.waitForTimeout(1500);
	await app.evaluate(() => window.buildNative.push({ status: 'granted', token: 'cd'.repeat(32), env: 'development' })); await app.waitForTimeout(500);
	await openBell(app); await app.waitForTimeout(800);
	check('app: the bell sheet says it is on for the iPhone app', await app.locator('#sheet :text("On for this iPhone app.")').count() === 1);
	await gone(app);
	const readA = () => { try { return readFileSync(apnsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
	const D2 = await mk();
	await req('POST', `/api/sessions/${D2}/messages`, { text: ASK });
	const dAsked = await until('D asks', async () => { const s = await status(D2); return s.asks > 0 || s.state === 'requires_action'; }, 120_000);
	check('chat D asked', dAsked);
	if (dAsked) {
		await until('an APNs push for D', () => readA().some((x) => x.msg?.tag === D2), 30_000);
		const a = readA().filter((x) => x.msg?.tag === D2);
		check('one APNs push for D, to the app token, saying it needs him', a.length === 1 && a[0].token === TOKEN && a[0].env === 'development' && /^Needs you/.test(a[0].msg.body) && a[0].msg.url === `/#/s/${D2}`, JSON.stringify(a));
		// 5. the expanded view and Reply (2026-12-13): the push carries the card; answering it the way the app's option button does
		//    (POST /respond with only what the push said) answers the question
		const p = apnsPayload(a[0]?.msg || {}), card = p.build?.card;
		check('the push has the reply category and the question card', p.aps?.category === 'build.chat' && p.build?.sid === D2 && p.build?.kind === 'ask' && card?.reqId && card.options?.length >= 2, JSON.stringify(p.build));
		if (card?.reqId) {
			const r = await req('POST', `/api/sessions/${D2}/respond`, { reqId: card.reqId, answers: { [card.question]: card.options[0] } });
			check('answering from the push is accepted', r.status === 200, JSON.stringify(r));
			check('and the chat no longer waits on it', await until('D answered', async () => { const s = await status(D2); return !(s.asks > 0) && s.state !== 'requires_action'; }, 60_000));
		}
	}
	await req('POST', `/api/sessions/${D2}/stop`).catch(() => {});
}
await browser.close();
// tidy: stop the asking chats' processes
for (const id of [A, C]) await req('POST', `/api/sessions/${id}/stop`).catch(() => {});
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exit(failed ? 1 : 0);
