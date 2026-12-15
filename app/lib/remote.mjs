// Files on OTHER machines for the read-only file viewer (Ben, 2026-11-16: "work generally, not with a reader script on the
// remote machines"). Plain ssh as the invoking user, NOTHING installed remotely. Safety rules, all enforced here:
//  - every command is execFile/spawn with an argv ARRAY: no local shell ever sees the host or the path;
//  - the host is validated (HOST_RE, never starting with "-") so it cannot become an ssh option;
//  - the path travels base64-encoded inside a fixed script, so remote quoting cannot be broken by a file name;
//  - the scripts only read: stat, find/ls, head, tail (POSIX) or Get-Item/Get-ChildItem/ReadAllBytes (PowerShell).
// There is no deny list here (secret filtering is off, as for local files; server.mjs applies HIDDEN only with FILE_HIDE=1).
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';

const fail = (status, message) => Object.assign(new Error(message), { status });
export const HOST_RE = /^[A-Za-z0-9._@-]+$/;
const WIN_ABS = /^[A-Za-z]:[\\/]/;
// host:path where path is POSIX absolute, ~ or a Windows drive path. "//" after the colon is a URL, not a path.
const REF = /^([^:/\\\s]+):(\/(?!\/).*|\/$|~(?:\/.*)?|[A-Za-z]:[\\/].*)$/s;

// null = a local path. Else { host, p } (p still carries no :LINE; the caller strips that first).
export function parseRemote(raw, { defaultHost } = {}) {
	if (WIN_ABS.test(raw)) throw fail(400, 'A Windows path needs its host: write host:C:\\path (for example me@windows-pc.lan:C:\\Users\\me).');
	const m = REF.exec(raw);
	if (m) {
		const host = m[1];
		if (host.startsWith('-') || !HOST_RE.test(host)) throw fail(400, 'bad host name');
		return { host, p: m[2] };
	}
	if (/^\/Users\//.test(raw)) { // a Mac path with no host: the session's account decides which Mac
		if (!defaultHost) throw fail(400, 'No default host for /Users paths: write host:/Users/…');
		return { host: defaultHost, p: raw };
	}
	return null;
}
export const isWinPath = (p) => WIN_ABS.test(p);
// lexical clean-up of an absolute POSIX path (the remote shell already expanded ~)
export const cleanPosix = (p) => path.posix.normalize(p).replace(/(.)\/$/, '$1');

/* ---------- ssh ---------- */
const RUN_DIR = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
const sshArgs = (host) => ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', '-o', 'LogLevel=ERROR',
	'-o', 'ControlMaster=auto', '-o', `ControlPath=${RUN_DIR}/build-ssh-%C`, '-o', 'ControlPersist=60', host];
const TIMEOUT = Number(process.env.REMOTE_TIMEOUT_MS || 20_000);

