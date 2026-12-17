#!/usr/bin/env node
/* Replays the hand-labelled golden set (test/voice-golden.json) through the real command layer (Voice.hear with a fake chat list)
   and prints accuracy, false commands (words meant for Claude taken as a command: the worst error), missed commands, how many
   replies to Claude would wait for the model, and the model's latency. Voice intents stage 1, 2026-12-08.
     node test/voice-intent-eval.mjs           grammar and gate only: the model is stubbed to "none", no network
     node test/voice-intent-eval.mjs --live    the real model (Haiku, a few cents of tokens); add --spec to start each call 1.5 s early, as the snapshot does
     node test/voice-intent-eval.mjs --json    machine-readable result
   test/voice-intent-eval.test.mjs runs the offline mode and holds the line on false commands. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const golden = () => JSON.parse(readFileSync(path.join(here, 'voice-golden.json'), 'utf8'));

export async function evaluate({ live = false, spec = false, only = null } = {}) {
	const { Voice } = await import('../lib/voice.mjs');
	const { interpret } = await import('../lib/voice-nlu.mjs');
	const g = golden(), dir = mkdtempSync(path.join(tmpdir(), 'voice-eval-'));
	const rows = g.chats.map((c) => ({ state: 'idle', pinned: false, ...c }));
	const sent = [];
	const chat = { list: async () => rows, message: async (v, x) => { sent.push(x.text); return {}; }, pingFeed() {}, pin() {}, archive: async () => {}, create: async () => ({ id: 'newchat' }), view: async () => null };
	const voice = new Voice({ chat, store: { session: () => ({}), upsertSession() {} }, file: path.join(dir, 'voice.json'), account: 'personal', projects: () => [{ name: 'Home', path: '/h' }, { name: 'birch-agent', path: '/m' }, { name: 'build-harness', path: '/b' }] });
	voice.nluLog = () => {};
	if (!live) voice.interpret = async () => ({ cmd: null, result: null, error: null, ms: 0 });
	const out = [];
	for (const [text, expect, chatId, ok = [], src] of g.items) {
		if (only && !only.test(text)) continue;
		const v = { id: 'cur', speakers: new Set(), saidLog: [], events: [], live: null };
		if (live && spec) { await voice.speculate(v, text); if (v.nluSpec) await new Promise((r) => setTimeout(r, 1500)); }
		sent.length = 0;
		const t0 = Date.now(), r = await voice.hear(v, text, { audio: true, src: 'spoken' }), hearMs = Date.now() - t0;
		const rec = voice.decisions.get(r.decision) || {};
		const got = r.command ? (rec.grammar || rec.model?.command || 'command') : 'none';
		const gotChat = r.id || null;
		const accept = [expect, ...ok];
		const chatOk = !(got === 'switch' && expect === 'switch' && chatId) || gotChat === chatId;
		const right = accept.includes(got) && chatOk;
		const kind = right ? 'ok' : got !== 'none' && expect === 'none' && !ok.includes(got) ? 'false-command' : got === 'none' ? 'missed' : 'wrong';
		out.push({ text, expect, got, chat: gotChat, want: chatId, kind, path: rec.path || '-', waited: rec.path === 'model', ms: rec.model?.ms ?? null, hearMs, spec: Boolean(rec.model?.spec), error: rec.model?.error || null, src });
	}
	await voice.decisions.idle(); rmSync(dir, { recursive: true, force: true });
	const n = out.length, count = (k) => out.filter((x) => x.kind === k).length;
	const forClaude = out.filter((x) => x.expect === 'none' && !x.got.length), ms = out.filter((x) => x.ms != null).map((x) => x.ms).sort((a, b) => a - b);
	const pct = (q) => ms.length ? ms[Math.min(ms.length - 1, Math.floor(q * ms.length))] : null;
	const none = out.filter((x) => x.expect === 'none'), hm = out.filter((x) => x.waited).map((x) => x.hearMs).sort((a, b) => a - b), hq = (q) => hm.length ? hm[Math.min(hm.length - 1, Math.floor(q * hm.length))] : null;
	return { mode: live ? (spec ? 'live+spec' : 'live') : 'offline', n, ok: count('ok'), falseCommands: count('false-command'), missed: count('missed'), wrong: count('wrong'), noneWaited: none.filter((x) => x.waited).length, noneTotal: none.length, timeouts: out.filter((x) => x.error === 'timeout').length, p50: pct(0.5), p90: pct(0.9), waitP50: hq(0.5), waitP90: hq(0.9), items: out, _unused: forClaude.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const a = process.argv.slice(2), live = a.includes('--live'), r = await evaluate({ live, spec: a.includes('--spec') });
	if (a.includes('--json')) console.log(JSON.stringify(r, null, 1));
	else {
		for (const x of r.items) if (x.kind !== 'ok') console.log(`${x.kind.padEnd(13)} ${JSON.stringify(x.text)}  want ${x.expect}${x.want ? ':' + x.want : ''}  got ${x.got}${x.chat ? ':' + x.chat : ''}  (${x.path}${x.ms != null ? ` ${x.ms} ms` : ''}${x.error ? ' ' + x.error : ''})`);
		console.log(`\n${r.mode}: ${r.ok}/${r.n} right (${Math.round((100 * r.ok) / r.n)}%), ${r.falseCommands} false commands, ${r.missed} missed, ${r.wrong} wrong; ${r.noneWaited}/${r.noneTotal} replies to Claude waited for the model${r.mode !== "offline" && r.p50 != null ? `; model p50 ${r.p50} ms, p90 ${r.p90} ms, ${r.timeouts} timeouts; time added after the pause p50 ${r.waitP50} ms, p90 ${r.waitP90} ms` : ''}`);
	}
	process.exitCode = 0;
}
