// This machine's own CPU, RAM and GPU load for the meters at the foot of the sidebar (Ben, 2026-11-17: "put a ram and cpu
// and gpu bar adjacent to the usage. clicking it should open hostmon").
// Read on request only, so nothing polls while no page is open:
// - CPU: a host monitor's figure for this VM when HOSTMON_API answers, so the two always agree (Ben, 2026-11-17: "check that the
//   CPU usage indicator is consistent with the hostmon one"): the hypervisor's view, this VM's qemu process time over the host's
//   threads (the monitor's bar is `cpu_host`; its number column is the same time as % of ONE thread). That counts
//   qemu's own I/O and emulation threads, which the guest's /proc/stat never sees. Without a monitor: /proc/stat inside
//   the machine, busy share since the previous call (iowait counts as idle, like top), against a fresh 250 ms sample when the
//   previous one is older than 10 s, so the first reading after a quiet spell is not an average over it.
// - RAM: /proc/meminfo, MemTotal - MemAvailable.
// - GPU: this VM's VF engine busy (busiest engine) and VRAM from the monitor's feed, see gpuFromHostmon().
import fs from 'node:fs/promises';
import { HOSTMON_API, HOSTMON_VM, HOST_LABEL } from './site.mjs';

const readNum = (s) => s.trim().split(/\s+/).map(Number);

async function cpuSample() {
	const t = await fs.readFile('/proc/stat', 'utf8');
	const v = readNum(t.slice(4, t.indexOf('\n'))); // user nice system idle iowait irq softirq steal
	const idle = (v[3] || 0) + (v[4] || 0), total = v.slice(0, 8).reduce((a, b) => a + (b || 0), 0);
	return { idle, total };
}

async function mem() {
	const t = await fs.readFile('/proc/meminfo', 'utf8');
	const kb = (k) => Number((t.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm')) || [])[1] || 0) * 1024;
	const total = kb('MemTotal'), avail = kb('MemAvailable');
	return { used: total - avail, total };
}

// A VM on an SR-IOV GPU function: its xe driver lists clients and memory in fdinfo but no engine-busy counters (checked
// 2026-11-17: no drm-cycles-*, no freq sysfs, no PMU), so GPU busy can only come from the host's PMU, which the host monitor reads.
// Asking hostmon starts its collectors (they stop 90 s after the last request), so the page asks only while it is visible,
// and HOSTMON_GPU=0 turns this off. A slow or absent hostmon leaves the GPU bar empty; CPU and RAM never wait on it.
const HOSTMON = HOSTMON_API; // empty (the default) = no hostmon: GPU stays empty, CPU and RAM come from this machine
let gpuLast = null, gpuAt = 0, gpuBusy = null, cpuLast = null, wattsLast = null;
async function gpuFromHostmon() {
	if (process.env.HOSTMON_GPU === '0' || !HOSTMON) return null;
	if (Date.now() - gpuAt < 2000) return gpuLast;
	if (!gpuBusy) gpuBusy = (async () => {
		try {
			const r = await fetch(HOSTMON, { signal: AbortSignal.timeout(1500) }); const d = await r.json();
			const vm = d.h?.vms?.find((v) => String(v.id) === HOSTMON_VM), fn = d.h?.gpu?.funcs?.find((f) => f.owner === `vm${HOSTMON_VM}`);
			// the whole host's CPU package (RAPL) and GPU card watts, shown beside the wall power (lib/wallpower.mjs)
			const cw = Number(d.h?.cpu_w), gw = Number(d.h?.gpu?.w_card);
			wattsLast = Number.isFinite(cw) || Number.isFinite(gw) ? { cpu: Number.isFinite(cw) ? Math.round(cw) : null, gpu: Number.isFinite(gw) ? Math.round(gw) : null } : null;
			cpuLast = vm && vm.cpu_host != null ? { host: vm.cpu_host, thread: vm.cpu, cores: vm.cores } : null;
			gpuLast = vm && vm.gpu != null ? { percent: Math.round(vm.gpu), engines: fn?.eng || {}, vram: d.gm?.[HOSTMON_VM]?.used ?? null, quota: fn?.vram || null } : (d.h ? null : { starting: true });
		} catch { gpuLast = null; cpuLast = null; wattsLast = null; }
		gpuAt = Date.now(); gpuBusy = null; return gpuLast;
	})();
	// never hold CPU/RAM back for it: an answer within 300 ms is used, else the previous one
	return Promise.race([gpuBusy, new Promise((r) => setTimeout(() => r(gpuLast), 300))]);
}

let prevCpu = null, prevAt = 0, busy = null;
export async function hostStats() {
	if (busy) return busy;               // pages asking at once share one reading
	busy = (async () => {
		try {
			if (!prevCpu || Date.now() - prevAt > 10_000) { prevCpu = await cpuSample(); await new Promise((r) => setTimeout(r, 250)); }
			const [c, m, gpu] = await Promise.all([cpuSample(), mem(), gpuFromHostmon()]);
			const dt = c.total - prevCpu.total, cpu = dt > 0 ? Math.max(0, Math.min(100, 100 * (1 - (c.idle - prevCpu.idle) / dt))) : 0;
			prevCpu = c; prevAt = Date.now();
			const hm = process.env.HOSTMON_GPU === '0' || Date.now() - gpuAt > 5000 ? null : cpuLast;
			return { host: HOST_LABEL, cpu: Math.round(hm ? hm.host : cpu), cpuFrom: hm ? 'hostmon' : 'guest', cpuGuest: Math.round(cpu),
				cpuThread: hm ? Math.round(hm.thread) : null, ram: { used: m.used, total: m.total, percent: Math.round(100 * m.used / (m.total || 1)) },
				gpu, watts: hm ? wattsLast : null, t: Date.now() };
		} finally { setTimeout(() => { busy = null; }, 0); }
	})();
	return busy;
}
