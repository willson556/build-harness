// node test/e2e-login.mjs [port] [shotsDir] — signing Claude Code back in from the page (2026-10-01).
//
// Boots its OWN throwaway instance, signed out for real: CLAUDE_CONFIG_DIR points at an empty folder
// under /tmp, so a session answers "Not logged in · Please run /login" exactly as it does when the real
// login has expired, costs no tokens, and leaves nothing in ~/.claude. Sean's login is never touched.
//   part 1  lib/login.mjs against the real `claude auth login`: the link is found, a wrong code is refused
//   part 2  the page, with a stand-in for the command (CLAUDE_LOGIN_BIN) so a sign-in can also succeed
// Cleans up after itself (everything lives in one mkdtemp folder).
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.argv[2] || 3994);
const BASE = `http://127.0.0.1:${PORT}`;
const D = mkdtempSync('/tmp/build-login-');
const SHOTS = process.argv[3] || path.join(D, 'shots');
for (const d of ['data', 'scratch', 'projects/alpha', 'claude']) mkdirSync(path.join(D, d), { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));

// Stands in for `claude auth login|status`: same lines the real one prints (2.1.285), a new link per attempt.
const FAKE = path.join(D, 'fake-claude');
writeFileSync(FAKE, `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const marker = path.join(__dirname, 'signed-in'), counter = path.join(__dirname, 'attempts');
const [a, b] = process.argv.slice(2);
if (a === 'auth' && b === 'status') { const ok = fs.existsSync(marker); console.log(JSON.stringify(ok ? { loggedIn: true, email: 'test@example.com', subscriptionType: 'max' } : { loggedIn: false, authMethod: 'none' })); process.exit(ok ? 0 : 1); }
if (a === 'auth' && b === 'login') {
	const n = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0) + 1; fs.writeFileSync(counter, String(n));
	console.log('Opening browser to sign in…');
	console.log("If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&response_type=code&state=attempt" + n);
	process.stdout.write('Paste code here if prompted > ');
	let buf = '';
	process.stdin.on('data', (d) => { buf += d; if (!buf.includes('\\n')) return;
		if (buf.trim() === 'good-code#attempt' + n) { fs.writeFileSync(marker, '1'); console.log('Login successful.'); process.exit(0); }
		console.error('Login failed: Request failed with status code 400'); process.exit(1); });
} else process.exit(2);
`);
chmodSync(FAKE, 0o755);

