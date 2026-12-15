// Meeting mode speakers in a real page (throwaway instance + the real meeting-svc): a fake microphone plays several voices,
// the panel must show distinct colour-coded speakers, renaming one relabels its lines, Summarize ends the meeting and
// leaves the write-up request in the chat. Usage: node app/test/e2e-meeting-speakers.mjs <base> <fake-mic.wav> [min speakers]
import { chromium } from 'playwright';
import os from 'node:os';

const [base, wav, minSpk = '3'] = process.argv.slice(2);
if (!base || !wav) { console.error('usage: e2e-meeting-speakers.mjs <base> <fake-mic.wav> [min speakers]'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const api = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return r.json(); };

const sessions = await api('GET', '/api/projects').catch(() => null);
const cwd = process.env.TEST_CWD || sessions?.projects?.find((p) => p.name === 'Scratch')?.path;
const { id } = await api('POST', '/api/sessions', cwd ? { cwd } : {});
await api('PATCH', `/api/sessions/${id}`, { meeting: true });

const browser = await chromium.launch({
	executablePath: `${os.homedir()}/.cache/ms-playwright/chromium_headless_shell-1217/chrome-headless-shell-linux64/chrome-headless-shell`,
	args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`, '--autoplay-policy=no-user-gesture-required']
});
const ctx = await browser.newContext({ permissions: ['microphone'] });
const page = await ctx.newPage();
page.on('dialog', (d) => (d.type() === 'prompt' ? d.accept('Ana') : d.accept()));
await page.goto(`${base}/#/s/${id}`);
const frame = page.frameLocator('#meeting iframe');
await frame.locator('#mic').click();
const t0 = Date.now();
let n = 0;
while (Date.now() - t0 < 120_000) { n = await frame.locator('.ln').count(); if (n >= 8) break; await page.waitForTimeout(1000); }
const rows = await frame.locator('.ln b').evaluateAll((bs) => bs.map((b) => ({ who: b.textContent, spk: b.dataset.spk, color: b.style.color })));
console.log(rows.map((r) => r.who).join(' | '));
const spks = new Set(rows.map((r) => r.spk).filter(Boolean));
check('lines arrived', n >= 8, `${n} lines in ${Math.round((Date.now() - t0) / 1000)} s`);
check(`at least ${minSpk} speakers`, spks.size >= Number(minSpk), `${spks.size}`);
check('colours differ per speaker', new Set(rows.filter((r) => r.spk).map((r) => r.color)).size === spks.size);

// rename the first speaker
const first = rows.find((r) => r.spk);
await frame.locator(`.ln b[data-spk="${first.spk}"]`).first().click();
await page.waitForTimeout(1500);
const after = await frame.locator(`.ln b[data-spk="${first.spk}"]`).evaluateAll((bs) => bs.map((b) => b.textContent));
check('rename relabels every line of that speaker', after.length > 0 && after.every((w) => w === 'Ana'), after.join(','));

// Summarize: the panel goes away and the request is in the chat
await frame.locator('#end').click();
await page.waitForSelector('#meeting iframe', { state: 'detached', timeout: 60_000 }).catch(() => {});
check('panel closed', (await page.locator('#meeting iframe').count()) === 0);
await page.waitForFunction(() => document.body.innerText.includes('The meeting has ended'), null, { timeout: 30_000 }).catch(() => {});
check('summary request in the chat', (await page.locator('body').innerText()).includes('The meeting has ended'));
const st = await api('GET', `/api/sessions/${id}`);
check('meeting flag off', !(st.meeting ?? st.status?.meeting));
await page.screenshot({ path: '/tmp/e2e-meeting-speakers.png' });
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall ok'); console.log('session', id);
process.exit(failed ? 1 : 0);
