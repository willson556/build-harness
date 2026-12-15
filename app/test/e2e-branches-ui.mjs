// node test/e2e-branches-ui.mjs <base> — needs a chat with branches (run e2e-branches.mjs first against the same throwaway instance)
import { chromium } from 'playwright';
const BASE = process.argv[2], exe = process.env.CHROME;
const api = async (p) => (await fetch(BASE + p)).json();
const list = (await api('/api/sessions?scope=main&limit=100')).sessions;
const root = list.find((s) => !s.parentId && list.some((c) => c.parentId === s.id));
const last = (await api(`/api/sessions/${root.id}/branches`)).points.at(-1); // the last row of the strip
const parent = { id: root.id }, child = { id: last.members[1].id };
let failed = 0; const check = (n, ok) => { if (!ok) failed++; console.log(ok ? 'ok  ' : 'FAIL', n); };
const b = await chromium.launch({ executablePath: exe }); const pg = await b.newPage({ viewport: { width: 1200, height: 800 } });
await pg.goto(`${BASE}/#/s/${parent.id}`); await pg.waitForSelector('.user[data-uuid]', { timeout: 15000 });
await pg.waitForSelector('.user .brnav.inl', { timeout: 8000 });
check('control on the message itself', (await pg.locator('.user .brnav.inl').count()) >= 1);
check('strip hidden on the original chat', await pg.locator('#brbar').isHidden());
await pg.click('#titlebox'); await pg.waitForSelector('.setsheet .brsec .brnav');
check('settings sheet lists the branches, 1/2', /1\/2/.test(await pg.textContent('.setsheet .brsec')));
await pg.click('.setsheet .brsec .brrow:last-child .brnav button:last-child');
await pg.waitForFunction((id) => location.hash === `#/s/${id}`, child.id);
await pg.waitForSelector('#brbar:not([hidden])', { timeout: 8000 });
check('strip shows on the branch: 2/2', /Branch at message 2/.test(await pg.textContent('#brbar')) && /2\/2/.test(await pg.textContent('#brbar')));
await pg.screenshot({ path: process.env.SHOT || '/tmp/branches.png' });
await pg.click('#brbar .brrow:last-child .brnav button:first-child'); await pg.waitForFunction((id) => location.hash === `#/s/${id}`, parent.id);
check('and back to the parent', true);
await b.close(); process.exit(failed ? 1 : 0);
