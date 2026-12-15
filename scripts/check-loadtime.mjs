#!/usr/bin/env node
// Rule 6 of the architecture guards: page modules (public/js/*.js and what they import) do nothing at load.
// It EVALUATES every module in a node:vm context whose browser globals are recording Proxies, and fails on any touch at load
// (a get, call, construct or set of document, window, navigator, fetch, a timer, an observer, EventSource, ...), plus a module that
// throws at load, a browser global that was overwritten (onresize = f) or a new global. Work that is deferred (an initX(ctx) that
// app.js calls) never runs here, so it is free; anything that runs while the module loads (an IIFE, a call to a local helper,
// a top-level await, a promise callback queued at load) is seen, whatever its shape.
// An exception is a line listed under "allow" in scripts/arch-baseline.json: {file, text: the whole trimmed source line, reason}.
// An entry that excuses nothing is an error. Gaps: a top-level await of a helper that touches nothing is not a touch.
// Usage: node scripts/check-loadtime.mjs [--root DIR] [--baseline FILE]   (re-runs itself with --experimental-vm-modules)
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (!vm.SourceTextModule) {
	const r = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
	process.exitCode = r.status ?? 1;
} else await main();

async function main() {
	const args = process.argv.slice(2);
	const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
	const root = path.resolve(opt('--root') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
	const baselineFile = path.resolve(opt('--baseline') || path.join(root, 'scripts', 'arch-baseline.json'));
	const pub = path.join(root, 'app/public'), jsDir = path.join(pub, 'js');
	if (!fs.existsSync(jsDir)) { console.log('check-loadtime: ok (no page modules)'); return; }
	let allow = [];
	if (fs.existsSync(baselineFile)) { try { allow = JSON.parse(fs.readFileSync(baselineFile, 'utf8')).allow || []; } catch (e) { console.error(`check-loadtime: cannot read ${baselineFile}: ${e.message}`); process.exitCode = 1; return; } }
	const mods = fs.readdirSync(jsDir).filter((n) => n.endsWith('.js')).sort().map((n) => path.join(jsDir, n));
	const BROWSER = ['document', 'window', 'self', 'top', 'parent', 'localStorage', 'sessionStorage', 'location', 'history', 'navigator', 'fetch', 'setTimeout', 'setInterval',
		'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'queueMicrotask', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'matchMedia',
		'getComputedStyle', 'getSelection', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'EventSource', 'WebSocket', 'Worker', 'SharedWorker', 'IntersectionObserver',
		'MutationObserver', 'ResizeObserver', 'PerformanceObserver', 'BroadcastChannel', 'Notification', 'Image', 'Audio', 'AudioContext', 'customElements', 'indexedDB', 'caches',
		'performance', 'crypto', 'screen', 'visualViewport', 'onresize', 'onload', 'onerror', 'onmessage', 'onhashchange', 'onpopstate', 'onbeforeunload', 'onpagehide', 'onfocus', 'onblur', 'onscroll',
		'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'XMLHttpRequest', 'DOMParser', 'MediaRecorder', 'MessageChannel', 'open', 'alert', 'confirm', 'prompt', 'postMessage', 'scrollTo'];
	// pure helpers a module may use at load: the real ones, not recorded
	const PURE = { URL, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, structuredClone, AbortController, Blob, FormData, Headers, Response, Request };
	const touches = new Map();   // "file:line" -> Set of descriptions
	const where = () => {
		const st = new Error().stack.split('\n').slice(2).find((l) => l.includes(jsDir) || l.includes(pub)) || '';
		const m = st.match(/\((.*?):(\d+):\d+\)$/) || st.match(/at (.*?):(\d+):\d+$/);
		return m ? [m[1], Number(m[2])] : ['?', 0];
	};
	const note = (what) => { const [f, l] = where(); const k = `${f}:${l}`; if (!touches.has(k)) touches.set(k, new Set()); touches.get(k).add(what); };
	const rec = (name) => new Proxy(function () {}, {
		get(t, k) { if (k === Symbol.toPrimitive) return () => ''; if (k === 'then' || typeof k === 'symbol') return undefined; note(`get ${name}.${String(k)}`); return rec(`${name}.${String(k)}`); },
		set(t, k) { note(`set ${name}.${String(k)}`); return true; },
		apply() { note(`call ${name}()`); return rec(`${name}()`); },
		construct() { note(`new ${name}`); return rec(`new ${name}`); },
		has() { return true; },
	});
	const g = {}, orig = {};
	for (const n of BROWSER) g[n] = orig[n] = rec(n);
	g.console = console; Object.assign(g, PURE);
	const context = vm.createContext(g);
	const cache = new Map();
	const load = (file) => { if (!cache.has(file)) cache.set(file, new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { context, identifier: file })); return cache.get(file); };
	const resolve = (spec, from) => (spec.startsWith('/') ? path.join(pub, spec) : path.resolve(path.dirname(from), spec));
	const problems = [];
	for (const f of mods) {
		try { const m = load(f); if (m.status === 'unlinked') await m.link((spec, ref) => load(resolve(spec, ref.identifier))); if (m.status === 'linked') { let t; const r = await Promise.race([m.evaluate().then(() => 'done'), new Promise((res) => { t = setTimeout(() => res('hung'), 300); })]); clearTimeout(t); if (r === 'hung') problems.push(`${path.relative(root, f)} has a top-level await that does not settle at load`); } }
		catch (e) { problems.push(`${path.relative(root, f)} threw while loading: ${String(e?.message || e).split('\n')[0]} (a page module must load with nothing but its own imports)`); }
	}
	for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));   // microtasks and timers' first turn queued at load
	for (const n of Object.keys(g)) if (n !== 'console' && !(n in PURE) && g[n] !== orig[n]) problems.push(`a module assigned the global ${n} at load`);
	// the allow list: a whole trimmed source line excuses the touches on it
	const lineText = (file, line) => { try { return fs.readFileSync(file, 'utf8').split('\n')[line - 1]?.trim() ?? ''; } catch { return ''; } };
	const used = new Set();
	for (const [k, set] of touches) {
		const i = k.lastIndexOf(':'), file = k.slice(0, i), line = Number(k.slice(i + 1)), rel = path.relative(root, file);
		const text = lineText(file, line);
		const hit = allow.findIndex((a) => a.file === rel && a.text === text);
		if (hit >= 0) { used.add(hit); continue; }
		const own = [...set];
		if (own.length) problems.push(`${rel}:${line} touches ${own.slice(0, 3).join(', ')} at load: put it in an initX(ctx) that app.js calls, or inside a function (page modules do nothing at load; to keep a deliberate pure read, list the whole line under "allow" in scripts/arch-baseline.json with the reason)`);
	}
	allow.forEach((a, i) => { if (!used.has(i)) problems.push(`allow entry for ${a.file} matches nothing (${JSON.stringify(a.text)}): remove it from scripts/arch-baseline.json`); });
	for (const p of problems) console.error('check-loadtime: ' + p);
	if (problems.length) { console.error(`check-loadtime: ${problems.length} violation(s)`); process.exitCode = 1; }
	else console.log(`check-loadtime: ok (${mods.length} modules evaluated)`);
}
