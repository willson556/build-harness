// The event-loop probe, run as its OWN process (fork of run.mjs): GET /healthz every 10 ms on one keep-alive socket and keep every
// round trip as [start, end] in epoch ms. A server whose loop is blocked answers late, so the longest round trip overlapping a window
// is the stall a user would feel. A probe sharing a loop with the callers measures itself (perf 2026-11-28 lesson).
// Parent -> child: { q, a, b } asks for the longest round trip overlapping [a, b] (epoch ms); { stop: true } ends it.
// A question waits until the round trip that was in flight at b has ended: a stall at the END of the window (the usual regression: a
// sync stringify or compress of a bigger answer) holds that round trip, and it is counted at its full length, not left out.
// The child ends when the parent goes away ('disconnect'), so a killed run.mjs leaves no probe polling a port.
import http from 'node:http';
const base = new URL(process.argv[2]);
const epoch = () => performance.timeOrigin + performance.now();
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
const samples = []; let on = true, inflight = null;   // inflight: epoch start of the round trip running now
const once = () => new Promise((resolve) => {
	const t0 = epoch(); inflight = t0;
	const done = () => { inflight = null; samples.push([t0, epoch()]); resolve(); };
	const req = http.get({ host: base.hostname, port: base.port, path: '/healthz', agent, timeout: 10000 }, (res) => { res.resume(); res.on('end', done); });
	req.on('timeout', () => req.destroy()); req.on('error', done);
});
const loop = (async () => { while (on) { await once(); await new Promise((r) => setTimeout(r, 10)); } })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quit = async () => { on = false; await loop; agent.destroy(); if (process.connected) process.disconnect(); };   // nothing is left open: the process ends by itself
process.on('disconnect', () => { on = false; agent.destroy(); });
process.on('message', async (m) => {
	if (m.stop) { await quit(); return; }
	for (let k = 0; k < 1000 && inflight != null && inflight < m.b; k++) await sleep(5);   // a round trip begun before the window's end is still out: wait for it (at most ~5 s)
	let max = 0, n = 0; for (const [a, b] of samples) if (a < m.b && b > m.a) { n++; if (b - a > max) max = b - a; }
	process.send({ q: m.q, max, n });
});
process.send({ ready: true });
