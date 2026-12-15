// One prompt for every Claude profile on this box (Ben, 2026-11-19: "a unified system prompt for the common memory items shared
// across the work, personal, and all profiles"). The text lives in ONE file (SHARED_PROMPT, default ~/.config/claude-shared/CLAUDE.md),
// and each profile's own <config dir>/CLAUDE.md imports it with an `@<path>` line, which Claude Code follows for terminal sessions
// and for build's chats alike (settingSources 'user'). So build never appends it itself: that would put it in a chat twice.
// ensureImports() adds the line where it is missing (at boot, and for a profile added from Settings); a profile's own notes stay
// in its CLAUDE.md, under the import. Edited from App Settings (GET/PUT /api/shared-prompt); a chat picks it up when its process starts.
import { promises as fs, readFileSync, writeFileSync, mkdirSync, renameSync, realpathSync, statSync, chmodSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';

const HOME = os.homedir();
export const SHARED_FILE = (process.env.SHARED_PROMPT || path.join(HOME, '.config/claude-shared/CLAUDE.md')).replace(/^~(?=\/)/, HOME);
export const MAX = 100_000;
// a temp name of its own next to the target (two writers never share one), the target's symlink followed and its mode kept
const tmpOf = (f) => `${f}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
const realOr = (f) => { try { return realpathSync(f); } catch { return f; } };
function replaceSync(file, text) {
	const real = realOr(file), tmp = tmpOf(real);
	let mode = null; try { mode = statSync(real).mode & 0o7777; } catch {}
	try { writeFileSync(tmp, text); if (mode != null) chmodSync(tmp, mode); renameSync(tmp, real); }
	catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
}
export const importLine = (file = SHARED_FILE) => `@${file}`;

// <config>/CLAUDE.md of an account: dir null = CLAUDE_CONFIG_DIR unset = ~/.claude
export const claudeMd = (dir) => path.join(dir || path.join(HOME, '.claude'), 'CLAUDE.md');

// does this CLAUDE.md text already import the shared file (as written, or as ~/…)?
export function hasImport(text, file = SHARED_FILE) {
	const tilde = file.startsWith(HOME + '/') ? '~' + file.slice(HOME.length) : null;
	return String(text || '').split('\n').some((l) => { const t = l.trim(); return t === `@${file}` || (tilde && t === `@${tilde}`); });
}

// put the import at the top of one CLAUDE.md (created when missing); returns 'added' | 'present' | an error message
export function ensureImport(dir, file = SHARED_FILE) {
	const md = claudeMd(dir);
	// a throwaway shared file (under the temp dir) is never written into a real profile: the line would outlive the file
	const tmpd = realOr(os.tmpdir()) + '/', inTmp = (f) => realOr(f).startsWith(tmpd) || f.startsWith(tmpd);
	if (inTmp(file) && !inTmp(path.dirname(md))) return 'skipped: a temporary shared file is only linked into temporary profiles';
	let text = '';
	try { text = readFileSync(md, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') return e.message; }
	if (hasImport(text, file)) return 'present';
	try {
		mkdirSync(path.dirname(md), { recursive: true });
		const head = `${importLine(file)}\n<!-- the line above is build's shared prompt for every profile (App Settings → Shared prompt); this profile's own notes follow -->\n`;
		replaceSync(md, head + (text ? '\n' + text : ''));
		return 'added';
	} catch (e) { return e.message; }
}

export function ensureImports(accounts, file = SHARED_FILE) {
	const out = {};
	for (const a of accounts) out[a.name] = ensureImport(a.dir, file);
	return out;
}

export async function readShared(file = SHARED_FILE) {
	try { const st = await fs.stat(file); return { text: await fs.readFile(file, 'utf8'), at: st.mtimeMs, path: file }; }
	catch (e) { if (e.code === 'ENOENT') return { text: '', at: 0, path: file }; throw e; }
}

let chain = Promise.resolve(); // saves one at a time
export function writeShared(text, file = SHARED_FILE) {
	if (typeof text !== 'string') return Promise.reject(Object.assign(new Error('text: a string'), { status: 400 }));
	if (text.length > MAX) return Promise.reject(Object.assign(new Error(`Too long: ${MAX.toLocaleString()} characters at most.`), { status: 400 }));
	const body = text.replace(/\r\n/g, '\n').trimEnd();
	const run = chain.then(async () => {
		await fs.mkdir(path.dirname(realOr(file)), { recursive: true });
		replaceSync(file, body ? body + '\n' : '');
		return readShared(file);
	});
	chain = run.catch(() => {});
	return run;
}

// what the page shows under the box: which profiles import it
export function importState(accounts, file = SHARED_FILE) {
	return accounts.map((a) => { let t = ''; try { t = readFileSync(claudeMd(a.dir), 'utf8'); } catch {} return { name: a.name, file: claudeMd(a.dir), imports: hasImport(t, file) }; });
}

/* Promoting a memory note into the shared notes (the memory explorer, lib/memory.mjs; Ben, 2026-12-01). The block goes into Ben's own
   part of the file, under a "From memory" heading, never inside the section memory-dream-unify keeps between its markers (that
   section is spliced in nightly, and the wrapper checks Ben's part did not change during its own run). Pure text functions, line based:
   a block is matched only as whole lines, so Undo never cuts into a line Ben has since extended. */
export const PROMOTED_HEADING = '## From memory (promoted in build)';
const UNIFY_RE = /^<!-- memory-dream-unify:begin/m; // the nightly section starts where its marker starts a line
const split = (text) => { text = String(text || '').replace(/\r\n/g, '\n'); const m = UNIFY_RE.exec(text); return m ? [text.slice(0, m.index), text.slice(m.index)] : [text, '']; };
const join = (lines, post) => { while (lines.length && !lines.at(-1).trim()) lines.pop(); const head = lines.join('\n'); return post ? `${head}${head ? '\n\n' : ''}${post}` : head ? `${head}\n` : ''; };
// the block as it is stored: trimmed, '#'/'##' headings demoted to '###' (they would end the From-memory section), the nightly job's
// marker text refused (its split would start the section inside Ben's part)
export function promotedBlock(block) {
	block = String(block || '').replace(/\r\n/g, '\n').trim();
	if (!block) throw Object.assign(new Error('Nothing to add.'), { status: 400 });
	if (/memory-dream-unify:/.test(block)) throw Object.assign(new Error('The lines quote the nightly tidy’s markers (memory-dream-unify:…); take that text out first.'), { status: 400 });
	return block.split('\n').map((l) => l.replace(/^#{1,2}(?=\s)/, '###')).join('\n');
}
const sectionEnd = (lines, h) => { for (let i = h + 1; i < lines.length; i++) if (/^#{1,2}\s/.test(lines[i])) return i; return lines.length; };
export function addPromoted(text, block) {
	block = promotedBlock(block);
	const [pre, post] = split(text); const lines = pre.replace(/\n+$/, '').split('\n'); if (lines.length === 1 && !lines[0]) lines.pop();
	const h = lines.findIndex((l) => l.trim() === PROMOTED_HEADING);
	if (h < 0) { if (lines.length) lines.push(''); lines.push(PROMOTED_HEADING, ...block.split('\n')); return join(lines, post); }
	const end = sectionEnd(lines, h); let e = end; while (e > h + 1 && !lines[e - 1].trim()) e--;
	const ins = [...(e > h + 1 ? [''] : []), ...block.split('\n'), ...(end < lines.length ? [''] : [])];
	lines.splice(e, end - e, ...ins);
	return join(lines, post);
}
// the same block taken out again (Undo): only when it is there exactly once, as whole lines, in Ben's part; null otherwise.
// An emptied "From memory" heading goes too, and the blank lines around the block collapse to one.
export function removePromoted(text, block) {
	let b; try { b = promotedBlock(block).split('\n'); } catch { return null; }
	const [pre, post] = split(text); const lines = pre.replace(/\n+$/, '').split('\n');
	const hits = []; for (let i = 0; i + b.length <= lines.length; i++) if (b.every((l, k) => lines[i + k] === l)) hits.push(i);
	if (hits.length !== 1) return null;
	const i = hits[0]; let a = i, z = i + b.length;
	if (a > 0 && !lines[a - 1].trim()) a--; else if (z < lines.length && !lines[z].trim()) z++;
	lines.splice(a, z - a);
	const h = lines.findIndex((l) => l.trim() === PROMOTED_HEADING);
	if (h >= 0 && lines.slice(h + 1, sectionEnd(lines, h)).every((l) => !l.trim())) { let a2 = h, z2 = sectionEnd(lines, h); if (a2 > 0 && !lines[a2 - 1].trim() && z2 < lines.length) a2--; lines.splice(a2, z2 - a2); }
	return join(lines, post);
}
