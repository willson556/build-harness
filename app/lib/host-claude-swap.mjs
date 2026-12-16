// Linux host mode: the claude the host runner starts follows the image on every update (docs/features/packaging.md "Claude Code version";
// plan docs/research/2026-12-15-claude-version-currency.md step 5). install.sh pins it at <install>/runner/bin/claude (install-runner.sh
// --bin-dir); the updater (app/updater/updater.mjs), once the new app is up, copies the new image's claude there as a temp file and a rename
// (a running claude keeps its old inode), keeps the old one in the update's backup folder and puts it back on a rollback. The Windows side is
// never written: its claude.exe updates itself (lib/claude-version.mjs warns when it is older). An install whose runner still runs a copy
// elsewhere (made before 2026-12-16) is skipped until install.sh runs again. The I/O that needs Docker is passed in, so tests need none.
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const HOST_BIN = 'runner/bin/claude';
const exists = (p) => fs.access(p).then(() => true, () => false);

// copyOut(dst): writes the new image's claude to dst; versionOf(file): its `--version` line (throws when it does not run); expect: the new
// app's own `claude --version` line; own(p): chown to the install's user. -> { replaced, from, to } | { skipped }. Throws when the copy or its
// check fails (the update then rolls back); the live binary is untouched until the final rename.
export async function swapHostClaude({ mount, backup, copyOut, versionOf, expect, own = async () => {} }) {
	const dst = path.join(mount, HOST_BIN);
	if (!(await exists(dst))) return { skipped: `no ${HOST_BIN} in the install folder (run install.sh once to move the runner's claude there)` };
	const tmp = `${dst}.new`;
	try {
		const bak = path.join(backup, HOST_BIN);
		await fs.mkdir(path.dirname(bak), { recursive: true }); await fs.copyFile(dst, bak);
		const from = await versionOf(dst).catch(() => null);
		await fs.rm(tmp, { force: true });
		await copyOut(tmp);
		await fs.chmod(tmp, 0o755); await own(tmp);
		const to = await versionOf(tmp);
		if (expect && to !== expect) throw new Error(`the copied claude says ${to}, the new app's says ${expect}`);
		await fs.rename(tmp, dst);
		return { replaced: true, from, to };
	} catch (e) { await fs.rm(tmp, { force: true }).catch(() => {}); throw new Error(`could not put the new claude on the host: ${e.message}`); }
}

// the rollback: the binary from the backup, back in place the same way (temp file + rename). -> true when one was put back
export async function restoreHostClaude({ mount, backup, own = async () => {} }) {
	const bak = path.join(backup, HOST_BIN), dst = path.join(mount, HOST_BIN), tmp = `${dst}.old`;
	if (!(await exists(bak))) return false;
	await fs.copyFile(bak, tmp); await fs.chmod(tmp, 0o755); await own(tmp); await fs.rename(tmp, dst);
	return true;
}
