// A push from a tool that runs without the server (build-job exec, jobs-parity): hand it to the running build over the control socket
// (POST /api/jobs/push), which sends it through the notification router like every other push. build down = nothing sent and a
// rejection, so the caller can log it (build-job) or retry next run (jobs-parity). There is no other way out: no ntfy, no CLI.
import { api } from './build-mcp.mjs';
import { CTL_SOCKET } from '../lib/config.mjs';

export async function serverPush(args, { sock = CTL_SOCKET, failed = false } = {}) {
	if (!sock) throw new Error('no control socket (BUILD_CTL_SOCKET / XDG_RUNTIME_DIR)');
	const r = await api('POST', '/api/jobs/push', { args, failed }, sock, 15_000);
	return r;
}
