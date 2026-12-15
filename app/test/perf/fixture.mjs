// The synthetic fixture for the perf check (test/perf/run.mjs): ~600 Claude Code transcripts for ONE account, written by a seeded
// deterministic generator (the same bytes every run) into /tmp/build-perf-fixture-v<FIXTURE_VERSION>/ and reused across runs.
// Change FIXTURE_VERSION when the generator changes (a new folder is made; the old one is left for /tmp's own cleanup), and re-record the
// baselines then (node test/perf/run.mjs --calibrate).
//   <fixture>/claude/projects/<cwd slug>/<id>.jsonl   the account's config dir is <fixture>/claude
//   <fixture>/work/<project>/                         the chats' working folders (the list only shows chats whose cwd exists)
//   <fixture>/manifest.json                           { version, chats, big, mid, small } (the ids the page checks open)
// Lines have the shape Claude Code writes: user / assistant messages with parentUuid, cwd, sessionId, timestamps, tool_use and tool_result.
// Never real transcripts: the text is made from a small word list.
import { mkdirSync, mkdtempSync, writeFileSync, appendFileSync, readFileSync, existsSync, renameSync, rmSync, utimesSync } from 'node:fs';
import path from 'node:path';

export const FIXTURE_VERSION = 1;
export const FIXTURE_DIR = `/tmp/build-perf-fixture-v${FIXTURE_VERSION}`;
const N_CHATS = 600, BIG_BYTES = 30 << 20, MID_BYTES = 600 << 10, SMALL_BYTES = 24 << 10, PROJECTS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'];
const BASE_T = Date.UTC(2026, 9, 1);

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const WORDS = 'the of and to in is that it for as with was on be by this are at from or an have not but they which one you had all were her would there their will when who been more if no out so up said what about than into them can only other new some could time these two may then do first any my now such like our over man me even most made after also did many before must through back years where much your way well down should because each just those people how too little state good very make world still own see men work long get here between both life being under never day same another know while last might us great old year off come since against go came right used take three'.split(' ');
const TOOLS = [['Bash', (r) => ({ command: `ls -la src/${pick(r, WORDS)} && grep -rn "${pick(r, WORDS)}" lib | head -${5 + Math.floor(r() * 30)}`, description: 'List and search' })], ['Read', (r) => ({ file_path: `/work/src/${pick(r, WORDS)}/${pick(r, WORDS)}.mjs` })], ['Grep', (r) => ({ pattern: pick(r, WORDS), path: 'lib' })], ['Edit', (r) => ({ file_path: `/work/src/${pick(r, WORDS)}.mjs`, old_string: sentence(r, 6), new_string: sentence(r, 9) })]];
const pick = (r, a) => a[Math.floor(r() * a.length)];
function sentence(r, n) { const w = []; for (let i = 0; i < n; i++) w.push(pick(r, WORDS)); const s = w.join(' '); return s[0].toUpperCase() + s.slice(1) + '.'; }
function paragraph(r, sentences) { const o = []; for (let i = 0; i < sentences; i++) o.push(sentence(r, 6 + Math.floor(r() * 12))); return o.join(' '); }
function markdown(r, kind) {
	const parts = [paragraph(r, 1 + Math.floor(r() * 3))];
	if (r() < 0.4) parts.push('- ' + Array.from({ length: 2 + Math.floor(r() * 4) }, () => sentence(r, 5)).join('\n- '));
	if (r() < 0.25) parts.push('```js\n' + Array.from({ length: 3 + Math.floor(r() * 10) }, (_, i) => `const ${pick(r, WORDS)}${i} = await ${pick(r, WORDS)}(${Math.floor(r() * 1000)});`).join('\n') + '\n```');
	if (kind === 'long') for (let i = 0; i < 2 + Math.floor(r() * 4); i++) parts.push(paragraph(r, 2 + Math.floor(r() * 4)));
	return parts.join('\n\n');
}
const uuid = (r) => { const h = (n) => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(r() * 16)]).join(''); return `${h(8)}-${h(4)}-4${h(3)}-a${h(3)}-${h(12)}`; };