let server = null, browser = null;
try {
	/* ---- part 1: the real command ---- */
	process.env.CLAUDE_CONFIG_DIR = path.join(D, 'claude'); // inherited by what lib/login.mjs spawns
	const { ClaudeLogin } = await import('../lib/login.mjs');
	const real = new ClaudeLogin();
	const st0 = await real.status();
	check('real `claude auth status` is understood (signed out in the empty config)', st0.known && st0.loggedIn === false, JSON.stringify(st0));
	const first = await real.start();
	check('real `claude auth login` hands over a complete claude.com link', /^https:\/\/claude\.(com|ai)\/\S*oauth\/authorize\?(\S*code_challenge=\S+&\S*state=[\w-]{20,}|[\w-]{30,})$/.test(first.url), first.url.slice(0, 60) + '…' + first.url.slice(-24));
	check('the pending link is reported, so a reopened sheet could show it', (await real.status()).pending === first.url);
	const refused = await real.finish('not-a-real-code#nor-a-state').then(() => null, (e) => e);
	check('a wrong code is refused by Claude and says so plainly', refused && refused.status === 400 && /did not accept that code/.test(refused.message), refused?.message);
	const again = await real.finish('anything').then(() => null, (e) => e);
	check('the finished attempt cannot be reused', again?.status === 410, again?.message);
	const second = await real.start();
	check('starting over gives a different link', second.url !== first.url);
	real.cancel(); await sleep(300);
	check('cancel leaves nothing pending', (await real.status()).pending === null);

	/* ---- part 2: the page ---- */
	server = spawn('node', ['server.mjs'], { cwd: path.join(HERE, '..'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(PORT), DATA_DIR: path.join(D, 'data'), SCRATCH_DIR: path.join(D, 'scratch'), PROJECTS_DIR: path.join(D, 'projects'), RESTRICT_CWD: D, CLAUDE_CONFIG_DIR: path.join(D, 'claude'), CLAUDE_LOGIN_BIN: FAKE, SLEEP_AFTER_MS: '600000' } });
	let log = ''; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
	for (let i = 0; i < 60 && !/build on/.test(log); i++) await sleep(250);
	if (!/build on/.test(log)) throw new Error('server did not start: ' + log.slice(-400));

	browser = await chromium.launch();
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' });
	const page = await ctx.newPage();
	const errors = [];
	page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
	page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
	const shot = (name) => page.screenshot({ path: path.join(SHOTS, name + '.png') });

	await page.goto(BASE + '/');
	await page.waitForSelector('.welcome');
	await page.waitForTimeout(400);
	await page.click((await page.locator('#app.drawer-open').count()) ? '#new' : '.welcome .primary'); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n');
	await page.locator('#sheet .opt', { has: page.locator('b', { hasText: /^Scratch$/ }) }).click();
	await page.waitForFunction(() => location.hash.startsWith('#/s/'));
	await page.fill('#input', 'hello'); await page.click('#send');
	const card = page.locator('.card.needs-login');
	await card.waitFor({ timeout: 60_000 });
	await page.waitForFunction(() => /ready/.test(document.getElementById('sub').textContent) && !document.querySelector('.working'), null, { timeout: 30_000 });
	check('a signed-out reply becomes a Sign in card', /signed out/i.test(await card.locator('.ct').innerText()) && (await card.locator('.btn.go').innerText()) === 'Sign in');
	check('"Please run /login" is not printed as well (as a reply or a red note)', !/Please run \/login/.test(await page.locator('#log').innerText()), (await page.locator('#log').innerText()).replace(/\s+/g, ' ').slice(0, 160));
	await shot('login-1-card');

	await card.locator('.btn.go').click();
	const link = page.locator('#signin a.btn.go');
	await link.waitFor();
	const href1 = await link.getAttribute('href');
	check('the sheet offers the link, opening outside the app', /oauth\/authorize\?.*state=attempt1$/.test(href1) && (await link.getAttribute('target')) === '_blank' && /noopener/.test(await link.getAttribute('rel')), href1);
	const finish = page.locator('#signin .btn.go', { hasText: 'Finish signing in' });
	check('Finish waits for a code', await finish.isDisabled());
	await shot('login-2-sheet');

	await page.fill('#signin input', 'wrong-code');
	await finish.click();
	await page.waitForFunction(() => /state=attempt2$/.test(document.querySelector('#signin a.btn.go')?.getAttribute('href') || ''), null, { timeout: 20_000 });
	check('a refused code says why and brings a new link', /did not accept that code/.test(await page.locator('#signin .note.bad').innerText()) && (await page.locator('#signin input').inputValue()) === '', await page.locator('#signin .note.bad').innerText());
	check('nothing printed "null" or "undefined" in the sheet', !/\b(null|undefined)\b/.test(await page.locator('#sheet').innerText()));
	await shot('login-3-refused');

	await page.fill('#signin input', '  good-code#attempt2 ');
	await page.locator('#signin .btn.go', { hasText: 'Finish signing in' }).click();
	await page.waitForSelector('#sheet', { state: 'hidden', timeout: 20_000 });
	check('the right code signs in: sheet closes, toast names the account', /Signed in as test@example\.com/.test(await page.locator('#toast').innerText()), await page.locator('#toast').innerText());
	await page.waitForFunction(() => document.getElementById('sub').dataset.state === 'asleep', null, { timeout: 10_000 }).catch(() => {});
	check('the idle session was put to sleep, so its next message runs on the new login', (await page.locator('#sub').getAttribute('data-state')) === 'asleep', await page.locator('#sub').innerText());
	await shot('login-4-signed-in');

	await page.reload();
	await page.locator('.card.needs-login').waitFor({ timeout: 20_000 });
	check('read back from disk, the failed reply is still the card', (await page.locator('.card.needs-login').count()) === 1 && !/Please run \/login/.test(await page.locator('#log').innerText()));

	await page.click('#menu'); await page.click('#open-settings');
	await page.waitForFunction(() => /test@example\.com/.test(document.getElementById('claude-account')?.textContent || ''), null, { timeout: 15_000 });
	const acct = await page.locator('#claude-account').innerText();
	check('Settings shows the account and offers to sign in again', /test@example\.com/.test(acct) && /Max plan/.test(acct) && /Sign in again/.test(acct), acct.replace(/\s+/g, ' '));
	await page.waitForFunction(() => !/Checking/.test(document.getElementById('claude-usage')?.textContent || 'Checking'), null, { timeout: 30_000 });
	const usage = await page.locator('#claude-usage').innerText();
	check('with no plan behind the login, Usage says so instead of drawing empty bars', /signed in to a Claude plan/.test(usage) && (await page.locator('#claude-usage .bar').count()) === 0, usage);
	await page.locator('#claude-account').scrollIntoViewIfNeeded();
	await shot('login-5-settings');
	await page.locator('#claude-account .pill-btn').click();
	await page.locator('#signin a.btn.go').waitFor();
	check('"Sign in again" opens the same sheet with a fresh link', /state=attempt3$/.test(await page.locator('#signin a.btn.go').getAttribute('href')));

	const cross = await fetch(BASE + '/api/claude-login/start', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' });
	check('another site cannot start a sign-in', cross.status === 403, String(cross.status));
	check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
} catch (err) { failed++; console.log(`${ms()} FAIL ${err.message.split('\n')[0].slice(0, 300)}`); }

await browser?.close().catch(() => {});
if (server) { server.kill('SIGTERM'); await Promise.race([new Promise((r) => server.on('exit', r)), sleep(9000)]); server.kill('SIGKILL'); }
if (process.argv[3]) rmSync(path.join(D), { recursive: true, force: true }); else console.log(`screenshots: ${SHOTS} (remove ${D} when done)`);
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
