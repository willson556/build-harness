// Generated website passwords end to end on a REAL build desktop: build's own vault_generate / vault_type / vault_report handlers and
// hook (lib/vaulttools.mjs) -> the real vault daemon code, whose vault-exec checks the address bar, clicks and types (build-vault's vaultd.py, run by test/lib/vaultd-repl.py on a temp socket with a
// temp state dir and the fake Bitwarden CLI) -> xdotool -> real Firefox showing a fake website (test/lib/fake-signup-site.mjs).
// Scenario: signup refused by the site's rules -> report rejected -> retry with a fitting policy -> accepted -> login check -> reset
// (old password typed as current, new one generated) -> login check -> a page on another host is refused -> hashes compared:
// what the site stored == what Bitwarden holds, previous kept; the value appears in none of build's or the vault's own records.
// Needs a desktop: DESK=<id> DESK_XAUTH=<file> VAULTD_DIR=<build-vault checkout> node test/e2e-vault-generate-desktop.mjs
// (start one with the desktop_start tool). Firefox's own password generator and saving are off in its profile: with them on, Enter on an
// open "Use a Securely Generated Password" popup would fill a password the vault never saw. Never touches the live vault: everything lives in temp folders.
import { spawn, execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setVaultSocket } from '../lib/vault.mjs';
import { vaultTools, vaultHook } from '../lib/vaulttools.mjs';
import { startSite } from './lib/fake-signup-site.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { DESK, DESK_XAUTH, VAULTD_DIR } = process.env;
if (!DESK || !DESK_XAUTH || !VAULTD_DIR) { console.error('need DESK, DESK_XAUTH and VAULTD_DIR'); process.exitCode = 2; throw new Error('missing env'); }
const DISPLAY = `:${DESK}`, XENV = { PATH: process.env.PATH, DISPLAY, XAUTHORITY: DESK_XAUTH };
const FIREFOX = process.env.FIREFOX || `${process.env.HOME}/.local/opt/firefox/firefox`;
const ID = 'cccccccc-1111-4222-8333-444444444444';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const x = (...args) => new Promise((res, rej) => execFile('xdotool', args, { env: XENV }, (e, o) => (e ? rej(e) : res(String(o).trim()))));
let fails = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) fails++; };
const text = (r) => r.content.map((c) => c.text).join('\n');

// the vault
const vp = spawn('python3', ['-I', path.join(HERE, 'lib/vaultd-repl.py')], { env: { ...process.env, VAULTD_DIR }, stdio: ['pipe', 'pipe', 'inherit'] });
const lines = readline.createInterface({ input: vp.stdout });
const waiting = [];
lines.on('line', (l) => waiting.shift()?.(JSON.parse(l)));
const next = () => new Promise((r) => waiting.push(r));
const repl = async (req) => { const p = next(); vp.stdin.write(JSON.stringify(req) + '\n'); return p; };
const ready = await next();
setVaultSocket(ready.socket);

// the site and Firefox (a throwaway profile: no first-run tabs, no password saving or generating of its own)
const site = await startSite();
const BASE = `http://localhost:${site.port}`;
const prof = mkdtempSync(path.join(tmpdir(), 'ff-vgen-'));
writeFileSync(path.join(prof, 'user.js'), ['signon.rememberSignons", false', 'signon.generation.enabled", false', 'browser.shell.checkDefaultBrowser", false', 'datareporting.policy.dataSubmissionEnabled", false', 'browser.aboutwelcome.enabled", false', 'datareporting.policy.dataSubmissionPolicyBypassNotification", true', 'datareporting.healthreport.uploadEnabled", false', 'toolkit.telemetry.enabled", false', 'browser.startup.homepage_override.mstone", "ignore"', 'startup.homepage_welcome_url", ""', 'startup.homepage_welcome_url.additional", ""', 'datareporting.policy.firstRunURL", ""', 'toolkit.telemetry.reportingpolicy.firstRun", false', 'browser.startup.firstrunSkipsHomepage", true', 'signon.autofillForms", false'].map((l) => `user_pref("${l});`).join('\n') + '\n');
const ff = spawn(FIREFOX, ['--new-instance', '--profile', prof, `${BASE}/signup`], { env: { ...process.env, ...XENV, GDK_BACKEND: 'x11', MOZ_ENABLE_WAYLAND: '0' }, stdio: 'ignore' });

