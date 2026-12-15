// scripts/check-loadtime.mjs: a page module that touches the browser while it loads fails, in every shape; code that only runs
// later (inside a function an initX calls), strings, comments and parameter defaults pass; the allow list excuses one whole line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHECK = path.join(REPO, 'scripts/check-loadtime.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'check-loadtime-test-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });
let n = 0;
function tree(src, baseline, extra = {}) {
	const root = path.join(TMP, 't' + (n++));
	fs.mkdirSync(path.join(root, 'app/public/js'), { recursive: true });
	fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
	fs.writeFileSync(path.join(root, 'app/public/js/a.js'), src);
	for (const [f, s] of Object.entries(extra)) fs.writeFileSync(path.join(root, 'app/public/js', f), s);
	if (baseline) fs.writeFileSync(path.join(root, 'scripts/arch-baseline.json'), JSON.stringify(baseline));
	return root;
}
const run = (root) => { const r = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', CHECK, '--root', root], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };

const BAD = {
	listener: 'document.addEventListener("x", () => {});', bareListener: 'addEventListener("x", () => {});', interval: 'setInterval(() => {}, 5);',
	timeout: 'setTimeout(() => {}, 5);', raf: 'requestAnimationFrame(() => {});', fetch: 'fetch("/x");', apiLike: 'await fetch("/x");',
	observer: 'new IntersectionObserver(() => {});', resizeObs: 'new ResizeObserver(() => {});', mutationObs: 'new MutationObserver(() => {});', perfObs: 'new PerformanceObserver(() => {});',
	querySel: 'const el = document.querySelector("#x");', byId: 'const $ = (i) => document.getElementById(i); const el = $("send");',
	ls: 'const v = localStorage.getItem("a");', ss: 'sessionStorage.setItem("a", 1);', loc: 'const l = location.hash;', hist: 'history.replaceState(null, "", "#x");',
	title: 'document.title = "x";', tplTitle: 'const s = `${document.title}`;', globalThisDoc: 'globalThis.document.title = "x";', winProp: 'const w = window.innerWidth;',
	arrowIife: '(() => { document.addEventListener("x", () => {}); })();', fnIife: '(function () { setInterval(() => {}, 9); })();',
	asyncIife: '(async () => { await fetch("/x"); })();', exportDefaultIife: 'export default (() => { setInterval(() => {}, 9); })();',
	boot: 'function boot() { document.addEventListener("x", () => {}); } boot();', constBoot: 'const boot = () => { setTimeout(() => {}, 1); }; boot();',
	tlaHelper: 'const h = async () => { document.title = "x"; }; await h();', tlaImport: 'await import("/js/b.js");', tlaPromise: 'await new Promise((r) => setTimeout(r));',
	thenDom: 'Promise.resolve().then(() => { document.title = "x"; });', loadPromise: 'new Promise((r) => addEventListener("load", r));', forEach: '["a"].forEach(() => { document.title = "x"; });',
	microtask: 'queueMicrotask(() => { document.title = "x"; });', eventSource: 'new EventSource("/x");', sw: 'navigator.serviceWorker.register("/sw.js");',
	classStatic: 'class K { static { document.title = "x"; } }', noSemi: 'const f = () => 1\nsetInterval(f, 5);', ternary: 'const f = true ? () => 1 : () => 2; setInterval(f, 5);',
	ifBlock: 'if (1) { setInterval(() => {}, 5); }', regexThenCode: 'const re = /window.x/; setInterval(() => {}, 5);', onresize: 'onresize = () => {};',
	throws: 'null.x;', newGlobal: 'leaked = 1;',
};
test('every load-time shape fails', () => {
	for (const [label, src] of Object.entries(BAD)) {
		const r = run(tree(src + '\n', null, { 'b.js': 'export const b = 1;\n' })); assert.equal(r.code, 1, `${label}: ${r.out}`);
	}
});
test('a module reached only through an import is checked too', () => {
	const r = run(tree('import { b } from "/js/b.js"; export const a = b;\n', null, { 'b.js': 'export const b = 1; document.title = "x";\n' }));
	assert.equal(r.code, 1, r.out); assert.match(r.out, /b\.js:1/);
});
test('deferred work, strings, comments and parameter defaults pass', () => {
	const src = [
		'// setTimeout(f) at load in a comment', 'const s = "fetch(x) window.x";', 'const t = `document.title ${1 + 1}`;', 'const re = /window.x/; const IOS = /iPhone/.test("x");',
		'export async function api(m, u) { return fetch(u); }', 'class K { m() { setTimeout(() => {}); } static f = 1; }',
		'export const on = (f) => window.addEventListener("x", f);', 'const g = function () { document.title = 1; };',
		'export function f(w = window.innerWidth) { return w; }', 'export const h = (el = document.body) => el;', 'export const o = { fetch(u) { return u; }, api(m) { return m; }, catch(e) { document.title = e; } };',
		'export function initA(ctx) { document.addEventListener("x", () => {}); setInterval(() => {}, 5); (() => { fetch("/x"); })(); }',
		'export const arr = [1, 2].map((x) => x + 1); const u = new URL("http://x/"); const ab = new AbortController();', ''].join('\n');
	const r = run(tree(src)); assert.equal(r.code, 0, r.out); assert.match(r.out, /ok/);
});
test('allow: the whole line excuses its touches and no other; a stale entry fails', () => {
	const src = 'const NATIVE = Boolean(window.webkit);\nconst other = window.x;\n';
	const entry = { file: 'app/public/js/a.js', text: 'const NATIVE = Boolean(window.webkit);', reason: 'pure read' };
	const r = run(tree(src, { allow: [entry] })); assert.equal(r.code, 1); assert.match(r.out, /a\.js:2 /); assert.doesNotMatch(r.out, /a\.js:1 /);
	assert.equal(run(tree('const NATIVE = Boolean(window.webkit);\n', { allow: [entry] })).code, 0);
	// extra work on the excused line is not excused (the text is the whole line)
	const r2 = run(tree('const NATIVE = Boolean(window.webkit); setInterval(() => {}, 9);\n', { allow: [entry] })); assert.equal(r2.code, 1, r2.out);
	// an entry for another file excuses nothing here; one that matches nothing is an error
	const other = { ...entry, file: 'app/public/js/z.js' };
	assert.equal(run(tree('const NATIVE = Boolean(window.webkit);\n', { allow: [other] })).code, 1);
	assert.equal(run(tree('export const a = 1;\n', { allow: [entry] })).code, 1);
});
test('an unparsable baseline fails', () => {
	const root = tree('export const a = 1;\n'); fs.writeFileSync(path.join(root, 'scripts/arch-baseline.json'), '{ nope');
	assert.equal(run(root).code, 1);
});
test('the real repo tree passes', () => { const r = run(REPO); assert.equal(r.code, 0, r.out); });
