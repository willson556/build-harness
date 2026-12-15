// Does `thinking.display: summarized` make replies land inside thinking? (Sean, 2026-10-24)
// Runs the same prompts with build's real options, once per display mode, and counts the turns that
// reach the user with no text block before their first AskUserQuestion (or the end of the turn).
// Usage: [DISPLAYS=summarized] [PROMPT=0] node test/thinking-ab.mjs <runs per arm> [model ...]   (`default` or nothing = Claude Code's default)
// Costs real usage. Writes no transcripts (persistSession: false); the scratch repo is removed at the end.
for (const k of Object.keys(process.env)) if (k === 'CLAUDECODE' || k === 'CLAUDE_PID' || k === 'CLAUDE_EFFORT' || k.startsWith('CLAUDE_CODE_')) delete process.env[k];
import { query } from '@anthropic-ai/claude-agent-sdk';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const N = Number(process.argv[2] || 10);
const models = (process.argv.slice(3).length ? process.argv.slice(3) : ['default']).map((m) => (m === 'default' ? null : m));
const DISPLAYS = (process.env.DISPLAYS || 'omitted,summarized').split(',');
const ONLY_PROMPT = process.env.PROMPT; // e.g. 0: only the "what hasn't been pushed" prompt
const { PHONE_NOTE } = await import('../lib/prompts.mjs');

// A small repo with one pushed commit and one uncommitted fix, like the fitness session on 2026-10-24.
const dir = mkdtempSync(path.join(os.tmpdir(), 'thinking-ab-'));
const sh = (c) => execSync(c, { cwd: dir, stdio: 'pipe' }).toString();
sh(`git init -q --bare remote.git && git init -q -b main repo && cd repo && git config user.email t@t && git config user.name t
mkdir -p Watch && printf 'struct ExerciseView {\\n  func swap(to e: Exercise) {\\n    current = e\\n  }\\n}\\n' > Watch/ExerciseView.swift
printf '# Watch app\\nPushing main starts an Xcode Cloud build; TestFlight gets it 10-20 min later.\\n' > WATCH.md
git add -A && git commit -qm 'Watch app' && git remote add origin ../remote.git && git push -q origin main
printf 'struct ExerciseView {\\n  func swap(to e: Exercise) {\\n    current = e\\n    // reseed weight/reps from LAST so Log set does not open on bodyweight\\n    weight = history.last(for: e)?.weight ?? weight\\n    reps = history.last(for: e)?.reps ?? reps\\n  }\\n}\\n' > Watch/ExerciseView.swift`);
const cwd = path.join(dir, 'repo');

const PROMPTS = [
	`(Earlier in this conversation you ended a long reply with: "Still uncommitted, on purpose: the watch swap-reseed fix. Committing it would start an Xcode Cloud build, and you hadn't said whether to push that yet.")\n\nwait what hasn't been pushed?`,
	`is there anything in this repo that isn't on github yet? what is it`
];

async function once(model, display, prompt) {
	const blocks = [];
	let asked = false;
	const q = query({
		prompt,
		options: {
			cwd, persistSession: false, ...(model ? { model } : {}),
			permissionMode: 'default', allowedTools: ['Bash', 'Read', 'Grep', 'Glob'],
			systemPrompt: { type: 'preset', preset: 'claude_code', append: PHONE_NOTE },
			settingSources: ['user', 'project', 'local'],
			thinking: { type: 'adaptive', display },
			canUseTool: async (name) => {
				if (name === 'AskUserQuestion') { asked = true; return { behavior: 'deny', message: 'The user will answer later.', interrupt: true }; }
				return { behavior: 'allow', updatedInput: undefined };
			}
		}
	});
	try {
		for await (const m of q) {
			if (m.type === 'assistant') for (const b of m.message.content || []) {
				if (b.type === 'text' && b.text.trim()) blocks.push('text');
				else if (b.type === 'thinking') blocks.push('thinking');
				else if (b.type === 'tool_use') { blocks.push(b.name); if (b.name === 'AskUserQuestion') break; }
			}
			if (m.type === 'result') break;
		}
	} catch (e) { if (!asked) return { error: String(e).slice(0, 200) }; }
	const upto = blocks.indexOf('AskUserQuestion');
	const before = upto < 0 ? blocks : blocks.slice(0, upto);
	// what counts is text after Claude's last action: a "let me check" before running git is not an answer
	const lastTool = before.findLastIndex((x) => x !== 'text' && x !== 'thinking');
	return { silent: !before.slice(lastTool + 1).includes('text'), asked: upto >= 0, blocks: blocks.join(' ') };
}

const jobs = [];
for (const model of models) for (const display of DISPLAYS) for (let i = 0; i < N; i++) jobs.push({ model, display, prompt: ONLY_PROMPT != null ? Number(ONLY_PROMPT) : i % PROMPTS.length });
jobs.sort(() => Math.random() - 0.5); // interleave arms so a slow minute hits both
const out = [];
let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
	while (next < jobs.length) {
		const j = jobs[next++];
		const r = await once(j.model, j.display, PROMPTS[j.prompt]);
		out.push({ ...j, ...r });
		console.log(`${out.length}/${jobs.length}`, j.model || 'default', j.display, `p${j.prompt}`, r.error ? `ERROR ${r.error}` : `${r.silent ? 'SILENT' : 'ok    '} ${r.blocks}`);
	}
}));
rmSync(dir, { recursive: true, force: true });
console.log('\nsilent = no text after the last action, before the first question card or the end of the turn');
for (const model of models) for (const display of DISPLAYS) {
	const rs = out.filter((r) => r.model === model && r.display === display && !r.error);
	console.log(`${(model || 'default').padEnd(20)} ${display.padEnd(11)} silent ${rs.filter((r) => r.silent).length}/${rs.length}  asked ${rs.filter((r) => r.asked).length}/${rs.length}`);
}