// build's side, as a chat would use it: hook first (the card), then the tool (Ben approved)
const live = { view: { id: ID, cwd: tmpdir(), status: () => ({ title: 'Desktop test of vault_generate' }) }, env: {}, dangerReasons: new Map(),
	mgr: { store: { session: () => ({ origin: 'build' }) }, desktops: { forChat: () => [{ id: DESK }], get: (id) => ({ id }), env: () => ({ DISPLAY, XAUTHORITY: DESK_XAUTH }) } } };
const tools = Object.fromEntries(vaultTools(live).map((t) => [t.name, t]));
let n = 0;
async function call(name, input) {
	const id = `toolu_${++n}`;
	const h = await vaultHook(live, { hook_event_name: 'PreToolUse', tool_name: `mcp__build__${name}`, tool_use_id: id, tool_input: input });
	const d = h?.hookSpecificOutput?.permissionDecision;
	if (d === 'deny') return { denied: h.hookSpecificOutput.permissionDecisionReason };
	return { asked: d === 'ask', card: h?.hookSpecificOutput?.permissionDecisionReason, out: text(await tools[name].handler(input, { _meta: { 'claudecode/toolUseId': id } })) };
}
const NAME = 'sites/localhost/ben';
// wait until Firefox shows `title` (the window title; the page check itself then decides)
async function waitTitle(title, ms = 20_000) {
	const end = Date.now() + ms;
	while (Date.now() < end) { try { if ((await x('getactivewindow', 'getwindowname')).startsWith(title)) return true; } catch {} await sleep(300); }
	return false;
}
// the fake site's field i, where Claude would click from a screenshot (test/lib/fake-signup-site.mjs places them)
const FIELD = (i) => [220, 277 + 80 * i];
// type a password with build's vault_type: it checks the address bar, clicks the field and types
const typePw = (which, i) => call('vault_type', { name: NAME, ...(which ? { which } : {}), click: FIELD(i), delay_ms: 20, reason: 'desktop test' });
const user = async () => { const [cx, cy] = FIELD(0); await x('mousemove', '--sync', String(cx), String(cy), 'click', '1'); await x('type', 'ben'); };
const go = async (url) => { await x('key', 'ctrl+l'); await sleep(200); await x('type', '--delay', '10', url); await x('key', 'Return'); };
let submitted = 0;
const submit = async () => { submitted = site.log.length; await x('key', 'Return'); };
// wait for the site to answer the form just submitted (its own log), up to 20 s
const posted = async (want) => { const t0 = Date.now(); while (Date.now() - t0 < 20_000 && site.log.length <= submitted) await sleep(100); const l = site.log.at(-1); console.log(`      site: ${l} after ${Date.now() - t0} ms`); return site.log.length > submitted && l === want; };

