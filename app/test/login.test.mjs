// The sign-in link is read from `claude auth login`'s output (lib/login.mjs). Claude Code 2.1.3xx prints it as a terminal
// hyperlink (OSC 8), which the plain match missed. Stand-in commands print each shape; no real sign-in is started.
// node app/test/login.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ClaudeLogin } from '../lib/login.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'login-test-'));
const URL = 'https://claude.com/cai/oauth/authorize?code=true&client_id=abc&state=xyz_-1';
const bin = (name, printf) => { const f = path.join(dir, name); writeFileSync(f, `#!/bin/sh\nprintf '${printf}'\nexec sleep 5\n`); chmodSync(f, 0o755); return f; };
const cases = {
	plain: `Opening browser to sign in…\\n\\n${URL}\\n\\nPaste code here if prompted > `,
	'osc8 with BEL': `Visit: \\033]8;;${URL}\\007${URL}\\033]8;;\\007\\n\\nPaste code > `,
	'osc8 with ST': `Visit: \\033]8;id=1;${URL}\\033\\\\\\\\${URL}\\033]8;;\\033\\\\\\\\\\nPaste code > `,
	'link text is not the URL': `\\033]8;;${URL}\\007Click here to sign in\\033]8;;\\007\\n> `,
	'colours around it': `\\033[1m\\033[36m${URL}\\033[0m\\033[22m\\n> `
};
let n = 0;
for (const [name, out] of Object.entries(cases)) {
	const login = new ClaudeLogin({ bin: bin(`c${n}`, out.replaceAll('%', '%%')) });
	const { url } = await login.start();
	assert.equal(url, URL, name);
	login.cancel(); n++; console.log('ok', name);
}
{ // output arriving in pieces: split at every 7th byte of the hyperlink form, the link is never cut short or polluted
	const whole = `Visit: \x1b]8;;${URL}\x07${URL}\x1b]8;;\x07\n\nPaste code > `;
	const f = path.join(dir, 'chunked'); writeFileSync(f, `#!/usr/bin/env node\nconst w = ${JSON.stringify(whole)}, k = Number(process.env.SPLIT);\nprocess.stdout.write(w.slice(0, k)); setTimeout(() => process.stdout.write(w.slice(k)), 60); setTimeout(() => {}, 5000);\n`); chmodSync(f, 0o755);
	const runs = []; for (let k = 1; k < whole.length; k += 7) runs.push((async () => { const l = new ClaudeLogin({ bin: f, env: { ...process.env, SPLIT: String(k) } }); const { url } = await l.start(); l.cancel(); assert.equal(url, URL, `split at ${k}`); })());
	await Promise.all(runs); n++; console.log(`ok chunked (${runs.length} split points)`);
}
{ // no link at all: the command's own last line is the error
	const f = path.join(dir, 'bad'); writeFileSync(f, '#!/bin/sh\necho "Login failed: no network" >&2\nexit 1\n'); chmodSync(f, 0o755);
	await assert.rejects(new ClaudeLogin({ bin: f }).start(), /no network/); n++; console.log('ok no link');
}
rmSync(dir, { recursive: true, force: true });
console.log(`${n} passed`);
