// The agent visualizer's data (lib/viz.mjs, lib/vizhist.mjs) and the sidebar's living marks (lib/pulse.mjs).
// Moved out of server.mjs's route chain, handler bodies unchanged (architecture review, stage 3).
import os from 'node:os';
import { json } from '../lib/http.mjs';
import { vizSnapshot } from '../lib/viz.mjs';
import { Captions } from '../lib/vizcap.mjs';
import { pulseSnapshot } from '../lib/pulse.mjs';

export function vizRoutes({ chat, hostStats, vizLedger, vizHist, ACCOUNTS, DEFAULT_ACCOUNT, accountEnv }) {
	let vizCaps = null; // lib/vizcap.mjs, made on the first /api/viz
	return [
		['GET', '/api/viz/history', async ({ res, url }) => { const since = Math.max(0, Number(url.searchParams.get('since')) || 0), max = Math.max(20, Math.min(900, Number(url.searchParams.get('max')) || 400)); return json(res, 200, await vizHist.query({ since, max })); }],
		['GET', '/api/viz', async ({ res }) => json(res, 200, await vizSnapshot(chat, { hostStats, ledger: vizLedger, captions: (vizCaps ||= new Captions({ envFor: (name) => accountEnv(ACCOUNTS.some((x) => x.name === name) ? name : DEFAULT_ACCOUNT), cwd: os.homedir(), log: (m) => console.log(m) })) }))], // agent visualizer prototype, /viz/ (lib/viz.mjs)
		['GET', '/api/pulse', async ({ res }) => json(res, 200, await pulseSnapshot(chat))], // the sidebar's living marks (lib/pulse.mjs)
	];
}
