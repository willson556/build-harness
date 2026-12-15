// scripts/check-arch.mjs: each rule fires on a planted violation in a tiny fake tree and stays silent once fixed; --update; the real tree passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHECK = path.join(REPO, 'scripts/check-arch.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'check-arch-test-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });
let n = 0;
function tree(files, baseline) {
	const root = path.join(TMP, 't' + (n++));
	const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), s); };
	put('app/public/index.html', '<link rel="modulepreload" href="/js/a.js">\n');
	put('app/public/js/a.js', 'export function a() { return 1; }\n');
	for (const [f, s] of Object.entries(files)) put(f, s);
	if (baseline) put('scripts/arch-baseline.json', JSON.stringify(baseline));
	return { root, put };
}
const run = (root, ...extra) => { const r = spawnSync(process.execPath, [CHECK, '--root', root, ...extra], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
const lines = (k) => Array.from({ length: k }, (_, i) => `// ${i}`).join('\n') + '\n';

test('clean tree passes', () => {
	const { root } = tree({});
	const r = run(root); assert.equal(r.code, 0, r.out); assert.match(r.out, /ok/);
});
test('sync ratchet: rises fail, equal passes, falls fail until recorded', () => {
	const { root, put } = tree({ 'app/lib/x.mjs': 'import fs from "fs"; fs.readFileSync("a"); fs.statSync("b");\n' }, { sync: { 'app/lib/x.mjs': 2 } });
	assert.equal(run(root).code, 0);
	put('app/lib/x.mjs', 'fs.readFileSync("a"); fs.statSync("b"); execSync("c");\n');
	const bad = run(root); assert.equal(bad.code, 1); assert.match(bad.out, /rule sync: app\/lib\/x\.mjs has 3.*allows 2/);
	put('app/lib/x.mjs', 'fs.readFileSync("a");\n');
	const low = run(root); assert.equal(low.code, 1); assert.match(low.out, /below its baseline 2.*--update/);
	put('app/lib/x.mjs', 'fs.readFileSync("a"); fs.statSync("b");\n');
	put('app/lib/new.mjs', 'spawnSync("x");\n');   // a file not in the baseline is allowed 0
	assert.equal(run(root).code, 1);
	put('app/lib/new.mjs', 'const a = "readFileSync(" // statSync(\n');   // strings and comments do not count
	assert.equal(run(root).code, 0);
});
test('env ratchet; config.mjs is exempt', () => {
	const { root, put } = tree({ 'app/lib/config.mjs': 'export const a = process.env.A, b = process.env.B;\n' });
	assert.equal(run(root).code, 0);
	put('app/routes/r.mjs', 'const x = process.env.HOME;\n');
	const bad = run(root); assert.equal(bad.code, 1); assert.match(bad.out, /rule env: app\/routes\/r\.mjs has 1.*lib\/config\.mjs/);
	put('app/routes/r.mjs', 'const x = cfg.home;\n');
	assert.equal(run(root).code, 0);
});
test('size ratchet: named big files and files over 600 lines', () => {
	const { root, put } = tree({ 'app/server.mjs': lines(10), 'app/lib/big.mjs': lines(601) }, { size: { 'app/server.mjs': 10, 'app/lib/big.mjs': 601 }, bytes: { 'app/server.mjs': Buffer.byteLength(lines(10)) } });
	assert.equal(run(root).code, 0);
	put('app/server.mjs', lines(11));
	const bad = run(root); assert.equal(bad.code, 1); assert.match(bad.out, /rule size: app\/server\.mjs has 11.*allows 10/);
	put('app/server.mjs', lines(10)); put('app/public/js/b.js', lines(700));
	put('app/public/index.html', '<link rel="modulepreload" href="/js/a.js">\n<link rel="modulepreload" href="/js/b.js">\n');
	const bad2 = run(root); assert.equal(bad2.code, 1); assert.match(bad2.out, /rule size: app\/public\/js\/b\.js has 700.*allows 600/);
	put('app/public/js/b.js', lines(500));
	assert.equal(run(root).code, 0);
});
test('exit ratchet: test scripts, not *.test.mjs nor end.mjs', () => {
	const { root, put } = tree({ 'app/test/x.test.mjs': 'process.exit(1);\n', 'app/test/lib/end.mjs': 'process.exit(0);\n' });
	assert.equal(run(root).code, 0);
	put('app/test/e2e-a.mjs', 'process.exit(0);\n');
	const bad = run(root); assert.equal(bad.code, 1); assert.match(bad.out, /rule exit: app\/test\/e2e-a\.mjs.*end\(code\)/);
	put('app/test/e2e-a.mjs', 'end(0);\n');
	assert.equal(run(root).code, 0);
	put('app/test/lib/h.mjs', 'process.exit(2);\n');
	assert.equal(run(root).code, 1);
});
test('preload: a page module without a modulepreload line fails', () => {
	const { root, put } = tree({ 'app/public/js/b.js': 'export const b = 1;\n' });
	const bad = run(root); assert.equal(bad.code, 1); assert.match(bad.out, /rule preload: app\/public\/js\/b\.js.*modulepreload/);
	put('app/public/index.html', '<link rel="modulepreload" href="/js/a.js">\n<link rel="modulepreload" href="/js/b.js">\n');
	assert.equal(run(root).code, 0);
});
test('sync ratchet: a fall below the baseline fails until recorded', () => {
	const { root, put } = tree({ 'app/lib/x.mjs': 'fs.readFileSync("a");\n' }, { sync: { 'app/lib/x.mjs': 2 } });
	const low = run(root); assert.equal(low.code, 1); assert.match(low.out, /rule sync: app\/lib\/x\.mjs is down to 1.*below its baseline 2.*--update/);
	assert.equal(run(root, '--update').code, 0); assert.equal(run(root).code, 0);
	put('app/lib/big.mjs', lines(601)); put('app/server.mjs', lines(5));
	run(root, '--update', '--rise', 'test'); assert.equal(run(root).code, 0);
	put('app/lib/big.mjs', lines(500));   // under 600 now: its size entry is stale, which is only a note
	const st = run(root); assert.equal(st.code, 0); assert.match(st.out, /note: shorter than their baseline.*app\/lib\/big\.mjs 601 -> 500/);
});
test('sync, env and exit: aliases and recursive folders are counted', () => {
	const forms = {
		'app/lib/a.mjs': 'import { readFileSync as rf } from "fs";\n', 'app/lib/b.mjs': 'const { statSync: st } = fs;\n', 'app/lib/c.mjs': 'fs["readFileSync"]("x");\n',
		'app/lib/d.mjs': 'fs.readFileSync.call(fs, "x");\n', 'app/lib/sub/e.mjs': 'fs.readFileSync("x");\n', 'app/lib/f.js': 'fs.readFileSync("x");\n', 'app/routes/sub/g.mjs': 'execSync("x");\n',
		'app/lib/h.mjs': 'gzipSync(b);\n',
	};
	for (const [f, src] of Object.entries(forms)) { const { root } = tree({ [f]: src }); const r = run(root); assert.equal(r.code, 1, f + ': ' + r.out); assert.match(r.out, /rule sync/); }
	const envForms = ['const { env } = process;\n', 'const x = process?.env.A;\n', 'import { env } from "node:process";\n', 'const x = globalThis.process.env["A"];\n'];
	for (const src of envForms) { const { root } = tree({ 'app/lib/sub/x.mjs': src }); const r = run(root); assert.equal(r.code, 1, src + r.out); assert.match(r.out, /rule env/); }
	const exitForms = { 'app/test/perf/p.mjs': 'process.exit(0);\n', 'app/test/q.mjs': 'main().then(process.exit);\n', 'app/test/r.mjs': 'const { exit } = process; exit(1);\n', 'app/test/s.mjs': 'process["exit"](1);\n', 'app/test/lib/t.js': 'process?.exit(1);\n' };
	for (const [f, src] of Object.entries(exitForms)) { const { root } = tree({ [f]: src }); const r = run(root); assert.equal(r.code, 1, f + ': ' + r.out); assert.match(r.out, /rule exit/); }
	const ok = tree({ 'app/test/ok.mjs': 'process.exitCode = 1;\n' }); assert.equal(run(ok.root).code, 0);
});
test('size: a file that got shorter only gets a note, and a shorter big file may grow back to its baseline', () => {
	const { root, put } = tree({ 'app/server.mjs': lines(10) }, { size: { 'app/server.mjs': 10 } });
	put('app/server.mjs', lines(8));
	const low = run(root); assert.equal(low.code, 0); assert.match(low.out, /note: shorter than their baseline.*app\/server\.mjs 10 -> 8/);
	put('app/server.mjs', lines(10)); assert.equal(run(root).code, 0);
});
test('--update: prints every change, refuses a rise without --rise, keeps the reason, other keys and allow entries', () => {
	const { root, put } = tree({ 'app/lib/x.mjs': 'readFileSync(1);\n', 'app/lib/y.mjs': 'readFileSync(1);\n' }, { sync: { 'app/lib/x.mjs': 3, 'app/lib/y.mjs': 1 }, allow: [{ file: 'f', text: 't', reason: 'r' }], extra: { k: 1 } });
	const f = path.join(root, 'scripts/arch-baseline.json');
	const r0 = run(root, '--update'); assert.equal(r0.code, 0); assert.match(r0.out, /lower sync app\/lib\/x\.mjs: 3 -> 1/);
	let b = JSON.parse(fs.readFileSync(f, 'utf8')); assert.equal(b.sync['app/lib/x.mjs'], 1); assert.equal(b.allow.length, 1); assert.deepEqual(b.extra, { k: 1 });
	put('app/lib/y.mjs', 'readFileSync(1); readFileSync(2);\n'); put('app/lib/x.mjs', '\n');   // a rise and a fall together
	const before = fs.readFileSync(f, 'utf8');
	const r1 = run(root, '--update'); assert.equal(r1.code, 1); assert.match(r1.out, /RISE\s+sync app\/lib\/y\.mjs: 1 -> 2/); assert.match(r1.out, /lower sync app\/lib\/x\.mjs: 1 -> 0/);
	assert.equal(fs.readFileSync(f, 'utf8'), before, 'nothing written when a rise is refused');
	assert.equal(run(root, '--update', '--rise', 'because').code, 0);
	b = JSON.parse(fs.readFileSync(f, 'utf8')); assert.equal(b.sync['app/lib/y.mjs'], 2); assert.equal(b.sync['app/lib/x.mjs'], undefined); assert.equal(b.rises[0].reason, 'because');
	assert.equal(run(root).code, 0);
	assert.doesNotMatch(run(root).out, /below/);
});
test('an unparsable baseline fails', () => {
	const { root } = tree({}); fs.mkdirSync(path.join(root, 'scripts'), { recursive: true }); fs.writeFileSync(path.join(root, 'scripts/arch-baseline.json'), '{ nope');
	const r = run(root); assert.equal(r.code, 1); assert.doesNotMatch(r.out, /check-arch: ok/);
	assert.equal(run(root, '--update').code, 1);   // --update does not overwrite what it cannot read
});
test('preload: statically imported modules need a line; a commented line does not count; a line for a missing file fails', () => {
	const app = 'import { a } from "/js/a.js";\nimport { b } from "/js/b.js";\n';
	const { root, put } = tree({ 'app/public/app.js': app, 'app/public/js/b.js': 'export const b = 1;\n', 'app/public/js/lazy.js': 'export const l = 1;\n' }, { size: { 'app/public/app.js': 2 }, bytes: { 'app/public/app.js': Buffer.byteLength(app) } });
	const bad = run(root); assert.equal(bad.code, 1); assert.match(bad.out, /rule preload: app\/public\/js\/b\.js/); assert.doesNotMatch(bad.out, /lazy/);   // lazy.js is no static import: no preload needed
	put('app/public/index.html', '<link rel="modulepreload" href="/js/a.js">\n<!-- <link rel="modulepreload" href="/js/b.js"> -->\n');
	assert.equal(run(root).code, 1);
	put('app/public/index.html', '<link rel="modulepreload" href="/js/a.js">\n<link rel="modulepreload" href="/js/b.js">\n');
	{ const r = run(root); assert.equal(r.code, 0, r.out); }
	put('app/public/index.html', '<link rel="modulepreload" href="/js/a.js">\n<link rel="modulepreload" href="/js/b.js">\n<link rel="modulepreload" href="/js/gone.js">\n');
	const gone = run(root); assert.equal(gone.code, 1); assert.match(gone.out, /gone\.js/);
	put('app/public/index.html', '<link rel="prefetch" href="/js/a.js">\n<link rel="modulepreload" href="/js/b.js">\n');
	assert.equal(run(root).code, 1);   // a prefetch is not a modulepreload
});
test('strings and regex literals do not count as calls', () => {
	const { root } = tree({ 'app/lib/x.mjs': 'const re = /readFileSync\\(/g; const s = `process.env ${1}`; // execSync(\n' });
	assert.equal(run(root).code, 0);
});
test('the real repo tree passes', () => {
	const r = run(REPO); assert.equal(r.code, 0, r.out);
});
test('style rule: a fixed inline look in page JS fails; computed values, comments and style-ok pass', () => {
	const { root, put } = tree({ 'app/public/side/b.js': "h('div', { class: 'sub', style: 'margin-top:10px' });\n" });
	const bad = run(root); assert.equal(bad.code, 1); assert.match(bad.out, /rule style: app\/public\/side\/b\.js:1 /);
	put('app/public/side/b.js', "el.style.cssText = 'position:fixed;inset:0';\n"); assert.equal(run(root).code, 1);
	put('app/public/side/b.js', 'h("i", { style: `color:red` });\n'); assert.equal(run(root).code, 1);
	put('app/public/side/b.js', "el.setAttribute('style', 'margin:0');\n"); assert.equal(run(root).code, 1);
	put('app/public/side/b.js', 'box.innerHTML = `<b style="color:red">x</b>`;\n'); assert.equal(run(root).code, 1);
	put('app/public/side/b.js', [
		"h('div', { class: 'sub mt-3' });",
		"h('i', { style: `width:${pct}%` });",
		"h('i', { style: '--fc:' + c });",
		"el.style.cssText = `left:${x}px`;",
		"// h('div', { style: 'margin-top:10px' })",
		"h('img', { style: 'aspect-ratio: var(--ar)' }); // style-ok: cleared on load",
	].join('\n') + '\n');
	const ok = run(root); assert.equal(ok.code, 0, ok.out);
	put('app/public/concepts/x.js', "h('div', { style: 'margin:0' });\n"); assert.equal(run(root).code, 0);   // mockups are not the app
});
