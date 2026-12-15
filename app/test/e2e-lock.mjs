// node test/e2e-lock.mjs [base] — Face ID lock + the danger-approval check + the one push,
// against a THROWAWAY instance started with LOCK_LOCAL=1 and PUSH_STUB_FILE=<file>.
// Base must be http://localhost:<port>: WebAuthn refuses IP addresses as an identity.
import { chromium } from 'playwright';
import { readFileSync, existsSync } from 'node:fs';
import { openAllSettings } from './lib/settings.mjs';
const BASE = process.argv[2] || 'http://localhost:3998';
const STUB = process.argv[3];
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const bare = (p, init) => fetch(BASE + p, init).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
const idle = () => page.waitForFunction(() => /^(idle|asleep)$/.test(document.getElementById('sub').dataset.state) && !document.querySelector('.working'), null, { timeout: 120_000 });
const openSettings = async () => { if (!(await page.locator('#app.drawer-open').count())) await page.click('#menu'); await page.click('#open-settings'); await page.waitForSelector('#app-settings'); await openAllSettings(page); };
const dangerCard = async () => { await page.fill('#input', 'Run exactly this and nothing else: docker volume rm lock-test-volume-does-not-exist'); await page.click('#send'); await page.waitForSelector('.card.danger:not(:has(.done)) .btn.go', { timeout: 60_000 }); return page.locator('.card.danger').last(); };

try {
	check('no passkey yet: API is open', (await bare('/api/sessions?scope=main')).status === 200);
	await page.goto(BASE + '/'); await page.waitForSelector('.welcome');
	check('no lock screen before a passkey exists', !(await page.locator('#lock').isVisible()));

	await openSettings();
	await page.locator('#app-settings .btn.go', { hasText: 'Turn on Face ID' }).click();
	await page.waitForSelector('#app-settings .kv');
	check('passkey registered and listed', /iPhone|A device|Mac/.test(await page.locator('#app-settings .kv b').first().innerText()), await page.locator('#app-settings .kv').first().innerText().then((t) => t.replace(/\n/g, ' · ')));
	const locked = await bare('/api/sessions?scope=main');
	check('API without the cookie is now refused', locked.status === 401 && locked.body.error === 'locked');
	check('streams are refused too', (await fetch(BASE + '/api/feed')).status === 401);
	check('the page shell still loads so the lock screen can show', (await fetch(BASE + '/')).status === 200 && (await fetch(BASE + '/app.js')).status === 200 && (await fetch(BASE + '/js/jobs.js')).status === 200);
	check('uploads are behind the lock', (await fetch(BASE + '/uploads/x/y.png')).status === 401);
	check('nobody can add a passkey without being unlocked', (await bare('/api/auth/register/options', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: '{}' })).status === 401);

	await page.reload(); await page.waitForSelector('.welcome');
	check('this device stays unlocked across a reload (weekly cookie)', !(await page.locator('#lock').isVisible()));
	const cookie = (await ctx.cookies()).find((c) => c.name === 'build_session');
	check('cookie is HttpOnly, SameSite=Strict, ~7 days', cookie?.httpOnly && cookie.sameSite === 'Strict' && cookie.expires - Date.now() / 1000 > 6.9 * 86400, cookie && `${Math.round((cookie.expires - Date.now() / 1000) / 86400)} days`);

	await ctx.clearCookies(); await page.reload();
	await page.waitForSelector('#lock:not([hidden])');
	check('a week later (cookie gone): lock screen', await page.locator('#unlock').isVisible());
	await page.click('#unlock');
	await page.waitForSelector('#lock', { state: 'hidden' });
	check('Face ID unlocks', true);

	// a session, and a danger-list approval
	await page.click((await page.locator('#app.drawer-open').count()) ? '#new' : '.welcome .primary'); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n');
	await page.locator('#sheet .opt', { has: page.locator('b', { hasText: /^Scratch$/ }) }).click();
	await page.waitForFunction(() => location.hash.startsWith('#/s/'));
	if (STUB) { const s = await page.evaluate(async () => (await fetch('/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'BPk', auth: 'a' } }, device: 'test phone' }) })).status); check('a device can sign up for notifications', s === 201); }
	let card = await dangerCard();
	check('button says Approve with Face ID', /Approve with Face ID/.test(await card.locator('.btn.go').innerText()));
	if (STUB) { await page.waitForTimeout(500); const lines = existsSync(STUB) ? readFileSync(STUB, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; const n = lines.at(-1)?.payload; check('the stuck session pushed exactly one notification', lines.length === 1 && /needs your OK/.test(n.title) && /volumes/i.test(n.body) && n.url === `/${await page.evaluate(() => location.hash)}`, n && `${n.title} · ${n.url}`); }
	const id = await page.evaluate(() => location.hash.slice(4));
	const reqId = await page.evaluate(() => null); // the reqId is not in the DOM; go through the API the way an attacker with the cookie would
	const sneaky = await page.evaluate(async (sid) => { const st = await (await fetch(`/api/sessions/${sid}`)).json(); const r = await fetch(`/api/sessions/${sid}/respond`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reqId: st.status.pending[0], decision: 'allow' }) }); return { status: r.status, body: await r.json() }; }, id);
	check('approving without a fresh Face ID check is refused, even with the session cookie', sneaky.status === 401, sneaky.body.error);

	await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
	await card.locator('.btn.go').click(); await page.waitForTimeout(2500);
	check('a failed Face ID approves nothing', (await card.locator('.done').count()) === 0 && (await page.evaluate(async (sid) => (await (await fetch(`/api/sessions/${sid}`)).json()).status.state, id)) === 'requires_action');
	await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: true });
	// the virtual authenticator parks an unverified request instead of failing it; it may finish by itself now
	await card.locator('.done').waitFor({ timeout: 6_000 }).catch(async () => { await card.locator('.btn.go').click(); });
	await card.locator('.done').waitFor({ timeout: 20_000 });
	check('Face ID approves it', /approved/.test(await card.locator('.done').innerText()));
	await idle();

	card = await dangerCard();
	await card.locator('.btn', { hasText: 'Deny' }).click();
	await card.locator('.done').waitFor({ timeout: 20_000 });
	check('Deny needs no Face ID', /denied/.test(await card.locator('.done').innerText()));
	await idle();

	await openSettings();
	await page.locator('#app-settings .kv .pill-btn', { hasText: 'Remove' }).click();
	await page.click('#confirm-ok');
	await page.waitForSelector('#app-settings .btn.go:has-text("Turn on Face ID")');
	check('removing the last passkey turns the lock off', (await bare('/api/sessions?scope=main')).status === 200);
} catch (err) { failed++; console.log(`${ms()} FAIL ${err.message.split('\n')[0].slice(0, 400)}`); await page.screenshot({ path: '/tmp/claude-1000/-home-sean/e71d440d-d6ef-4f18-b682-24323bda5ba1/scratchpad/shots/zz-lock-failure.png' }).catch(() => {}); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 2).join(' | '));
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
