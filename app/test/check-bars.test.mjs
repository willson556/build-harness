// scripts/check-bars.mjs (design guide §9; Ben, 2026-12-10): a thick left border or left inset shadow on an element rounded on
// its left is a bar that bends into a bracket. It fails on that, here or via another rule for the same element, and passes on
// the straight ::before bar, square left corners, a CSS triangle and a marked exception.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const SCRIPT = path.join(import.meta.dirname, '..', '..', 'scripts', 'check-bars.mjs');
function run(css) {
	const d = mkdtempSync(path.join(os.tmpdir(), 'check-bars-')), f = path.join(d, 'a.css');
	try { writeFileSync(f, css); const r = spawnSync(process.execPath, [SCRIPT, f], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; }
	finally { rmSync(d, { recursive: true, force: true }); }
}
test('the side chat bug: a 3 px left border on a 12 px rounded box fails', () => {
	const r = run('.btw { border: 1px solid #333; border-left: 3px solid red; border-radius: 12px; }');
	assert.equal(r.code, 1); assert.match(r.out, /\.btw/);
});
test('rounded by one rule, barred by another (a notice kind) fails; an inset-shadow bar fails too', () => {
	assert.equal(run('.notice { border-radius: 12px; }\n.notice.k-failed { border-left: 3px solid red; }').code, 1);
	assert.equal(run('.row { border-radius: 6px; }\n.row.on { box-shadow: inset 3px 0 0 blue; }').code, 1);
});
test('the straight ::before bar, square left corners, a 1 px border, a CSS triangle and bar-ok pass', () => {
	assert.equal(run(".c { position: relative; border-radius: 12px; }\n.c::before { content: ''; position: absolute; left: 0; width: 3px; }").code, 0);
	assert.equal(run('.t { border-radius: 0 8px 8px 0; border-left: 2px solid red; }').code, 0);
	assert.equal(run('.b { border-radius: 8px; border-left: 1px solid red; }').code, 0);
	assert.equal(run('.tri { border-radius: 2px; }\n.tri { width: 0; height: 0; border-left: 5px solid red; }').code, 0);
	assert.equal(run('.s { border-radius: 6px; }\n.s.x { box-shadow: inset 3px 0 0 red; } /* bar-ok: on hold */').code, 0);
});
