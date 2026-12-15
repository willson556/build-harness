// node test/e2e-notice-route.mjs <base> — a tapped notification shows its chat in the open page without a new history entry or a
// reload (memory audit 2026-12-14: Safari keeps a full-window snapshot of every history entry for the tab's life; a tab open three
// days held 55 of them in a 5.66 GB process). Calls sw.js routeIn()/inPage() from the worker itself (a notification click cannot be
// faked) and checks: the page answers and shows the chat, history.length and a window marker are unchanged, a page that does not
// answer (no listener) gives false within ~1 s so the worker falls back to navigate(), and a push with its own query is not routed.
import { launch, ctx, check, summary, sleep, waitFor } from './lib/browser.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '11111111-2222-4333-8444-bbbbbbbbbbbb';
const browser = await launch(); const c = await ctx(browser, 'desktop'); const p = await c.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(`${BASE}/#/s/${A}`); await sleep(2500);
const sw = c.serviceWorkers()[0] || await c.waitForEvent('serviceworker', { timeout: 15000 });
await p.evaluate(() => navigator.serviceWorker.ready); await sleep(500);
await p.evaluate(() => { window.__mark = 'kept'; });
const len0 = await p.evaluate(() => history.length);
const routed = await sw.evaluate(async (hash) => { const all = await clients.matchAll({ type: 'window', includeUncontrolled: true }); const cl = all.find((x) => !/\/viz\//.test(x.url)); return routeIn(cl, hash); }, `#/s/${B}`);
check('the page answers the worker', routed === true, String(routed));
await waitFor(() => p.evaluate((b) => location.hash === `#/s/${b}`, B), { timeout: 5000 }).catch(() => {});
check('and shows the chat', await p.evaluate((b) => location.hash === `#/s/${b}`, B), await p.evaluate(() => location.hash));
check('no new history entry', await p.evaluate(() => history.length) === len0, `${len0} -> ${await p.evaluate(() => history.length)}`);
check('no reload (the window marker survives)', await p.evaluate(() => window.__mark) === 'kept');
// a same-origin page with no listener (the visualizer page): no answer, so the worker navigates as before
const q = await c.newPage(); await q.goto(`${BASE}/viz/?demo`); await sleep(1500);
const t0 = Date.now();
const silent = await sw.evaluate(async () => { const all = await clients.matchAll({ type: 'window', includeUncontrolled: true }); const cl = all.find((x) => /\/viz\//.test(x.url)); return cl ? routeIn(cl, '#/s/x') : 'no client'; });
check('a page that does not answer: false within ~1 s (falls back to navigate)', silent === false && Date.now() - t0 < 3000, `${silent} after ${Date.now() - t0} ms`);
const kinds = await sw.evaluate(() => [inPage('/#/s/abc'), inPage('/#/s/abc/ref:1'), inPage('/?recap=2026-W50#/s/abc'), inPage('/'), inPage('https://elsewhere.example/#/s/abc'), inPage('/viz/#/x'), inPage('/#/s/x~y')]);
check('only a plain in-app route the page accepts is routed there (no 1 s wait for one it would refuse)', JSON.stringify(kinds) === JSON.stringify([true, true, false, false, false, false, false]), JSON.stringify(kinds));
check('no page errors', !errs.length, errs.slice(0, 2).join(' | '));
await browser.close(); summary();
