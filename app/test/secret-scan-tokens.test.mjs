// lib/secret-scan.mjs vendor-token patterns, and scripts/scan-export-secrets.mjs (the public export's secret scan).
// Every token below is assembled at run time from pieces, so this file holds nothing token-shaped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { scanText, scanTokens } from '../lib/secret-scan.mjs';

const rep = (s, n) => s.repeat(n);
const FAKE = {
	'GitHub token': [['gh', 'p_'].join('') + rep('a1B2', 9), ['gh', 'o_'].join('') + rep('Zy9x', 9), ['gh', 's_'].join('') + rep('Q7w3', 9), ['github', '_pat_'].join('') + rep('A1b2C3', 10) + '_' + rep('d4E5', 5)],
	'AWS access key': [['AK', 'IA'].join('') + 'ABCDEFGH23456789', ['AS', 'IA'].join('') + 'ZYXWVUTS23456789'],
	'Slack token': [['xo', 'xb-'].join('') + '1234567890-abcdefghijKLMNOP', ['xo', 'xp-'].join('') + '1234567890-1234567890-abcdefABCDEF', ['xa', 'pp-1-'].join('') + 'A0123BCDEF-1234567890-' + rep('abcd1234', 3)],
};
test('GitHub, AWS and Slack tokens are found, with a masked sample', () => {
	for (const [kind, vals] of Object.entries(FAKE)) for (const v of vals) {
		for (const text of [`token ${v} end`, `${v}`, `x = "${v}"\n`]) {
			const f = scanTokens(text);
			assert.ok(f.some((x) => x.kind === kind), `${kind}: ${v.slice(0, 4)}… in ${JSON.stringify(text.slice(0, 12))}`);
			assert.ok(!JSON.stringify(f).includes(v), 'the sample is masked');
		}
	}
});
test('scanTokens reports only vendor tokens; scanText still reports name = value too', () => {
	const t = 'password = hunter2hunter2\nvalue ' + FAKE['GitHub token'][0] + '\n';
	assert.deepEqual(scanTokens(t).map((f) => [f.kind, f.line]), [['GitHub token', 2]]);
	assert.ok(scanText(t).some((f) => f.kind === 'Password or key'));
	assert.deepEqual(scanTokens('const AKIA_PREFIX = 1; ghp_ is a prefix; github_pat_ too; xoxb- as text'), []);
});
const SCAN_SCRIPT = path.resolve(import.meta.dirname, '../../scripts/scan-export-secrets.mjs');
// the public export leaves scripts/scan-export-secrets.mjs out (release pipeline only), so there is nothing to run there
test('scan-export-secrets: a clean tree passes, a leaked token fails with file and line (not the value), binary and node_modules are skipped', { skip: !existsSync(SCAN_SCRIPT) && 'scripts/scan-export-secrets.mjs is not in this tree' }, () => {
	const d = mkdtempSync(path.join(tmpdir(), 'scan-exp-'));
	const SCRIPT = SCAN_SCRIPT;
	const run = () => spawnSync(process.execPath, [SCRIPT, d], { encoding: 'utf8' });
	try {
		mkdirSync(path.join(d, 'a')); mkdirSync(path.join(d, 'node_modules/x'), { recursive: true });
		writeFileSync(path.join(d, 'a/ok.mjs'), '// nothing here\n');
		const v = FAKE['AWS access key'][0];
		writeFileSync(path.join(d, 'node_modules/x/i.js'), v); writeFileSync(path.join(d, 'a/bin.dat'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(v)]));
		let r = run(); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /clean/);
		writeFileSync(path.join(d, 'a/leak.mjs'), `line one\nconst k = '${v}';\n`);
		r = run(); assert.equal(r.status, 1); assert.match(r.stdout, /a\/leak\.mjs:2: AWS access key/); assert.ok(!r.stdout.includes(v));
	} finally { rmSync(d, { recursive: true, force: true }); }
});
