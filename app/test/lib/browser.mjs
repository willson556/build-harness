// Shared bits for the e2e scripts: browser launch, page contexts, a check()/summary() reporter, waitFor().
// Playwright comes from the app's own node_modules (the NAS checkout links the runtime's).
//   import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
//   const browser = await launch();  const page = await (await ctx(browser, 'phone')).newPage();
//   check('it works', ok, 'detail');  ...  await browser.close(); summary();   // exit code 1 when a check failed
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { end } from './end.mjs';
export { end };

// A worktree's node_modules may be the runtime's (no dev deps): fall back to PLAYWRIGHT_DIR, then the main checkout's app/node_modules.
function loadPlaywright() {
	const here = path.join(import.meta.dirname, '..', '..');
	const tries = [process.env.PLAYWRIGHT_DIR, here, path.join(here, '..', '..', '..', 'app')].filter(Boolean);
	let err;
	for (const dir of tries) { try { return createRequire(path.join(dir, 'x.js'))('playwright'); } catch (e) { err ??= e; } }
	throw err;
}
export const { chromium, webkit } = loadPlaywright();

// CHROME_EXE overrides; else the newest ~/.cache/ms-playwright/chromium_headless_shell-*/ build; else Playwright's own default.
export function chromeExe() {
	if (process.env.CHROME_EXE) return process.env.CHROME_EXE;
	const root = path.join(os.homedir(), '.cache/ms-playwright');
	try {
		const dirs = readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => parseInt(b.split('-')[1]) - parseInt(a.split('-')[1]));
		for (const d of dirs) { const exe = path.join(root, d, 'chrome-headless-shell-linux64/chrome-headless-shell'); if (existsSync(exe)) return exe; }
	} catch {}
	return null;
}
export function launch(opts = {}) {
	const executablePath = chromeExe();
	return chromium.launch({ ...(executablePath ? { executablePath } : {}), ...opts });
}

export const VIEWPORTS = {
	phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
	desktop: { viewport: { width: 1280, height: 860 } },
};
export const ctx = (browser, kind = 'desktop', extra = {}) => browser.newContext({ ...VIEWPORTS[kind], ...extra });

let failed = 0;
export const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
export const failures = () => failed;
// prints the verdict and ends the script (1 when a check failed), like the scripts' own tail did, through end() (lib/end.mjs: no
// process.exit(), which can deadlock on Node 26.13); summary({ exit: false }) only sets the exit code
export function summary({ exit = true } = {}) { console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exitCode = failed ? 1 : 0; if (exit) end(process.exitCode); return !failed; }

export const sleep = (n) => new Promise((r) => setTimeout(r, n));
// waitFor(() => cond, {timeout, every}): resolves with the first truthy value, or false on timeout
export async function waitFor(pred, { timeout = 5000, every = 50 } = {}) {
	const deadline = Date.now() + timeout;
	for (;;) {
		const v = await pred();
		if (v) return v;
		if (Date.now() >= deadline) return false;
		await sleep(every);
	}
}
