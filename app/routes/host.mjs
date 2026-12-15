// The box's own load, for the sidebar (lib/hoststats.mjs). Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json } from '../lib/http.mjs';
import { HOSTMON_URL, siteInfo } from '../lib/site.mjs';

export function hostRoutes({ hostStats, wallPower, prefsLoad }) {
	return [
		['GET', '/api/host', async ({ res }) => {
			const d = await hostStats(), p = wallPower?.snapshot();
			// wall power (lib/wallpower.mjs): left out when not configured or not read yet, so the page draws nothing; the CPU and GPU
			// estimates are hostmon's whole-host figures; the rate is the saved electricity price (prefs powerRate)
			const power = p ? { ...p, cpuW: d.watts?.cpu ?? null, gpuW: d.watts?.gpu ?? null, rate: prefsLoad ? (await prefsLoad()).powerRate || null : null } : undefined;
			return json(res, 200, { ...d, power, hostmon: HOSTMON_URL || null });
		}],
		// what differs per install (name, machine label, origin, optional links); the page reads it once at start
		['GET', '/api/site', ({ res }) => json(res, 200, siteInfo())],
	];
}
