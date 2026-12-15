// Local model in the picker, end to end against a REAL local server (lib/local-llm.mjs; 2026-12-05). Not in the smoke list: it
// needs the GPU server up and a throwaway instance started with LOCAL_LLM_URL / LOCAL_LLM_MODELS / LOCAL_LLM_KEY_FILE.
// Usage: node test/e2e-local-model.mjs <base> <instance dir> <local model id> [search]  (search: the instance has LOCAL_SEARCH_URL)
// Checks: the row is listed; a chat on it answers through the local server (the transcript names that model); the same chat
// switched to Haiku answers through Claude (fresh process, same conversation); and back to local again.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const [BASE, D, MODEL] = process.argv.slice(2);
if (!BASE || !D || !MODEL) { console.error('usage: e2e-local-model.mjs <base> <dir> <model>'); process.exitCode = 2; throw new Error('usage'); }
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${t.slice(0, 300)}`); return t ? JSON.parse(t) : {}; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };

const { models } = await api('GET', '/api/models');
const row = models.find((r) => r.value === MODEL);
ok(row?.local === true && row.noEffort === true, `picker lists ${MODEL} as a local row (${row?.name})`);
const cwd = path.join(D, 'scratch');
const { id } = await api('POST', '/api/sessions', { cwd });
const file = path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);
async function turn(text, word, wantModel) {
	const t0 = Date.now(); await api('POST', `/api/sessions/${id}/messages`, { text });
	let last = null;
	while (Date.now() - t0 < 240_000) {
		await sleep(1500);
		const lines = (await readFile(file, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
		const a = lines.filter((m) => m.type === 'assistant' && Array.isArray(m.message?.content) && m.message.content.some((c) => c.type === 'text' && c.text.includes(word))).pop();
		if (a) { last = a; break; }
	}
	const st = (await api('GET', `/api/sessions/${id}`)).status;
	ok(Boolean(last), `"${word}" answered in ${Math.round((Date.now() - t0) / 1000)} s`);
	ok(last && wantModel.test(last.message.model || ''), `…by ${last?.message?.model} (want ${wantModel})`);
	return st;
}
await api('PATCH', `/api/sessions/${id}`, { model: MODEL });
await turn('Reply with exactly the word: pinelocal', 'pinelocal', new RegExp('^' + MODEL.replace(/\./g, '\\.') + '$'));
if (process.env.LOCAL_SEARCH_URL || process.argv[5] === 'search') {
	await turn('Use your web_search tool to search for "SearXNG documentation", then reply with the URL of the first result followed by the word cedarsearch', 'cedarsearch', new RegExp('^' + MODEL.replace(/\./g, '\\.') + '$'));
	const used = (await readFile(file, 'utf8')).split('\n').some((l) => l.includes('"name":"mcp__build__web_search"'));
	ok(used, 'the local chat called mcp__build__web_search');
}
let st = (await api('GET', `/api/sessions/${id}`)).status;
ok(st.chosen === MODEL && st.effort === null, `status: chosen ${st.chosen}`);
await api('PATCH', `/api/sessions/${id}`, { model: 'haiku' });
await turn('Now reply with exactly the word: oakclaude', 'oakclaude', /haiku/);
await api('PATCH', `/api/sessions/${id}`, { model: MODEL });
await turn('What two words did you reply with so far? Then reply with exactly the word: elmlocal', 'elmlocal', new RegExp('^' + MODEL.replace(/\./g, '\\.') + '$'));
console.log(fails ? `${fails} FAILED` : 'all ok'); process.exitCode = fails ? 1 : 0;