// one transcript of about `target` bytes; returns an iterator of text chunks (<= ~1 MB each) so the 30 MB chat never sits in memory
function* transcript({ seed, id, cwd, target, t0, endMarker }) {
	const r = rng(seed); let parent = null, t = t0, bytes = 0, buf = [], bufBytes = 0, turn = 0;
	const line = (type, message, extra = {}) => {
		const u = uuid(r); t += 4000 + Math.floor(r() * 40000);
		const s = JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', entrypoint: 'cli', cwd, sessionId: id, version: '2.1.0', gitBranch: 'main', type, message, uuid: u, timestamp: new Date(t).toISOString(), ...extra }) + '\n';
		parent = u; bytes += s.length; buf.push(s); bufBytes += s.length;
	};
	const text = (role, body) => line(role, role === 'user' ? { role, content: [{ type: 'text', text: body }] } : { role, model: 'claude-opus-4-5-20251101', id: 'msg_' + uuid(r).slice(0, 8), content: [{ type: 'text', text: body }], stop_reason: 'end_turn', usage: { input_tokens: 1200, output_tokens: 300 } });
	while (true) {
		const last = bytes >= target;
		text('user', last && endMarker ? `${sentence(r, 8)} (final question)` : turn === 0 ? `${sentence(r, 10)} ${paragraph(r, 1)}` : sentence(r, 6 + Math.floor(r() * 24)));
		const steps = last ? 0 : Math.floor(r() * 5);
		for (let k = 0; k < steps; k++) {
			const [name, input] = pick(r, TOOLS), tid = 'toolu_' + uuid(r).replace(/-/g, '').slice(0, 20);
			line('assistant', { role: 'assistant', model: 'claude-opus-4-5-20251101', id: 'msg_' + uuid(r).slice(0, 8), content: [{ type: 'text', text: sentence(r, 8) }, { type: 'tool_use', id: tid, name, input: input(r) }], stop_reason: 'tool_use', usage: { input_tokens: 900, output_tokens: 120 } });
			const out = Array.from({ length: 2 + Math.floor(r() * (r() < 0.2 ? 60 : 12)) }, () => `${pick(r, WORDS)}/${pick(r, WORDS)}.mjs:${Math.floor(r() * 900)}: ${sentence(r, 7)}`).join('\n');
			line('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: out }] }, { toolUseResult: { stdout: out.slice(0, 400) } });
		}
		text('assistant', last && endMarker ? `${markdown(r, 'long')}\n\nDone. ${endMarker}` : markdown(r, r() < 0.3 ? 'long' : 'short'));
		turn++;
		if (bufBytes > (1 << 20) || last) { yield buf.join(''); buf = []; bufBytes = 0; }
		if (last) return;
	}
}

function build(root, finalRoot) {
	const r = rng(20261130), chats = [];
	const slug = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');
	for (const p of PROJECTS) mkdirSync(path.join(root, 'work', p), { recursive: true });
	const sizes = [];
	for (let i = 0; i < N_CHATS; i++) sizes.push(Math.round(3000 * Math.pow(333, Math.pow(r(), 2.2)))); // 3 KB .. 1 MB, most of them small
	const special = { big: 11, mid: 222, small: 333 }; // chat indexes of the three the page opens
	for (let i = 0; i < N_CHATS; i++) {
		const key = Object.keys(special).find((k) => special[k] === i);
		const target = key === 'big' ? BIG_BYTES : key === 'mid' ? MID_BYTES : key === 'small' ? SMALL_BYTES : sizes[i];
		const id = uuid(r), proj = PROJECTS[i % PROJECTS.length], cwd = path.join(finalRoot, 'work', proj);
		const dir = path.join(root, 'claude', 'projects', slug(cwd)); mkdirSync(dir, { recursive: true });
		const file = path.join(dir, id + '.jsonl'), t0 = BASE_T + i * 3_600_000 + Math.floor(r() * 1_800_000);
		writeFileSync(file, '');
		let bytes = 0; for (const chunk of transcript({ seed: 1000 + i, id, cwd, target, t0, endMarker: key ? `PERF-END-${key}` : '' })) { appendFileSync(file, chunk); bytes += chunk.length; }
		const last = new Date(t0 + 3_000_000); utimesSync(file, last, last); // mtime: after the last message of any chat that starts at t0 (they run shorter than 50 min)
		chats.push({ id, project: proj, bytes, ...(key ? { key } : {}) });
	}
	const by = (k) => chats.find((c) => c.key === k);
	writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({ version: FIXTURE_VERSION, count: chats.length, totalBytes: chats.reduce((a, c) => a + c.bytes, 0), big: by('big'), mid: by('mid'), small: by('small'), chats }, null, 1));
}

// the fixture folder, made if missing (or from another version: the folder name carries the version). Returns the manifest + paths.
export function ensureFixture({ log = () => {} } = {}) {
	const man = path.join(FIXTURE_DIR, 'manifest.json');
	if (!existsSync(man)) {
		const t0 = Date.now(), tmp = mkdtempSync('/tmp/build-perf-gen-');
		try { build(tmp, FIXTURE_DIR); renameSync(tmp, FIXTURE_DIR); }
		catch (e) { if (existsSync(man)) { rmSync(tmp, { recursive: true, force: true }); } else { rmSync(tmp, { recursive: true, force: true }); throw e; } } // another run won the rename
		log(`fixture v${FIXTURE_VERSION} generated in ${Math.round((Date.now() - t0) / 1000)} s`);
	}
	const m = JSON.parse(readFileSync(man, 'utf8'));
	return { ...m, dir: FIXTURE_DIR, configDir: path.join(FIXTURE_DIR, 'claude') };
}

if (import.meta.url === `file://${process.argv[1]}`) { const m = ensureFixture({ log: console.log }); console.log(`${m.count} chats, ${(m.totalBytes / 1048576).toFixed(1)} MB, big ${m.big.id} ${(m.big.bytes / 1048576).toFixed(1)} MB, mid ${m.mid.bytes}, small ${m.small.bytes}`); }
