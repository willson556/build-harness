// Wall power for the meters at the foot of the sidebar (Ben, 2026-12-10: "add a power meter to the resource bar, by CPU and GPU,
// showing wall power queried from HA"). A smart plug with power monitoring, seen through Home Assistant, measures what the host
// draws at the wall; hostmon's feed adds the CPU package (RAPL) and GPU card estimates beside it (lib/hoststats.mjs).
// - Off unless WALL_POWER_URL, WALL_POWER_ENTITY and WALL_POWER_TOKEN_FILE are all set (lib/config.mjs wallPowerConfig): then
//   snapshot() is undefined and the page draws nothing.
// - A timer reads GET <url>/api/states/<entity> every pollMs (2.5 s timeout, one read at a time). The token is read from its file
//   (again after a 401, so a new token needs no restart) and only ever goes into the Authorization header: never logged, never
//   in snapshot(). A failed read keeps the last good value; its age then decides "stale".
// - History: one point per new report (HA's last_reported, else last_updated), kept 24 h in DATA_DIR/wall-power.json (async
//   write, temp file renamed into place, at most once a minute), so the sparkline and the day's average survive a restart.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { wallPowerConfig } from './config.mjs';
import { HttpError } from './http.mjs';

const KEEP_MS = 24 * 3600_000, SPARK_MS = 30 * 60_000, SAVE_MS = 60_000, VERSION = 1;

// a HA state object -> watts, or null when the sensor is unavailable/unknown or not a power unit
export function wattsOf(st) {
	const v = Number(st?.state);
	if (!st || st.state === '' || !Number.isFinite(v)) return null;
	const u = String(st.attributes?.unit_of_measurement || 'W');
	return u === 'kW' ? v * 1000 : u === 'W' ? v : u === 'mW' ? v / 1000 : null;
}

// time-weighted mean of points [t, w] over [from, to]: each value holds until the next point, at most maxHold (a gap in the
// reports, say HA or the plug offline for hours, then counts as unknown rather than as the last value)
export function meanWatts(points, from, to, maxHold = Infinity) {
	let sum = 0, span = 0;
	for (let i = 0; i < points.length; i++) {
		const a = Math.max(from, points[i][0]), b = Math.min(to, i + 1 < points.length ? points[i + 1][0] : to, points[i][0] + maxHold);
		if (b > a) { sum += points[i][1] * (b - a); span += b - a; }
	}
	return span > 0 ? sum / span : null;
}

export function createWallPower({ cfg, dataDir, fetchImpl = fetch, now = Date.now, log = console.log } = {}) {
	const on = Boolean(cfg?.url && cfg?.entity && cfg?.tokenFile);
	const file = dataDir ? path.join(dataDir, 'wall-power.json') : '';
	let token = null, timer = null, busy = null, loaded = false, savedAt = 0, saving = Promise.resolve();
	// last: the newest reading HA gave; ok: when HA last answered; error: the newest failure (cleared by a good read)
	const S = { last: null, ok: 0, error: null, name: null, points: [] };

	async function readToken() {
		try { token = (await fs.readFile(cfg.tokenFile, 'utf8')).trim() || null; } catch { token = null; }
		return token;
	}
	async function load() {
		if (loaded || !file) { loaded = true; return; }
		loaded = true;
		try {
			const d = JSON.parse(await fs.readFile(file, 'utf8'));
			if (d?.v === VERSION && d.entity === cfg.entity && Array.isArray(d.points)) S.points = d.points.filter((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));
		} catch { /* none yet */ }
	}
	function save() {
		if (!file || now() - savedAt < SAVE_MS) return;
		savedAt = now();
		const body = JSON.stringify({ v: VERSION, entity: cfg.entity, points: S.points });
		saving = saving.then(async () => { const tmp = file + '.tmp'; await fs.writeFile(tmp, body, { mode: 0o600 }); await fs.rename(tmp, file); })
			.catch((e) => log(`wall power: history not saved: ${e.message}`));
	}
	function record(t, w) {
		const p = S.points, last = p[p.length - 1];
		if (last && t <= last[0]) return; // the same report read again
		p.push([t, Math.round(w * 10) / 10]);
		const cut = now() - KEEP_MS; let i = 0; while (i < p.length - 1 && p[i][0] < cut) i++; if (i) p.splice(0, i);
		save();
	}

	async function poll() {
		if (busy) return busy;
		busy = (async () => {
			await load();
			if (!token && !(await readToken())) { S.error = 'no token'; return; }
			const get = () => fetchImpl(`${cfg.url}/api/states/${cfg.entity}`, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(cfg.timeoutMs || 2500) });
			try {
				let r = await get();
				if (r.status === 401 && (await readToken())) r = await get(); // the token was replaced
				if (r.status === 404) { S.error = 'entity not found'; return; }
				if (!r.ok) { S.error = `HA answered ${r.status}`; return; }
				const st = await r.json(), w = wattsOf(st);
				S.ok = now(); S.error = null; S.name = st.attributes?.friendly_name || null;
				const at = Date.parse(st.last_reported || st.last_updated || '') || now();
				S.last = { w, at, state: w == null ? String(st.state ?? '') : null };
				if (w != null) record(at, w);
			} catch (e) { S.error = e?.name === 'TimeoutError' ? 'HA did not answer' : 'HA unreachable'; }
		})().finally(() => { busy = null; });
		return busy;
	}

	return {
		on,
		start() { if (!on || timer) return; poll(); timer = setInterval(poll, cfg.pollMs); timer.unref?.(); },
		stop() { clearInterval(timer); timer = null; },
		poll,
		// what /api/host sends: undefined = not configured; null = configured, no reading yet (the page hides both)
		snapshot() {
			if (!on) return undefined;
			if (!S.last) return null;
			const t = now(), age = Math.max(0, t - S.last.at); // HA's clock a little ahead of ours is not a report from the future
			// the window's points, plus the one before it (the value the window starts with), so a slow reporter still draws a line
			const k = S.points.findIndex((p) => p[0] >= t - SPARK_MS), spark = S.points.slice(k < 0 ? Math.max(0, S.points.length - 1) : Math.max(0, k - 1));
			const avg = meanWatts(S.points, t - KEEP_MS, t, cfg.staleMs);
			return { w: S.last.w, state: S.last.state, at: S.last.at, age: Math.round(age / 1000), stale: age > cfg.staleMs || (S.error != null && t - S.ok > cfg.staleMs),
				error: S.error, entity: cfg.entity, name: S.name, spark, avg24: avg == null ? null : Math.round(avg * 10) / 10,
				span: S.points.length ? Math.round((t - Math.max(S.points[0][0], t - KEEP_MS)) / 60_000) : 0 }; // minutes the average covers
		},
		get state() { return S; },
	};
}

// server.mjs: the live poller (nothing runs when WALL_POWER_* are not set)
export function startWallPower(dataDir) { const wp = createWallPower({ cfg: wallPowerConfig(), dataDir }); wp.start(); return wp; }

// PUT /api/prefs { powerRate }: the electricity price per kWh for the cost per day (Ben, 2026-12-10); 0 = none
export function powerRatePut(P, b, ev) {
	if (b.powerRate == null) return;
	if (typeof b.powerRate !== 'number' || !Number.isFinite(b.powerRate) || b.powerRate < 0 || b.powerRate > 10) throw new HttpError(400, 'powerRate is 0 to 10 per kWh');
	P.powerRate = ev.powerRate = Math.round(b.powerRate * 10000) / 10000;
}
