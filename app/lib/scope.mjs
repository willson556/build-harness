// Each chat's claude runs in its own systemd scope (Ben, 2026-11-17: "chat jobs should not count towards build's cap").
// Before this, every claude build started, and everything those chats ran (trainers, audio jobs), sat in build.service's
// cgroup under its MemoryHigh. One 2.5 GB job from a chat pushed it over, and the kernel then throttled the server and
// every other chat (memory PSI ~78 % full), which looked like network trouble.
//
// Now: `systemd-run --user --scope` execs claude in place (same pid, same pipes) inside build-chats.slice, which has no
// cap of its own. build.service's ExecStopPost stops that slice, so a restart still ends every chat the old server
// owned (two claudes writing one transcript orphan messages; see chat.mjs `exited`).
// CHAT_SCOPE=0 in the unit turns this off (claude is then spawned the SDK's own way, inside build's cgroup).
// Host mode (CLAUDE_RUNNER set, lib/runner.mjs): claude starts on the host through the runner, which makes the same
// scope there when systemd-run --user works on the host (CHAT_SCOPE is not consulted: it describes the container).
// CHAT_SLICE: the slice (tests use their own).
import { spawn, spawnSync } from 'node:child_process';
import { runnerOn, runnerSpawner } from './runner.mjs';

import { CHAT_SLICE } from './config.mjs';
export { CHAT_SLICE };
export { runnerSpawner, claudeExec } from './runner.mjs'; // chats' other claude calls, host mode or not (lib/chat.mjs)
let usable = null;
function scopeUsable() {
	if (usable === null) usable = process.env.CHAT_SCOPE !== '0' && spawnSync('systemd-run', ['--version'], { stdio: 'ignore' }).status === 0;
	return usable;
}

// The same scope for a command a chat's run_script starts (tools.bash): { command, args } to spawn instead of `command args`, or null when
// scopes are off or unusable. systemd-run execs in place, so the pid is the command's own and a process-group kill still reaches it.
// It needs the user manager's bus, so XDG_RUNTIME_DIR comes along when the given env lacks it. (architecture review, 2026-11-25)
// `prefix` names the unit (build-script by default), `props` are systemd properties for it (e.g. ['MemoryMax=1536M'] for the office converter).
export function scopeArgv(label, command, args, env = process.env, { prefix = 'build-script', props = [] } = {}) {
	if (!scopeUsable()) return null;
	const unit = `${prefix}-${String(label).replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
	const bus = {}; for (const k of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) if (!env[k] && process.env[k]) bus[k] = process.env[k];
	return { command: 'systemd-run', args: ['--user', '--scope', '--quiet', '--collect', `--slice=${CHAT_SLICE}`, `--unit=${unit}`, ...props.map((p) => `--property=${p}`), '--', command, ...args], env: Object.keys(bus).length ? { ...env, ...bus } : env };
}

// For options.spawnClaudeCodeProcess. Mirrors the SDK's spawnLocalProcess (stdio pipes, forwarded signal).
// host: false = this chat runs in the container even in host mode (the Concierge; lib/host-chat.mjs). hostCwd: see runnerSpawner.
export function chatSpawner(label, { host = true, hostCwd } = {}) {
	if (runnerOn() && host) return runnerSpawner({ slice: CHAT_SLICE, unit: unitName(label) }, { hostCwd });
	if (!scopeUsable()) return undefined;
	const unit = unitName(label);
	return ({ command, args, cwd, env, signal }) =>
		spawn('systemd-run', ['--user', '--scope', '--quiet', '--collect', `--slice=${CHAT_SLICE}`, `--unit=${unit}`, '--', command, ...args], {
			cwd, env, signal, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
		});
}
const unitName = (label) => `build-chat-${String(label).replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}-${Date.now().toString(36)}`;
