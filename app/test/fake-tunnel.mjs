#!/usr/bin/env node
// A stand-in for Ben's `tunnel` CLI (lib/tunnel-desk.mjs), so tests never reach the real relay or machines. Build runs the CLI with a
// cleaned env, so the test points TUNNEL_BIN at a small shell wrapper that sets these and execs this file:
//   FAKE_TUNNEL_LS    a JSON file: what `tunnel ls --json` prints (missing = "error: relay down", exit 1)
//   FAKE_TUNNEL_LOG   every call is appended here as one JSON line {argv, relay}
//   FAKE_TUNNEL_RFB   `vnc --unix`: each connection is piped to this unix socket (a real VNC server, e.g. a test desktop's Xvnc)
//   FAKE_TUNNEL_VNC_ERR  `vnc --unix`: instead, print "vnc: <this>" on stderr and close each connection (a machine that refuses);
//                        with FAKE_TUNNEL_VNC_ERR_ID only for that machine id
//   FAKE_TUNNEL_FAIL  shot/act fail with this as the CLI's error line
//   FAKE_TUNNEL_HOME  `exec`/`cp`: the machine's home folder (a test folder). `exec --shell sh` runs the script with /bin/sh and that
//                     HOME; `exec --shell powershell` cannot run here, so the two scripts lib/tunnel-desk.mjs sends (put, drop) are
//                     done the same way in JS, from the base64 name in them
//   FAKE_TUNNEL_CP_FAIL  `cp` fails with this as the CLI's error line
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2), env = process.env;
if (env.FAKE_TUNNEL_LOG) fs.appendFileSync(env.FAKE_TUNNEL_LOG, JSON.stringify({ argv, relay: env.TUNNEL_RELAY || null }) + '\n');
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const die = (msg) => { process.stderr.write(`error: ${msg}\n`); process.exitCode = 1; };
// a 1x1 JPEG
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

const cmd = argv[0];
if (cmd === 'ls') {
	try { process.stdout.write(fs.readFileSync(env.FAKE_TUNNEL_LS, 'utf8')); } catch { die('Get "http://127.0.0.1:8101/tunnel/cli/machines": dial tcp 127.0.0.1:8101: connect: connection refused'); }
} else if (cmd === 'vnc') {
	const sock = flag('--unix');
	try { fs.rmSync(sock, { force: true }); } catch {}
	const srv = net.createServer((c) => {
		if (env.FAKE_TUNNEL_VNC_ERR && (!env.FAKE_TUNNEL_VNC_ERR_ID || env.FAKE_TUNNEL_VNC_ERR_ID === argv[1])) { process.stderr.write(`vnc: ${env.FAKE_TUNNEL_VNC_ERR}\n`); c.destroy(); return; }
		const up = net.connect(env.FAKE_TUNNEL_RFB);
		c.pipe(up); up.pipe(c);
		const end = () => { c.destroy(); up.destroy(); };
		c.on('error', end); up.on('error', end); c.on('close', end); up.on('close', end);
	});
	srv.listen(sock, () => { fs.chmodSync(sock, 0o600); process.stdout.write(`Desktop of ${argv[1]} at unix:${sock}\n`); });
	const bye = () => { try { fs.rmSync(sock, { force: true }); } catch {} process.exitCode = 0; srv.close(); process.kill(process.pid, 'SIGKILL'); };
	process.on('SIGTERM', bye); process.on('SIGINT', bye);
} else if (cmd === 'shot' || cmd === 'act') {
	if (env.FAKE_TUNNEL_FAIL) die(env.FAKE_TUNNEL_FAIL);
	else {
		if (cmd === 'act') { const j = flag('--json'); const text = j === '-' ? fs.readFileSync(0, 'utf8') : j; JSON.parse(text); if (env.FAKE_TUNNEL_LOG) fs.appendFileSync(env.FAKE_TUNNEL_LOG, JSON.stringify({ argv: ['act-input'], input: text }) + '\n'); } // the actions must be JSON
		const out = cmd === 'shot' ? flag('-o') : flag('--shot');
		if (out) { fs.writeFileSync(out, JPG); process.stdout.write(JSON.stringify({ path: out, width: 1920, height: 1080, image_width: 1, image_height: 1 }) + '\n'); }
	}
} else if (cmd === 'exec') {
	const shell = flag('--shell'), script = fs.readFileSync(0, 'utf8'), home = env.FAKE_TUNNEL_HOME;
	if (env.FAKE_TUNNEL_LOG) fs.appendFileSync(env.FAKE_TUNNEL_LOG, JSON.stringify({ argv: ['exec-input'], input: script }) + '\n');
	if (!home) die('fake tunnel: no FAKE_TUNNEL_HOME');
	else if (shell === 'sh') {
		const r = spawnSync('/bin/sh', ['-c', script], { cwd: home, env: { PATH: env.PATH, HOME: home }, encoding: 'utf8' });
		process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || ''); process.exitCode = r.status ?? 1;
	} else if (shell === 'powershell') {
		const b64 = /FromBase64String\('([A-Za-z0-9+/=]*)'\)/.exec(script)?.[1], arg = Buffer.from(b64 || '', 'base64').toString('utf8');
		if (/Remove-Item/.test(script)) { try { if (fs.statSync(arg).size === 0) fs.rmSync(arg); } catch {} }
		else {
			const dl = path.join(home, 'Downloads'); fs.mkdirSync(dl, { recursive: true });
			const ext = path.extname(arg), stem = arg.slice(0, arg.length - ext.length);
			let made = null;
			for (let i = 1; i < 1000 && !made; i++) { const p = path.join(dl, i === 1 ? arg : `${stem} (${i})${ext}`); try { fs.closeSync(fs.openSync(p, 'wx')); made = p; } catch {} }
			if (made) process.stdout.write(made + '\r\n'); else die('too many files with that name');
		}
	} else die(`fake tunnel: shell ${shell}`);
} else if (cmd === 'cp') {
	const [src, dst] = argv.slice(1), i = dst.indexOf(':'), rp = dst.slice(i + 1);
	if (env.FAKE_TUNNEL_CP_FAIL) die(env.FAKE_TUNNEL_CP_FAIL);
	else {
		const target = fs.existsSync(rp) && fs.statSync(rp).isDirectory() ? path.join(rp, path.basename(src)) : rp;
		fs.copyFileSync(src, target + '.tunnel-part'); fs.renameSync(target + '.tunnel-part', target);
		process.stderr.write(`${src} -> ${dst.slice(0, i)}:${target} (${fs.statSync(target).size} bytes, 1ms)\n`);
	}
} else if (cmd === 'shell') {
	process.stdout.write(`fake shell on ${argv[1]}\n`);
} else die(`fake tunnel: unknown command ${cmd}`);
