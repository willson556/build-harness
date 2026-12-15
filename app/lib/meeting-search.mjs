/* The only file access of a meeting-insight lookup (lib/meeting-insights.mjs; review 2026-12-02: the helper's built-in Grep/Glob/Read could
   reach secrets inside a project). Two in-process tools the research loop offers the model, nothing else touches files:
   - searchNotes(): spawns `rg` itself over fixed roots only (never a path the model names), text/code extensions only, no hidden files,
     no symlinks followed, no secret-looking names, small result cap, its own process group SIGKILLed at LIMIT_MS.
   - readNote(): one file under the roots, extension allow-list, secret-name deny list on the path as given AND after realpath, size cap.
   Results are scrubbed for obvious secrets (redact()) and handed to the model as DATA. */
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

export const SL = { LIMIT_MS: 20_000, MAX_LINES: 40, MAX_BYTES: 3000, READ_BYTES: 5000, MAX_FILE: 1_000_000, MAX_DEPTH: 6 };
export const EXTS = ['md', 'txt', 'json', 'yaml', 'yml', 'csv', 'mjs', 'js', 'ts', 'py', 'html', 'css', 'rs', 'go', 'c', 'h', 'cpp']; // no ini/cfg/toml/sh/env: those hold settings and secrets
const EXT_RE = new RegExp(`\\.(${EXTS.join('|')})$`, 'i');
// a path (relative to its root) that may hold secrets or bulk data: refused on any segment
export const SECRET_RE = /(^|\/)(\.env[^/]*|\.npmrc|\.netrc|\.pgpass|auth\.json|voice\.json|id_[^/]*|[^/]*(credential|token|secret|passw)[^/]*|[^/]*\.(pem|key|p8|p12|pfx|crt|kdbx)|(?:config|settings|secrets?|credentials?)(?:\.[^/]*)?|node_modules|\.git|\.ssh|\.aws|\.gnupg|data|media|[^/]*\.shots)(\/|$)/i;
const EXCLUDE = ['config', 'config.*', 'settings', 'settings.*', 'secrets', 'secrets.*', 'credentials', 'credentials.*', '.env*', '*.pem', '*.key', '*.p8', '*.p12', '*.pfx', '*.crt', '*.kdbx', 'id_*', '*credential*', '*token*', '*secret*', '*passw*', 'auth.json', 'voice.json', '.npmrc', '.netrc', '.pgpass', 'node_modules', '.git', 'data', 'media', '*.shots'];
// [pattern, replacement]: well-known token shapes, name=value / "name": "value" pairs whose name says secret (no leading \b: DB_PASSWORD, my_token,
// STRIPE_SECRET_KEY, client_secret, aws_secret_access_key), a Bearer value, and the password in URL user info
const NAME = String.raw`[\w.-]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|credential)[\w.-]*`;
const SECRET_VALUES = [
	[/(?:sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+)/g, '[redacted]'],
	[new RegExp(`(${NAME}["']?\\s*[:=]\\s*["']?)[^\\s"',;]{3,}`, 'gi'), '$1[redacted]'],
	[/(\bBearer\s+)[A-Za-z0-9._~+\/=-]{6,}/gi, '$1[redacted]'],
	[/(:\/\/[^\s:\/@]+:)[^\s@\/]+(@)/g, '$1[redacted]$2'],
	[/-----BEGIN [A-Z ]*PRIVATE KEY-----[^]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]']
];
export const redact = (t) => SECRET_VALUES.reduce((s, [re, to]) => s.replace(re, to), String(t));

