// scripts/check-spacing.mjs (design guide §4; audit #21, Ben 2026-12-14): padding, margin and gap on the 4 px grid (0, 1, 2, 6 or a
// multiple of 4), positions not checked, /* sp-ok: why */ for a deliberate one, the sidebar (on hold) not flagged here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const SCRIPT = path.join(import.meta.dirname, '..', '..', 'scripts', 'check-spacing.mjs');
function run(css, name = 'a.css') {
	const d = mkdtempSync(path.join(os.tmpdir(), 'check-spacing-')), f = path.join(d, name);
	try { writeFileSync(f, css); const r = spawnSync(process.execPath, [SCRIPT, f], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; }
	finally { rmSync(d, { recursive: true, force: true }); }
}
test('off-grid padding, margin, gap and calc() parts fail', () => {
	for (const css of ['.a { padding: 10px 12px; }', '.a { margin-top: 14px; }', '.a { gap: 5px; }', '.a { padding-bottom: calc(env(safe-area-inset-bottom) + 18px); }', '@media (min-width: 900px) { .a { margin: 0 -7px; } }']) {
		const r = run(css); assert.equal(r.code, 1, css); assert.match(r.out, /\.a/);
	}
});
test('grid values, half-steps, hairlines, tokens, positions and keyframes pass', () => {
	const r = run(['.a { padding: 8px 12px; margin: 0 -16px 2px; gap: 6px 4px; border: 1px solid; }', '.b { padding: var(--sp-3) calc(var(--bar-w) + 8px); top: 7px; left: 3px; }',
		'.c { margin: 1px 0; }', '@keyframes k { from { margin-top: 10px; } to { margin-top: 0; } }'].join('\n'));
	assert.equal(r.code, 0, r.out);
});
test('a marked exception and the sidebar (on hold, app.css only) pass', () => {
	const r = run('.prose .codewrap pre { padding-top: 30px; } /* sp-ok: reserve: room for the copy button */\n#drawer .srow { padding: 10px 14px; }\n', 'app.css');
	assert.equal(r.code, 0, r.out);
	const o = run('.mchip { padding: 0 9px; }\n', 'meeting.css'); assert.equal(o.code, 1, 'a sidebar-looking name on another page is checked');
});
test('the real stylesheets pass', () => {
	const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr);
});
