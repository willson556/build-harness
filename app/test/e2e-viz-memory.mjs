// node test/e2e-viz-memory.mjs <base> — the visualizer's heap stays flat while it redraws (memory audit, 2026-12-11).
// Each render kept the last render's tool list on its slot (`sl.toolsPrev`), so every feed stayed reachable: the page grew
// ~19 MB a minute on real data until Safari reloaded build. Runs /viz/?bg=1 on the instance's REAL feed for a while and checks the
// heap after a forced GC grows by less than LIMIT_MB between two late samples (master grew ~13 MB). Only meaningful on an instance
// whose accounts have chats (the default throwaway one): an empty feed passes either way, so the run says how big the feed was.
// ?demo is loaded too, for page errors only: its feed is too small to show a leak. Costs nothing, writes nothing.
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const LIMIT_MB = 5, WARM = 15_000, SPAN = 45_000;
const browser = await launch();
for (const q of ['bg=1', 'bg=1&demo']) {
	const c = await ctx(browser, 'phone'); const p = await c.newPage(); const cdp = await c.newCDPSession(p); await cdp.send('Performance.enable');
	const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	const heap = async () => { for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage'); const m = (await cdp.send('Performance.getMetrics')).metrics.find((x) => x.name === 'JSHeapUsedSize'); return m.value / 1048576; };
	await p.goto(`${BASE}/viz/?${q}`); await sleep(WARM); const a = await heap(); await sleep(SPAN); const b = await heap();
	if (!q.includes('demo')) { const feed = await (await fetch(`${BASE}/api/viz`)).text(); check(`/viz/?${q}: heap stays flat while it redraws`, b - a < LIMIT_MB, `${a.toFixed(1)} MB after ${WARM / 1000} s, ${b.toFixed(1)} MB ${SPAN / 1000} s later; feed ${Math.round(feed.length / 1024)} KB${feed.length < 100_000 ? ' (small: this run cannot show a leak)' : ''}`); }
	check(`/viz/?${q}: no page errors`, !errs.length, errs.slice(0, 2).join(' | '));
	await c.close();
}
await browser.close(); summary();
