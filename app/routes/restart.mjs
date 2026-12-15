// A deploy waiting to restart, and "Halt everything and restart now" (Ben, 2026-11-18; restartNow() in lib/chat.mjs).
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json } from '../lib/http.mjs';

export function restartRoutes({ chat, restartSelf }) {
	return [
		['GET', '/api/restart', ({ res }) => json(res, 200, chat.restartInfo())],
		['POST', '/api/restart-now', async ({ res }) => json(res, 200, await chat.restartNow(restartSelf))],
	];
}
