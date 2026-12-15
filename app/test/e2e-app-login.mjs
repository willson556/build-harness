// The Android sign-in confirmation page in a real browser (headless Chromium): Continue must reach the 302 with `enc=` (the review found
// `referrer-policy: no-referrer` made the POST carry `Origin: null` and both origin checks refused it), Cancel must not hand anything over.
// Usage: node app/test/e2e-app-login.mjs <base url of a throwaway instance>   (a buildvoice:// navigation cannot load: the 302 is read from the response)
import { createRequire } from 'node:module';
import { createECDH } from 'node:crypto';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR ? `${process.env.PLAYWRIGHT_DIR}/playwright` : 'playwright');
const BASE = process.argv[2]; let bad = 0;
const check = (ok, what, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${extra ? '  · ' + extra : ''}`); if (!ok) bad++; };
const eph = () => { const e = createECDH('prime256v1'); e.generateKeys(); return e.getPublicKey().toString('base64url'); };
const browser = await chromium.launch({ executablePath: SHELL_EXE, args: ['--no-sandbox'] });
async function run(name, click) {
	const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36' });
	await ctx.addCookies([{ name: 'access_token', value: 'aaa.bbb.ccc', url: BASE }]);
	const page = await ctx.newPage(); const seen = [];
	page.on('response', (r) => { if (r.url().includes('/api/app/login/confirm')) seen.push({ status: r.status(), loc: r.headers().location || '' }); });
	await page.goto(`${BASE}/api/app/login?state=st_${name}&platform=android&key=${eph()}`);
	check((await page.locator('h1').textContent()).includes('Sign in to the Build Android app on this device?'), `${name}: the confirmation page shows`);
	check((await page.locator('button').allTextContents()).join('|') === 'Continue|Cancel', `${name}: Continue and Cancel`);
	await page.locator(`button:has-text("${click}")`).click().catch(() => {});
	await page.waitForTimeout(1500);
	await ctx.close(); return { seen, page };
}
const go = await run('continue', 'Continue');
check(go.seen.length === 1 && go.seen[0].status === 302, 'Continue: the POST answers 302', JSON.stringify(go.seen));
check(/^buildvoice:\/\/auth\?state=st_continue&name=access_token&enc=[\w-]+$/.test(go.seen[0]?.loc || ''), 'Continue: Location is buildvoice://auth with enc and no plain token', (go.seen[0]?.loc || '').slice(0, 90));
const no = await run('cancel', 'Cancel');
check(no.seen.length === 1 && no.seen[0].status === 200 && !no.seen[0].loc, 'Cancel: 200 and no redirect', JSON.stringify(no.seen));
await browser.close();
console.log(bad ? `${bad} FAILED` : 'all passed'); process.exitCode = bad ? 1 : 0;
