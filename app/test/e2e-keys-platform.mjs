// node test/e2e-keys-platform.mjs [base]: keys on every platform and layout (js/keys.js; Ben's task board, 2026-12-13, Windows
// compatibility). base: a THROWAWAY instance that lists real conversations read-only; nothing is sent. Runs as Linux/Windows
// (Ctrl) and with navigator.platform = MacIntel. Layouts and IMEs cannot be switched in headless Chromium, so those keys are
// dispatched as the events the browsers send (key = the character, code = the QWERTY position, keyCode 229 for an IME).
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
import { execFileSync } from 'node:child_process';
// a base URL, or (from smoke) a bare port: then a throwaway instance of this tree is started on it and stopped at the end
const arg = process.argv[2] || '';
let BASE = arg, D = '';
if (!/^https?:/.test(arg)) {
	const out = execFileSync(new URL('./instance.sh', import.meta.url).pathname, ['start', ...(arg ? [`TEST_PORT=${arg}`] : [])], { encoding: 'utf8' });
	BASE = /BASE=['"]?([^'"\s;]+)/.exec(out)?.[1]; D = /\bD=['"]?([^'"\s;]+)/.exec(out)?.[1] || '';
}
const browser = await chromium.launch({ executablePath: SHELL_EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(mac) {
	const tag = mac ? 'mac' : 'win/linux';
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	if (mac) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }));
	const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
	let sent = 0; await page.route('**/api/**', (r) => { const m = r.request().method(); if (m === 'POST' && /send|message|outbox/.test(r.request().url())) { sent++; return r.fulfill({ json: {} }); } if (m === 'PATCH') return r.fulfill({ json: {} }); return r.continue(); });
	// fire a keydown as a browser would; returns { prevented, seen } (seen: a bubble listener on the window got it)
	const key = (sel, init) => page.evaluate(([sel, init]) => {
		const t = sel ? document.querySelector(sel) : document.body; if (sel) t.focus(); else document.activeElement?.blur(); // the page puts the focus back in the message box on its own
		let seen = false; const spy = (e) => { if (e.code === init.code) seen = true; }; addEventListener('keydown', spy);
		const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }); t.dispatchEvent(e);
		removeEventListener('keydown', spy); return { prevented: e.defaultPrevented, seen };
	}, [sel, init]);
	await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(800);
	const id = await page.$eval('.srow[data-id]', (r) => r.dataset.id);
	await page.locator(`.srow[data-id="${id}"]`).first().click(); await page.waitForFunction((id) => location.hash === `#/s/${id}`, id); await sleep(800);

	// IME: Safari's composition-ending Enter (keyCode 229, isComposing false) and Chrome/Firefox's (isComposing true) never send
	await page.locator('#input').fill('にほんご');
	const s1 = await key('#input', { key: 'Enter', code: 'Enter', keyCode: 229 });
	const s2 = await key('#input', { key: 'Enter', code: 'Enter', isComposing: true });
	await sleep(400);
	check(`${tag}: an Enter that ends an IME composition does not send`, !s1.seen && !s2.seen && sent === 0 && (await page.inputValue('#input')) === 'にほんご', JSON.stringify({ s1, s2, sent }));
	await page.locator('#input').fill('');

	// letters by the character typed: AZERTY's M key is code Semicolon; its KeyM position types a comma
	await page.evaluate(() => document.activeElement?.blur());
	const findShown = () => page.evaluate(() => !document.getElementById('findbar').hidden);
	await key(null, { key: 'f', code: 'KeyE', ctrlKey: true }); await sleep(300); // Dvorak-ish: the key labelled F is elsewhere
	check(`${tag}: Ctrl + the key that types f finds, wherever it sits`, await findShown());
	await page.keyboard.press('Escape'); await sleep(700); /* Esc Esc within 500 ms is the rewind picker */ await page.evaluate(() => document.activeElement?.blur());
	await key(null, { key: 'а', code: 'KeyF', ctrlKey: true }); await sleep(300); // Russian: no Latin letter, the position decides
	check(`${tag}: a non-Latin layout falls back to the key's position`, await findShown());
	await page.keyboard.press('Escape'); await sleep(700); /* Esc Esc within 500 ms is the rewind picker */ await page.evaluate(() => document.activeElement?.blur());
	const q = await key(null, { key: 'q', code: 'KeyF', ctrlKey: true }); await sleep(300); // AZERTY/Dvorak: the F position types another letter
	check(`${tag}: the F position typing another letter is not Ctrl+F`, !(await findShown()) && !q.prevented);

	// end of the chat: ⌘↓ on a Mac, Ctrl+End elsewhere (Win+↓ is Windows' minimise)
	await page.evaluate(() => document.activeElement?.blur()); await sleep(300);
	const end = await key(null, mac ? { key: 'ArrowDown', code: 'ArrowDown', metaKey: true } : { key: 'End', code: 'End', ctrlKey: true });
	const other = await key(null, mac ? { key: 'End', code: 'End', ctrlKey: true } : { key: 'ArrowDown', code: 'ArrowDown', metaKey: true });
	check(`${tag}: ${mac ? '⌘↓' : 'Ctrl+End'} goes to the end of the chat, the other platform's key does not`, end.prevented && !other.prevented, JSON.stringify({ end, other }));

	// a Mac layout that types [ with ⌥5 (German): in the message box it is a character, not "chat 5"; US ⌥5 (∞) still switches
	if (mac) {
		const before = await page.evaluate(() => location.hash);
		const de = await key('#input', { key: '[', code: 'Digit5', altKey: true }); await sleep(300);
		check('mac: ⌥5 typing [ in the message box is left to the layout', !de.prevented && (await page.evaluate(() => location.hash)) === before, JSON.stringify(de));
		const us = await key('#input', { key: '∞', code: 'Digit5', altKey: true }); await sleep(300);
		check('mac: ⌥5 typing ∞ (US) is still the shortcut', us.prevented);
	}

	// labels: symbols on a Mac, words elsewhere; Ctrl+Esc has a Windows-safe second key
	await page.evaluate(() => { document.activeElement?.blur(); document.getElementById('sheet').hidden || document.querySelector('#sheet .sheet-close')?.click(); }); await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', code: 'Slash', shiftKey: true, bubbles: true, cancelable: true }))); await sleep(500); // dispatched on the page: a real key with nothing focused can race the focus return into the message box under load (2026-12-16)
	const keys = await page.evaluate(() => [...document.querySelectorAll('#sheet .krow kbd')].map((k) => k.textContent));
	check(`${tag}: shortcut list labels`, mac ? keys.includes('⌃Esc') && keys.includes('⌘↓') && keys.includes('⌃F') : keys.includes('Ctrl+Esc  Ctrl+Shift+Backspace') && keys.includes('Ctrl+End') && keys.includes('Ctrl+F') && !keys.some((k) => k.includes('⌃') || k.includes('Win+')), keys.slice(0, 6).join(' | '));
	check(`${tag}: no page errors`, !errors.length, errors.join('; '));
	await ctx.close();
}
await run(false); await run(true);
await browser.close();
if (D) execFileSync(new URL('./instance.sh', import.meta.url).pathname, ['stop', D], { stdio: 'ignore' });
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exitCode = failed ? 1 : 0;