function sshError(code, stderr) {
	const line = String(stderr || '').split('\n').map((s) => s.trim()).filter((s) => s && !/post-quantum|store now|openssh\.com\/pq|^\*\*/i.test(s))[0] || '';
	if (/Permission denied \(/.test(line)) return fail(502, `host refused the ssh login (${line})`);
	return fail(502, `host unreachable${line ? ` (${line.slice(0, 160)})` : ''}`);
}
// Run one remote command to the end. The remote command is ONE string (ssh joins its arguments with spaces anyway).
function run(host, command, { timeout = TIMEOUT, maxBuffer = 16 << 20 } = {}) {
	return new Promise((resolve, reject) => {
		execFile('ssh', [...sshArgs(host), command], { encoding: 'buffer', timeout, maxBuffer, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
			if (err && err.killed) return reject(fail(504, 'host timed out'));
			if (err && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(fail(413, 'too much output from the host'));
			const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
			if (code === 255) return reject(sshError(code, stderr.toString()));
			resolve({ code, stdout, stderr: stderr.toString() });
		});
	});
}
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const psEncoded = (script) => `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`;

// Each host's OS, found once: `uname -s` (POSIX), else PowerShell (Windows OpenSSH). Unreachable hosts are not cached.
const kinds = new Map();
export async function hostKind(host) {
	if (kinds.has(host)) return kinds.get(host);
	let kind = null;
	const u = await run(host, 'uname -s', { timeout: 10_000 });
	if (u.code === 0 && /^(Darwin|Linux|[A-Za-z]*BSD|SunOS)\b/.test(u.stdout.toString().trim())) kind = 'posix';
	else {
		const w = await run(host, psEncoded("'WINHOST'"), { timeout: 15_000 });
		if (w.code === 0 && /WINHOST/.test(w.stdout.toString())) kind = 'win';
	}
	if (!kind) throw fail(502, 'that host answers ssh but is neither POSIX nor PowerShell');
	kinds.set(host, kind);
	return kind;
}

/* ---------- POSIX hosts ---------- */
// $1 = base64 path, $2 = mode, $3/$4 = numbers. No single quotes inside: the script is wrapped in them for the remote shell.
// Header (5 lines): OK, type (d|f|o), "size mtime", the path with ~ expanded, its realpath. Then, for mode "read", a folder
// listing ("K size mtime name", K = d for a folder after following links) or the first $3 bytes of a file; for "cat", $4 bytes from byte $3 (1-based).
const POSIX_SCRIPT = [
	'p=$(printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D)',
	'case "$p" in "~") p=$HOME;; "~/"*) p=$HOME/${p#"~/"};; esac',
	'[ -e "$p" ] || { echo NOTFOUND; exit 0; }',
	'[ -r "$p" ] || { echo DENIED; exit 0; }',
	'if [ -d "$p" ]; then t=d; elif [ -f "$p" ]; then t=f; else t=o; fi',
	'r=$(realpath "$p" 2>/dev/null || printf %s "$p")',
	'if [ "$(uname -s)" = Darwin ]; then s=$(stat -f "%z %m" "$p"); else s=$(stat -c "%s %Y" "$p"); fi',
	'printf "OK\\n%s\\n%s\\n%s\\n%s\\n" "$t" "$s" "$p" "$r"',
	'case "$2" in',
	'read) if [ "$t" = d ]; then',
	'if [ "$(uname -s)" = Darwin ]; then stat -L -f "%Sp %z %m %N" "$p"/* "$p"/.[!.]* "$p"/..?* 2>/dev/null | head -n 20000; else find "$p/" -maxdepth 1 -mindepth 1 -printf "%Y %s %T@ %f\\n" 2>/dev/null | head -n 20000; fi',
	'elif [ "$t" = f ]; then head -c "$3" "$p"; fi;;',
	'cat) if [ "$t" = f ]; then tail -c +"$3" "$p" | head -c "$4"; fi;;',
	'esac',
].join('\n');
const posixCommand = (p, mode, a = 0, b = 0) => `sh -c '${POSIX_SCRIPT}' sh ${b64(p)} ${mode} ${Number(a) | 0} ${Number(b) | 0}`;
const NL = 0x0a;
function splitHeader(buf, lines) { // the first `lines` lines as strings, and the bytes after them
	const out = []; let at = 0;
	for (let i = 0; i < lines; i++) { const e = buf.indexOf(NL, at); if (e < 0) return null; out.push(buf.subarray(at, e).toString('utf8').replace(/\r$/, '')); at = e + 1; }
	return { lines: out, rest: buf.subarray(at) };
}
function posixInfo(out) {
	const first = out.subarray(0, 12).toString();
	if (first.startsWith('NOTFOUND')) throw fail(404, 'not found');
	if (first.startsWith('DENIED')) throw fail(403, 'permission denied');
	const h = splitHeader(out, 5);
	if (!h || h.lines[0] !== 'OK') throw fail(502, 'the host gave an unexpected answer');
	const [size, mtime] = h.lines[2].split(' ').map(Number);
	return { head: { type: h.lines[1], size, mtime: mtime * 1000, lex: cleanPosix(h.lines[3]), real: h.lines[4] }, rest: h.rest };
}
function posixEntries(rest) {
	const entries = [];
	for (const line of rest.toString('utf8').split('\n')) {
		const m = /^(\S+) (\d+) (\d+)(?:\.\d+)? (.+)$/.exec(line); if (!m) continue;
		const name = m[4].replace(/^.*\//, ''); if (!name) continue; // macOS prints the whole path
		entries.push({ name, dir: m[1][0] === "d" || undefined, size: Number(m[2]), mtime: Number(m[3]) * 1000 });
	}
	return entries;
}

/* ---------- Windows hosts (PowerShell over OpenSSH) ---------- */
// The script answers one base64'd JSON object: { err } or { lex, real, dir, size, mtime, entries?, data? (base64 bytes) }.
function psScript(p, off, len) {
	return [
		"$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$o=@{}",
		`$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(p)}'))`,
		"if($p -eq '~' -or $p.StartsWith('~/') -or $p.StartsWith('~\\')){$p=$HOME+$p.Substring(1)}",
		'try{',
		"if(-not(Test-Path -LiteralPath $p)){$o.err='notfound'}else{",
		'$i=Get-Item -LiteralPath $p -Force;$o.lex=$i.FullName;$o.real=$i.FullName;$o.dir=[bool]$i.PSIsContainer;$o.mtime=[DateTimeOffset]::new($i.LastWriteTimeUtc).ToUnixTimeMilliseconds()',
		'if($o.dir){$o.size=0;$o.entries=@(Get-ChildItem -LiteralPath $p -Force -ErrorAction SilentlyContinue|Select-Object -First 5000|ForEach-Object{@{n=$_.Name;d=[bool]$_.PSIsContainer;s=$(if($_.PSIsContainer){[int64]0}else{[int64]$_.Length});m=[DateTimeOffset]::new($_.LastWriteTimeUtc).ToUnixTimeMilliseconds()}})}',
		`else{$o.size=[int64]$i.Length;$n=[int64][Math]::Min(${Number(len) | 0},$o.size-${Number(off) | 0});if($n -gt 0){$fs=[IO.File]::Open($p,'Open','Read','ReadWrite');try{[void]$fs.Seek(${Number(off) | 0},0);$buf=New-Object byte[] $n;$t=0;while($t -lt $n){$r=$fs.Read($buf,$t,$n-$t);if($r -le 0){break};$t+=$r};$o.data=[Convert]::ToBase64String($buf,0,$t)}finally{$fs.Close()}}}`,
		'}}catch [UnauthorizedAccessException]{$o=@{err=\'denied\'}}catch{$o=@{err=\'error\';msg=$_.Exception.Message}}',
		'[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $o -Compress -Depth 5)))',
	].join('\n');
}
export const WIN_MAX = 50 << 20;
async function winFetch(host, p, off, len) {
	const r = await run(host, psEncoded(psScript(p, off, len)), { maxBuffer: Math.ceil(WIN_MAX * 1.4) + (4 << 20), timeout: len > (4 << 20) ? 120_000 : TIMEOUT });
	let o; try { o = JSON.parse(Buffer.from(r.stdout.toString().trim(), 'base64').toString('utf8')); } catch { throw fail(502, 'the host gave an unexpected answer'); }
	if (o.err === 'notfound') throw fail(404, 'not found');
	if (o.err === 'denied') throw fail(403, 'permission denied');
	if (o.err) throw fail(502, `the host said: ${String(o.msg || o.err).slice(0, 200)}`);
	return {
		head: { type: o.dir ? 'd' : 'f', size: o.size, mtime: o.mtime, lex: o.lex, real: o.real },
		entries: o.dir ? (o.entries || []).map((e) => ({ name: e.n, dir: e.d || undefined, size: e.s, mtime: e.m })) : null,
		data: o.data ? Buffer.from(o.data, 'base64') : Buffer.alloc(0),
	};
}

/* ---------- what server.mjs calls ---------- */
// → { host, win, type: d|f|o, size, mtime, lex, real, entries? (folders), data? (file bytes, up to `len`) }. Throws errors with .status.
export async function fetchInfo(host, p, { len = 0 } = {}) {
	const kind = await hostKind(host);
	if (kind === 'win') { const w = await winFetch(host, p, 0, len); return { host, win: true, ...w.head, entries: w.entries, data: w.data }; }
	const r = await run(host, posixCommand(p, 'read', len), { maxBuffer: len + (8 << 20) });
	const { head, rest } = posixInfo(r.stdout);
	return { host, win: false, ...head, entries: head.type === 'd' ? posixEntries(rest) : null, data: head.type === 'f' ? rest : Buffer.alloc(0) };
}
// Stream bytes [start, stop] (inclusive) of a file into `res` (headers already sent). POSIX: ssh's stdout is piped straight
// through; Windows: PowerShell reads the slice and it is sent as one buffer (50 MB cap).
export async function pipeBytes(host, p, win, start, stop, res) {
	const len = stop - start + 1;
	if (win) {
		if (len > WIN_MAX) throw fail(413, 'too big to fetch from a Windows host (50 MB limit)');
		const w = await winFetch(host, p, start, len); res.end(w.data); return;
	}
	const child = spawn('ssh', [...sshArgs(host), posixCommand(p, 'cat', start + 1, len)], { stdio: ['ignore', 'pipe', 'ignore'] });
	await pipeChild(child, res);
}
// ssh's stdout into `res`, minus the script's 5 header lines. Backpressure: when res.write() says full, ssh's pipe is paused
// until 'drain' (so a slow browser does not make the server buffer the file); the idle timer does not run while paused.
export async function pipeChild(child, res, timeout = TIMEOUT) {
	let idle = null, paused = false;
	const arm = () => { clearTimeout(idle); idle = paused ? null : setTimeout(() => child.kill('SIGKILL'), timeout); };
	arm();
	const rest = new Promise((resolve) => { child.on('close', () => { clearTimeout(idle); resolve(); }); child.on('error', () => { clearTimeout(idle); resolve(); }); });
	res.on('close', () => child.kill('SIGKILL'));
	const send = (buf) => {
		if (res.write(buf) !== false || paused) return;
		paused = true; clearTimeout(idle); idle = null; child.stdout.pause();
		res.once('drain', () => { paused = false; child.stdout.resume(); arm(); });
	};
	let head = Buffer.alloc(0), past = false;
	child.stdout.on('data', (chunk) => {
		if (!paused) arm();
		if (past) { send(chunk); return; }
		head = Buffer.concat([head, chunk]);
		const h = splitHeader(head, 5); if (!h) return;
		past = true; if (h.rest.length) send(h.rest);
	});
	await rest; res.end();
}