const inside = (p, r) => p === r || p.startsWith(`${r}${path.sep}`);
// a file the model may read: -> {file} (the real path) or {error}
export async function okFile(file, roots, { max = SL.MAX_FILE } = {}) {
	const abs = path.resolve(String(file || ''));
	const root = roots.find((r) => inside(abs, r)); if (!root) return { error: 'outside the folders you may look in' };
	const rel = path.relative(root, abs);
	if (SECRET_RE.test(rel) || !EXT_RE.test(abs)) return { error: 'not a readable note or document' };
	let real, rroot;
	try { real = await fs.realpath(abs); rroot = await fs.realpath(root); } catch { return { error: 'no such file' }; }
	if (!inside(real, rroot)) return { error: 'outside the folders you may look in' };
	const relReal = path.relative(rroot, real);
	if (SECRET_RE.test(relReal) || !EXT_RE.test(real)) return { error: 'not a readable note or document' };
	const st = await fs.stat(real).catch(() => null);
	if (!st?.isFile()) return { error: 'not a file' };
	if (st.size > max) return { error: 'file too large; search it instead' };
	return { file: real };
}
export async function readNote(file, roots, { offset = 0 } = {}) {
	const ok = await okFile(file, roots); if (ok.error) return ok;
	let h; try { h = await fs.open(ok.file, 'r'); const b = Buffer.alloc(SL.READ_BYTES); const start = Math.max(0, Math.min(Number(offset) || 0, SL.MAX_FILE)); const { bytesRead } = await h.read(b, 0, SL.READ_BYTES, start); return { text: redact(b.subarray(0, bytesRead).toString('utf8')), more: bytesRead === SL.READ_BYTES }; }
	catch { return { error: 'could not read it' }; } finally { await h?.close().catch(() => {}); }
}
export const killGroup = (child, sig = 'SIGKILL') => { try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch {} } };
// rg over `roots` (absolute folders or files chosen by the caller). spawnFn injectable for tests. -> {text} or {error}
// a root as rg may see it: its realpath, or null when it is gone or leads outside the folder it sits in (a symlinked project folder)
export async function realRoot(r) {
	try { const real = await fs.realpath(r), parent = await fs.realpath(path.dirname(r)); const rel = path.relative(parent, real); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) ? real : null; } catch { return null; }
}
export async function searchNotes(query, roots0, { signal, spawnFn = spawn, limitMs = SL.LIMIT_MS, bin = 'rg' } = {}) {
	const roots = (await Promise.all(roots0.map(realRoot))).filter(Boolean);
	return new Promise((done) => {
		const q = String(query || '').slice(0, 200).trim();
		if (q.length < 2) return done({ error: 'give a longer search text' });
		if (!roots.length) return done({ text: '(nothing to search there)' });
		const args = ['--no-config', '--line-number', '--no-heading', '--color', 'never', '--with-filename', '--max-filesize', '1M', '--max-depth', String(SL.MAX_DEPTH), '--max-count', '2', '--max-columns', '200', '--max-columns-preview', '-i', '-F', '--no-messages', '--no-follow',
			'--iglob', `*.{${EXTS.join(',')}}`, ...EXCLUDE.flatMap((x) => ['--iglob', `!${x}`]), '-e', q, '--', ...roots];
		let child; try { child = spawnFn(bin, args, { detached: true, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return done({ error: 'search is not available' }); }
		const lines = []; let bytes = 0, buf = '', finished = false, timedOut = false, closed = false;
		const end = (r) => { if (finished) return; finished = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); if (!closed) killGroup(child); done(r); }; // never signal a pid after it exited (it could be reused)
		const timer = setTimeout(() => { timedOut = true; end({ text: `${lines.join('\n')}\n(search stopped after ${Math.round(limitMs / 1000)} s)`.trim() }); }, limitMs); timer.unref?.();
		const onAbort = () => end({ error: 'cancelled' }); signal?.addEventListener('abort', onAbort);
		child.stdout.on('data', (d) => {
			buf += d.toString('utf8');
			let i; while ((i = buf.indexOf('\n')) >= 0) {
				const l = redact(buf.slice(0, i)); buf = buf.slice(i + 1);
				if (!l) continue;
				lines.push(l); bytes += l.length + 1;
				if (lines.length >= SL.MAX_LINES || bytes >= SL.MAX_BYTES) return end({ text: `${lines.join('\n')}\n(more matches left out; narrow the search)` });
			}
		});
		child.on('error', () => end({ error: 'search is not available' }));
		child.on('close', () => { closed = true; if (!timedOut) end({ text: lines.length ? lines.join('\n') : '(no matches)' }); });
	});
}
