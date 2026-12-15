// A plugin's components and projected token cost, from Claude Code's own `claude --plugin-dir <installPath> plugin details <name>`
// (2.1.337: `plugin details <name>` alone finds only a plugin it is loading, so the install folder is handed in; ~0.5 s, no network,
// nothing written). Asked by "Check now" only (Tools.check), once per plugin version; never on a page request.
// Plan: docs/research/2026-12-05-mcp-and-providers-proposal.md, stage 1.
import { execFile } from 'node:child_process';
import os from 'node:os';
import { claudeBin } from './login.mjs';

const plain = (s) => String(s).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
// "~80", "~2.7k", "1,204", "~1.2M" -> a number of tokens (null when it is not one)
export function tok(s) {
	const m = /^~?\s*([\d,.]+)\s*([kKmM]?)/.exec(String(s || '').trim());
	if (!m) return null;
	const n = Number(m[1].replace(/,/g, ''));
	return Number.isFinite(n) ? Math.round(n * (m[2] ? (/k/i.test(m[2]) ? 1e3 : 1e6) : 1)) : null;
}
const KINDS = { skills: 'skills', agents: 'agents', hooks: 'hooks', 'mcp servers': 'mcp', 'lsp servers': 'lsp', commands: 'commands', 'slash commands': 'commands', 'output styles': 'styles' };
// the text `plugin details` prints -> { alwaysOn, onInvoke, parts: { skills, agents, hooks, mcp, lsp, commands, … } }
export function parseDetails(text) {
	const out = { alwaysOn: null, onInvoke: null, parts: {} };
	let table = false;
	for (const raw of plain(text).split('\n')) {
		const line = raw.trim();
		const inv = /^([A-Za-z ]+?)\s*\((\d+)\)/.exec(line);
		if (inv && KINDS[inv[1].toLowerCase()]) { out.parts[KINDS[inv[1].toLowerCase()]] = Number(inv[2]); continue; }
		const ao = /^Always-on:\s*(\S+)/i.exec(line);
		if (ao) { out.alwaysOn = tok(ao[1]); continue; }
		if (/^component\s+always-on\s+on-invoke/i.test(line)) { table = true; continue; }
		if (table) {
			const row = /\s(~?[\d,.]+[kKmM]?)\s+(~?[\d,.]+[kKmM]?)$/.exec(line);
			if (row) { const n = tok(row[2]); if (n != null) out.onInvoke = Math.max(out.onInvoke || 0, n); } else if (!line || /^On-invoke|^Token counts/i.test(line)) table = false;
		}
	}
	return out;
}

// run it for one installed plugin: resolves { alwaysOn, onInvoke, parts } or { error }
export function pluginCost({ installPath, name, env, bin = claudeBin(), timeoutMs = 20_000 }) { // env: undefined = this process's own
	return new Promise((resolve) => {
		if (!installPath || !name) return resolve({ error: 'not installed in a folder' });
		execFile(bin, ['--plugin-dir', installPath, 'plugin', 'details', name], { env, cwd: os.tmpdir(), timeout: timeoutMs, maxBuffer: 256 * 1024 }, (err, stdout, stderr) => {
			const r = parseDetails(stdout || '');
			if (r.alwaysOn == null && !Object.keys(r.parts).length) return resolve({ error: plain(stderr || stdout || err?.message || 'no answer').trim().split('\n')[0].slice(0, 200) });
			resolve(r);
		});
	});
}
