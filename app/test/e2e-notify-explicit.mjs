// Explicit notifications end to end (2026-12-14): the Settings test reports every device; a chat's mcp__build__notify reaches the
// devices even while a page is in use (where build's automatic notifications would only toast); the chat's Claude runs with Claude
// Code's own PushNotification disallowed. Throwaway instance with both stubs (nothing leaves the box):
//   eval "$(app/test/instance.sh start PUSH_STUB_FILE=/tmp/x/push.jsonl APNS_STUB_FILE=/tmp/x/apns.jsonl)"
//   node app/test/e2e-notify-explicit.mjs "$BASE" /tmp/x/push.jsonl /tmp/x/apns.jsonl
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const [base, webFile, apnsFile] = process.argv.slice(2);
if (!base || !webFile || !apnsFile) { console.error('usage: e2e-notify-explicit.mjs <base> <PUSH_STUB_FILE> <APNS_STUB_FILE>'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await f()) return true; } catch {} await sleep(500); } return false; };
const lines = (f) => { try { return readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const TOKEN = 'ef'.repeat(32);

check('a fake app token registers', (await req('POST', '/api/push/app', { token: TOKEN, env: 'development', device: 'iPhone app' })).status === 201);
check('a fake browser signs up', (await req('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://push.example.test/mac', keys: { p256dh: 'p', auth: 'a' } }, device: 'Mac' })).status === 201);
// a page in use (what made build toast instead of push), on some other chat
await req('POST', '/api/push/presence', { tab: 'e2e-mac', visible: true, chat: null, active: true, device: 'Mac' });
const st0 = (await req('GET', '/api/push/state')).body;
check('state shows the page in use with its device', st0.pages?.some((p) => p.device === 'Mac' && p.inUse), JSON.stringify(st0.pages));

// 1. the Settings test: explicit, per-device results
const t = await req('POST', '/api/push/test', {});
const okDevs = (t.body?.results || []).filter((x) => x.ok).map((x) => x.device).sort();
check('the test reaches both devices despite the page in use, and says so per device', t.status === 200 && t.body.sent === 2 && JSON.stringify(okDevs) === '["Mac","iPhone app"]', JSON.stringify(t.body));
check('… really sent (both stubs got it)', lines(apnsFile).some((x) => x.msg?.tag === 'build-test') && lines(webFile).some((x) => x.payload?.tag === 'build-test'));

// 2. a chat asks for one with build's notify tool
const cwd = (await req('GET', '/api/projects')).body.projects.find((p) => p.name === 'Scratch')?.path;
const id = (await req('POST', '/api/sessions', { cwd })).body.id;
await req('POST', `/api/sessions/${id}/messages`, { text: 'Automated test. Call the mcp__build__notify tool once with the message "e2e explicit ping". Then reply with exactly what the tool returned, and do nothing else.' });
const got = await until(() => lines(apnsFile).some((x) => x.msg?.tag === `${id}:said` && /e2e explicit ping/.test(x.msg?.body || '')), 120_000);
check('the chat\'s notify reached the app, tagged with the chat, while a page was in use', got, JSON.stringify(lines(apnsFile).filter((x) => x.msg?.tag === `${id}:said`).map((x) => x.msg)));
const st1 = (await req('GET', '/api/push/state')).body;
const e = (st1.log || []).find((x) => x.kind === 'explicit' && x.sid === id);
check('the decision log says it was asked for and which devices it reached', e?.why === 'sent (asked)' && e.devices?.includes('iPhone app'), JSON.stringify(e));

// 3. the chat's Claude was started without Claude Code's own PushNotification
let args = '';
try { args = execFileSync('bash', ['-c', `ps -eo args | grep -F -- '${id}' | grep -v grep || true`], { encoding: 'utf8' }); } catch {}
check('the chat\'s claude runs with --disallowedTools PushNotification', /--disallowedTools[ =]\S*PushNotification/.test(args), args.slice(0, 200));
await req('POST', `/api/sessions/${id}/stop`).catch(() => {});
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exitCode = failed ? 1 : 0;