try {
	check(await waitTitle('Create your account', 30_000), 'Firefox shows the signup page');
	await x('search', '--sync', '--onlyvisible', '--class', 'firefox', 'windowactivate', '--sync');
	await go(`${BASE}/signup?again=1`); await sleep(3000); // load again with the window focused, so the page's autofocus lands with the window focused, so the page's autofocus lands
	// 1. default policy (24 characters, symbols): the site refuses it
	let g = await call('vault_generate', { site: 'localhost', username: 'ben', reason: 'test signup' });
	check(g.asked && /make a new password/.test(g.card) && /Site: localhost/.test(g.card), 'generate asks Ben with a card naming the site');
	check(/PENDING/.test(g.out), 'generate made a pending password');
	await user(); // the username is not secret
	const t = await typePw('pending', 1); check(/Typed the new \(pending\) password/.test(t.out), 'typed the pending password into New password (address checked, field clicked)');
	await typePw('pending', 2); await submit();
	check(await posted('/signup: Signup failed'), 'the site refused the default policy');
	check(/Nothing changed/.test((await call('vault_report', { name: NAME, outcome: 'rejected', reason: 'site rules: 12-16 chars, symbols ! #' })).out), 'report rejected');
	// 2. retry with the site's rules
	await go(`${BASE}/signup?try=2`); await waitTitle('Create your account');
	g = await call('vault_generate', { site: 'localhost', username: 'ben', policy: { length: 16, symbols: '!#' }, reason: 'retry with the site rules' });
	check(/try 2/.test(g.out), 'second attempt');
	await user(); await typePw('pending', 1); await typePw('pending', 2); await submit();
	check(await posted('/signup: Account created'), 'the site accepted the new password');
	check(/now current/.test((await call('vault_report', { name: NAME, outcome: 'accepted' })).out), 'report accepted');
	// 3. log in with it
	await go(`${BASE}/login`); await waitTitle('Sign in');
	await user(); await typePw(undefined, 1); await submit();
	check(await posted('/login: Signed in'), 'login with the current (new) password works');
	await call('vault_report', { name: NAME, outcome: 'login_ok' });
	// 4. reset: old as current, new generated
	await go(`${BASE}/reset?user=ben`); await waitTitle('Change password');
	const noReplace = await call('vault_generate', { site: 'localhost', username: 'ben', policy: { length: 16, symbols: '!#' } });
	check(Boolean(noReplace.denied) && /replace/.test(noReplace.denied), 'without replace: refused (the account has a password)');
	g = await call('vault_generate', { site: 'localhost', username: 'ben', policy: { length: 16, symbols: '!#' }, replace: true, reason: 'test reset' });
	check(/REPLACES/.test(g.card), 'the reset card says it replaces the current password');
	await typePw(undefined, 0); await typePw('pending', 1); await typePw('pending', 2); await submit();
	check(await posted('/reset: Password changed'), 'reset accepted by the site');
	await call('vault_report', { name: NAME, outcome: 'accepted' });
	await go(`${BASE}/login`); await waitTitle('Sign in');
	await user(); await typePw(undefined, 1); await submit();
	check(await posted('/login: Signed in'), 'login with the reset password works');
	await call('vault_report', { name: NAME, outcome: 'login_ok' });
	// 5. another host: refused before anything is typed
	await go(`http://127.0.0.1:${site.port}/login`); await waitTitle('Sign in'); // same title as the real login page, right after navigating: the case the session-file check got wrong
	const before = site.log.length;
	const wrong = await typePw(undefined, 1);
	console.log(`      tool said: ${wrong.out || wrong.denied}`);
	check(/did not type it: the page in front is 127\.0\.0\.1, not localhost/.test(wrong.out), 'a page on another host is refused');
	check(site.log.length === before, 'nothing was submitted there');
	// 6. what everyone holds
	const item = await repl({ op: '_item', name: NAME });
	const users = (await (await fetch(`${BASE}/state`)).json()).users;
	check(item.password && item.password === users.ben, "the site's password is the one in Bitwarden");
	check(Boolean(item.fields['build-vault: previous password']) && item.fields['build-vault: previous password'] !== item.password, 'the previous password is kept in Bitwarden');
	check(Object.keys(item.fields).some((k) => k.startsWith('build-vault: rejected')), 'the rejected first attempt is kept');
	check(item.uris[0] === 'https://localhost/' && item.username === 'ben', 'the item has the site and username');
	const scan = await repl({ op: '_scan' });
	check(scan.checked > 0 && scan.hits.length === 0, `no generated value in the vault's own files (${scan.checked} values checked)`);
	const audit = await repl({ op: 'audit', name: NAME, limit: 100 });
	console.log(`audit: ${audit.rows.length} rows: ${[...new Set(audit.rows.map((r) => `${r.op}:${r.decision || r.detail}`))].slice(0, 12).join(', ')}`);
	await x('key', 'ctrl+l'); // leave a harmless screenshot target
} catch (e) { console.log(`FAIL  ${e.message}`); fails++; }
finally {
	ff.kill('SIGTERM'); await sleep(800); rmSync(prof, { recursive: true, force: true });
	await site.close(); vp.stdin.end(); setVaultSocket(null);
	console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
	process.exitCode = fails ? 1 : 0;
}
