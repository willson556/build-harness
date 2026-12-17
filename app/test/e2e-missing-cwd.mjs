// A chat whose folder is gone (renamed or deleted) says so in plain words when a message would start it, instead of the SDK's
// "native binary exists but failed to launch ... libc" (2026-12-16: a renamed project folder sent Ben looking at the binary).
// ChatManager.wake checks the folder before starting claude. No claude turn runs. On a THROWAWAY instance:
//   node app/test/e2e-missing-cwd.mjs            (starts and stops its own instance)
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-missing-cwd.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import { mkdirSync, rmdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-missing-cwd.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); let j = null; try { j = await r.json(); } catch {} return { status: r.status, j }; };
try {
	const dir = `${D}/gone-project`; mkdirSync(dir, { recursive: true });
	let r = await req('POST', '/api/sessions', { cwd: dir, account: 'personal' });
	check('a chat is made in the folder', r.status < 300 && r.j?.id, JSON.stringify(r));
	const id = r.j?.id;
	rmdirSync(dir); // the folder is renamed or deleted afterwards
	r = await req('POST', `/api/sessions/${id}/messages`, { text: 'hello' });
	check('sending is refused with 409', r.status === 409, JSON.stringify(r));
	check('the error names the folder and says how to fix it', /no longer exists/.test(r.j?.error || '') && r.j.error.includes(dir) && /Move/.test(r.j.error), r.j?.error);
	check('no libc / "failed to launch" wording', !/libc|failed to launch/i.test(r.j?.error || ''));
} finally {
	if (own) try { execFileSync('bash', [INST, 'stop', D], { stdio: 'ignore' }); } catch {}
}
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exitCode = failed ? 1 : 0;
