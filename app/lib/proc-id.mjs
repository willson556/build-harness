// Is this saved pid still OUR process? (lib/desktop-drivers.mjs, lib/remoteconnect.mjs; the Docker image's process-group start path)
// A record outlives a server restart in the same container, and pids are reused: a stale socket plus a reused pid must never make a
// desktop look alive, and a stop must never signal somebody else's process group. Linux /proc only, read async; without /proc the
// answer is "cannot tell" and callers fall back to the plain kill -0 they had.
import { promises as fs } from 'node:fs';

const stat = async (pid) => {
	const t = await fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
	if (t == null) return null;
	const f = t.slice(t.lastIndexOf(')') + 2).split(' '); // after "pid (comm) ": state is field 3
	return { pgrp: Number(f[2]), start: f[19] };      // fields 5 (pgrp) and 22 (start time, in clock ticks since boot)
};
export const hasProc = () => fs.access('/proc/self/stat').then(() => true, () => false);
export const procStart = async (pid) => (Number.isInteger(pid) && pid > 1 ? (await stat(pid))?.start || null : null);
export const procGroup = async (pid) => (Number.isInteger(pid) && pid > 1 ? (await stat(pid))?.pgrp || null : null);
// pid is a real pid (> 1), and its command line holds `needle` (desktop-run.sh is a shell running that script, for its whole life)
export async function pidRuns(pid, needle) {
	if (!Number.isInteger(pid) || pid <= 1) return false;
	if (!(await hasProc())) return true;
	const c = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => null);
	return c != null && c.split('\0').some((a) => a.includes(needle));
}
// pid is the process that was started with this start time (an exec changes the command line, never the start time)
export async function pidStarted(pid, start) {
	if (!Number.isInteger(pid) || pid <= 1) return false;
	if (!(await hasProc())) return true;
	return Boolean(start) && (await procStart(pid)) === start;
}
