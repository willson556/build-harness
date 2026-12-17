// Tunnel machines in build's Desktop view (Ben, 2026-11-30 and 12-01; plan: tunnel repo, docs/workshop-2026-11-30.md, "Plan: tunnel
// desktops in build"). `tunnel` is Ben's own remote-access tool: machines keep a websocket to the relay on the maintainer's server (tunnel-relay.service,
// :8101) and that server is logged in as a CLI client, so build (running as ben) only calls the CLI:
//   tunnel ls --json                  the machine list (synced every 15 s; online machines with desktop:true become tabs)
//   tunnel vnc <id> --unix <sock>     RFB on a 0600 unix socket, one process however many viewers (lib/wsbridge.mjs pipes to it)
//   tunnel shot <id> -o f --json      a screenshot; width x height are desktop pixels
//   tunnel act <id> --json '[...]'    build's desktop_act actions, done by the agent on the machine
// Machines are always named to the CLI by their id (a name may be a substring of another). Nothing here runs in a request path except
// shot/act/vnc for one machine; the list is read from memory. Settings → "Show tunnel machines" (prefs showTunnel) turns the polling off.
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs, constants as FS } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './term.mjs';

// how long ago a machine joined, in words ("just now", "12 min ago", "3 h ago"); it said "1 h ago" a minute after joining (Ben's demo)
export const joinedAgo = (joined, now = Date.now()) => { const m = Math.floor(Math.max(0, now - joined) / 60_000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`; };
export const NEW_MS = 24 * 3600_000; // a machine that joined less than a day ago gets the "new" badge (joining needs no approval)
const err = (status, msg) => Object.assign(new Error(msg), { status });

// the CLI's "error: 503 Service Unavailable: machine is offline" → the part a person reads, in words Ben knows
export function tunnelError(raw, name = 'the machine') {
	const line = String(raw || '').trim().split('\n').filter(Boolean).at(-1) || '';
	const msg = line.replace(/^(error|vnc|tunnel):\s*/i, '').replace(/^\d{3} [A-Za-z ]+:\s*/, '').trim();
	if (/machine is offline/i.test(msg)) return `${name} is offline`;
	if (/no active console session/i.test(msg)) return `${name}: nobody is at the screen (no active console session)`;
	if (/remote desktop is turned off/i.test(msg)) return `${name}: remote desktop is turned off on this machine`;
	if (/no such machine/i.test(msg)) return `${name} is no longer registered with the tunnel`;
	if (/ECONNREFUSED|connection refused|relay/i.test(msg)) return `the tunnel relay is not answering (${msg.slice(0, 160)})`;
	return msg.slice(0, 300) || 'the tunnel command failed';
}

// t-<name>: lower case, anything else a dash; two names that come out the same get the machine id's start
export function tunnelIds(machines) {
	const out = new Map(), used = new Set();
	for (const m of [...machines].sort((a, b) => String(a.created).localeCompare(String(b.created)))) {
		let id = `t-${String(m.name || m.id).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 30) || 'machine'}`;
		if (used.has(id)) id = `${id}-${String(m.id).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6)}`;
		used.add(id); out.set(m.id, id);
	}
	return out;
}

export class TunnelDesk {
	constructor({ bin, creds, relay = '', syncMs = 15_000, off = false, publicUrl = '' } = {}) {
		Object.assign(this, { bin, creds, relay, syncMs, off, publicUrl });
		this.machines = [];  // the last good `tunnel ls`, every machine (shells work on all of them)
		this.ok = false;     // the CLI and its client login are there
		this.error = null;   // the last sync's failure, for the page
		this.fails = 0;
	}
	env() { return cleanEnv(this.relay ? { TUNNEL_RELAY: this.relay } : {}); }
	// input: written to the CLI's stdin (act's actions: one argument may be at most 128 KB on Linux)
	run(args, { timeout = 20_000, name, input = null } = {}) {
		return new Promise((resolve, reject) => {
			const p = execFile(this.bin, args, { env: this.env(), timeout, maxBuffer: 8 << 20 }, (e, stdout, stderr) => {
				if (e) return reject(err(e.killed ? 504 : 502, e.killed ? `${name || 'the machine'}: the tunnel command took too long` : tunnelError(stderr || e.message, name)));
				resolve(String(stdout));
			});
			p.stdin?.on('error', () => {}); // the CLI may exit before reading it (it failed): its stderr says why
			if (input != null) p.stdin?.end(input); else p.stdin?.end();
		});
	}
	async check() {
		const can = (p, mode) => fs.access(p, mode).then(() => true, () => false);
		this.ok = !this.off && (await can(this.bin, FS.X_OK)) && (await can(this.creds, FS.R_OK));
		return this.ok;
	}
	// the machine list; a failure keeps the last one once (a blip), then empties it (a relay that is down reaches nothing)
	async sync() {
		if (!(await this.check())) { this.machines = []; this.error = null; return this.machines; }
		try {
			const j = JSON.parse(await this.run(['ls', '--json'], { timeout: 15_000 }));
			this.machines = (Array.isArray(j.machines) ? j.machines : []).filter((m) => m && typeof m.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(m.id));
			this.error = null; this.fails = 0;
		} catch (e) {
			this.error = e.message; if (++this.fails >= 2) this.machines = [];
			if (this.fails === 1 || this.fails % 20 === 0) console.error(`[tunnel] ls failed (${this.fails}): ${e.message}`);
		}
		return this.machines;
	}
	find(nameOrId) { const s = String(nameOrId || ''); return this.machines.find((m) => m.id === s) || this.machines.find((m) => m.name === s) || null; }

	// RFB on a unix socket for one machine: every connection to it is one viewer (tunnel vnc). Errors per viewer come on stderr
	// ("vnc: 503 …: no active console session"); onErr gets them cleaned.
	vnc(m, sock, onErr) {
		const p = spawn(this.bin, ['vnc', m.id, '--unix', sock], { env: this.env(), stdio: ['ignore', 'ignore', 'pipe'] });
		let buf = '';
		p.stderr.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) onErr?.(tunnelError(l, m.name), l); } if (buf.length > 4000) buf = buf.slice(-2000); });
		p.on('error', (e) => onErr?.(`could not run tunnel: ${e.message}`, e.message));
		return p;
	}
	tmp() { return path.join(os.tmpdir(), `build-tunnel-shot-${randomBytes(6).toString('hex')}.jpg`); }
	// a JPEG of the machine's screen, and its size in desktop pixels
	async shot(m, { maxWidth = 0 } = {}) {
		const f = this.tmp();
		try {
			const info = JSON.parse(await this.run(['shot', m.id, '-o', f, '--json', ...(maxWidth ? ['--max-width', String(Math.round(maxWidth))] : [])], { timeout: 70_000, name: m.name }));
			return { jpg: await fs.readFile(f), width: info.width, height: info.height };
		} finally { await fs.rm(f, { force: true }); }
	}
	// actions in build's desktop_act format, done by the agent; with shot, a picture afterwards in the same connection
	async act(m, actions, { shot = false, maxWidth = 0 } = {}) {
		// the CLI's own limit is 5 min; typing is 30 ms a character on the machine (Windows 11 Notepad garbles faster input)
		const f = shot ? this.tmp() : null;
		try {
			const out = await this.run(['act', m.id, '--json', '-', ...(f ? ['--shot', f, '--info-json', ...(maxWidth ? ['--max-width', String(Math.round(maxWidth))] : [])] : [])], { timeout: 330_000, name: m.name, input: JSON.stringify(actions) });
			if (!f) return {};
			const info = JSON.parse(out.trim().split('\n').at(-1) || '{}');
			return { jpg: await fs.readFile(f), width: info.width, height: info.height };
		} finally { if (f) await fs.rm(f, { force: true }); }
	}
	/* A file into the machine's own Downloads folder (Ben, 2026-12-07: "send a file to a tunnel machine (via the tunnel CLI)"). `tunnel cp`
	   replaces whatever is at the path it is given, so first `tunnel exec` runs a short script there (putScript) that finds the Downloads
	   folder (an installed Windows agent runs as SYSTEM: the folder of the user signed in at the screen), takes the first free name ("name
	   (2).ext", like the local upload) by creating it empty and exclusively, and prints its path; then `tunnel cp` fills exactly that file.
	   A copy that fails removes the empty file again. The name is handed over base64-encoded, so no character of it is ever shell syntax. */
	async put(m, file, name) {
		name = tunnelName(name);
		const win = /^windows/i.test(m.os || ''), shell = win ? 'powershell' : 'sh', b64 = Buffer.from(String(name), 'utf8').toString('base64');
		const out = await this.run(['exec', '--shell', shell, '--timeout', '60s', m.id, '-'], { timeout: 75_000, name: m.name, input: putScript(win, b64) });
		const dest = out.trim().split(/\r?\n/).filter(Boolean).at(-1)?.trim() || '';
		if (!dest || /[\u0000-\u001f]/.test(dest)) throw err(502, `${m.name}: no Downloads folder found there`);
		try { await this.run(['cp', file, `${m.id}:${dest}`], { timeout: 30 * 60_000, name: m.name }); }
		catch (e) {
			await this.run(['exec', '--shell', shell, '--timeout', '30s', m.id, '-'], { timeout: 45_000, name: m.name, input: dropScript(win, Buffer.from(dest, 'utf8').toString('base64')) }).catch(() => {});
			throw e;
		}
		return { path: dest };
	}
}

// a name every machine takes (review, 2026-12-07): Windows refuses : < > " | ? * and the device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9,
// with any extension: "con.txt" is the console too) and drops trailing dots and spaces; those characters become _ and a device name
// gets a leading _. The name is already a plain file name (routes/desktop.mjs safeName)
export function tunnelName(name) {
	let n = String(name || '').replace(/[:<>"|?*]/g, '_').replace(/[. ]+$/, '');
	if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(n)) n = `_${n}`;
	return n || 'upload';
}
// the script `tunnel exec` runs on the machine for put(): prints the path of a new, empty file in its Downloads folder, named after b64
export function putScript(win, b64) {
	if (win) return [
		'$ErrorActionPreference = "Stop"',
		'try {', // one line of words on stderr when it fails (the CLI's reason, tunnelError), not PowerShell's six-line report
		`$n = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))`,
		'$home0 = $env:USERPROFILE',
		'if ([Security.Principal.WindowsIdentity]::GetCurrent().IsSystem) {',
		'  $cu = (Get-CimInstance Win32_ComputerSystem).UserName',
		'  if (-not $cu) { throw "nobody is signed in at the screen, so there is no Downloads folder to put it in" }',
		'  $sid = (New-Object Security.Principal.NTAccount($cu)).Translate([Security.Principal.SecurityIdentifier]).Value',
		'  $home0 = (Get-CimInstance Win32_UserProfile -Filter "SID=\'$sid\'").LocalPath',
		'}',
		'$dl = Join-Path $home0 "Downloads"',
		'if (-not (Test-Path -LiteralPath $dl -PathType Container)) { New-Item -ItemType Directory -Path $dl | Out-Null }',
		'$ext = [IO.Path]::GetExtension($n); $stem = $n.Substring(0, $n.Length - $ext.Length)',
		'for ($i = 1; $i -lt 1000; $i++) {',
		'  $p = Join-Path $dl $(if ($i -eq 1) { $n } else { "$stem ($i)$ext" })',
		'  if (Test-Path -LiteralPath $p) { continue }',
		'  try { $f = [IO.File]::Open($p, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write); $f.Close(); Write-Output $p; exit 0 } catch [IO.IOException] { continue }',
		'}',
		'throw "too many files with that name"',
		'} catch { [Console]::Error.WriteLine("error: " + $_.Exception.Message); exit 1 }'].join('\n');
	return [
		'set -e',
		`n=$(printf %s '${b64}' | base64 -d)`,
		'd="$HOME/Downloads"; mkdir -p "$d"',
		'case "$n" in ?*.*) ext=".${n##*.}"; stem="${n%.*}";; *) ext=; stem="$n";; esac',
		'i=1; while [ "$i" -lt 1000 ]; do',
		'  if [ "$i" -eq 1 ]; then p="$d/$n"; else p="$d/$stem ($i)$ext"; fi',
		'  if ( set -C; : > "$p" ) 2>/dev/null; then printf \'%s\\n\' "$p"; exit 0; fi',
		'  i=$((i + 1))',
		'done',
		'echo "too many files with that name" >&2; exit 1'].join('\n');
}
// after a failed copy: the empty file putScript made goes again (only while it is still empty)
export function dropScript(win, b64) {
	if (win) return `$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))\nif ((Test-Path -LiteralPath $p) -and ((Get-Item -LiteralPath $p).Length -eq 0)) { Remove-Item -LiteralPath $p }`;
	return `p=$(printf %s '${b64}' | base64 -d)\n[ -f "$p" ] && [ ! -s "$p" ] && rm -f -- "$p"; exit 0`;
}
