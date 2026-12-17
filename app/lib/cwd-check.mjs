// A chat whose folder was renamed or deleted cannot start: claude fails to spawn there and the Agent SDK then blames the binary
// ("native binary ... exists but failed to launch ... libc"), which sent Ben looking at the wrong thing (2026-12-16). ChatManager.wake
// calls this before starting a process, so the user reads what is wrong and how to fix it (409; the message is not sent).
import { promises as fsp } from 'node:fs';

export async function assertCwd(cwd) {
	const ok = await fsp.stat(cwd).then((s) => s.isDirectory(), () => false);
	if (!ok) throw Object.assign(new Error(`This chat's folder ${cwd} no longer exists. Move the chat to another project (chat settings, Move), or make that folder again.`), { status: 409, code: 'NO_CWD' });
}
