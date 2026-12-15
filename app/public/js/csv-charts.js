/* The CSV table's column summaries and quick column chart (Ben, 2026-12-10: picked "Column summaries", "Quick column chart" and
   "Rainbow Source view" from the VS Code data tools offered, "make these switchable"). js/csv-view.js draws them from the worker's
   column stats (js/csv-worker.js colStats); nothing here reads a file or runs at load. Values are text nodes only.
   - summaryCell(s): the strip under a header: a mini histogram (a column of numbers) or the most common value's share (text),
     and one line: the range, or how many distinct values; the empty share when there are empty cells.
   - chartPanel(s): the quick chart in the bar under the table: a histogram (one hue, the accent: a magnitude, so one series and no
     legend; bars 2 px apart with 4 px rounded tops on the baseline; the range under it) with a readout line that names the bar
     under the pointer or finger (press and drag scrubs) or the focused one (← →), else the column's totals; for text, its most
     common values as labelled bars with their counts.
   (The Source view's rainbow is rainbowHtml in js/csv-parse.js.) */
import { h } from '/js/core.js';

const NS = 'http://www.w3.org/2000/svg';
const S = (tag, a = {}) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); return e; };
const fmt = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 2 });
const short = (n) => { try { return Number(n).toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 }); } catch { return fmt(n); } };
const pct = (a, b) => (b ? `${a / b >= 0.995 || a / b < 0.005 ? Math.round((a / b) * 100) : ((a / b) * 100).toFixed(a / b < 0.1 ? 1 : 0)}%` : '0%');
const distinctOf = (s) => `${fmt(s.distinct)}${s.distinctOver ? '+' : ''} distinct`;
// a bar with a rounded top, standing on the baseline
function bar(x, w, y, base) { const r = Math.min(4, w / 2, base - y); return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z`; }
function bars(bins, W, H, gap) {
	const max = Math.max(1, ...bins), n = bins.length, bw = Math.max(1, (W - gap * (n - 1)) / n);
	return bins.map((v, i) => { const x = i * (bw + gap), y = v ? Math.min(H - 1, H - (v / max) * H) : H; return { x, w: bw, y, d: v ? bar(x, bw, y, H) : '' }; });
}

export function summaryCell(s) {
	if (!s) return [h('span', { class: 'csvsl wait' }, '…')];
	const empty = s.empty ? ` · ${pct(s.empty, s.rows)} empty` : '';
	if (s.num && s.bins) {
		const W = 100, H = 18, svg = S('svg', { class: 'csvmini', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
		for (const b of bars(s.bins, W, H, s.bins.length > 12 ? 1 : 2)) if (b.d) svg.append(S('path', { d: b.d }));
		return [svg, h('span', { class: 'csvsl' }, `${short(s.min)} – ${short(s.max)}${empty}`)];
	}
	const top = s.top?.[0];
	const share = h('span', { class: 'csvshare', 'aria-hidden': 'true' }, h('i', { style: `width:${top && s.filled ? Math.max(2, Math.round((top[1] / s.filled) * 100)) : 0}%` }));
	return [share, h('span', { class: 'csvsl' }, s.filled ? `${distinctOf(s)}${empty}` : 'all empty')];
}
export const summaryTitle = (s, name) => (!s ? name : s.num && s.bins ? `${name}: ${fmt(s.nums)} numbers, ${fmt(s.min)} to ${fmt(s.max)}, mean ${fmt(s.mean)}; ${fmt(s.empty)} empty` : `${name}: ${distinctOf(s)}${s.top?.[0] ? `, most often “${s.top[0][0].slice(0, 60)}” (${fmt(s.top[0][1])})` : ''}; ${fmt(s.empty)} empty`);

export function chartPanel(s, { width = 320 } = {}) {
	const totals = `${fmt(s.rows)} rows · ${fmt(s.empty)} empty · ${distinctOf(s)}`;
	if (s.num && s.bins) {
		const W = Math.max(160, Math.round(width)), H = 96, n = s.bins.length, step = (s.max - s.min) / n;
		const read = h('div', { class: 'csvread', 'aria-live': 'polite' }), base = `${totals} · mean ${fmt(s.mean)}`;
		const svg = S('svg', { class: 'csvhist', width: W, height: H + 2, viewBox: `0 0 ${W} ${H + 2}`, tabindex: '0', role: 'img', 'aria-label': `Histogram, ${fmt(s.min)} to ${fmt(s.max)}` });
		const bs = bars(s.bins, W, H, n > 1 ? 2 : 0), paths = bs.map((b) => S('path', { d: b.d || `M${b.x},${H}h${b.w}`, class: b.d ? '' : 'zero' }));
		svg.append(S('line', { x1: 0, x2: W, y1: H + 0.5, y2: H + 0.5, class: 'csvbase' }), ...paths);
		let on = -1;
		const show = (i) => {
			if (on >= 0) paths[on].classList.remove('on'); on = i;
			if (i < 0) { read.textContent = base; return; }
			paths[i].classList.add('on');
			const lo = s.min + i * step, hi = n === 1 ? s.max : s.min + (i + 1) * step;
			read.textContent = `${fmt(lo)} – ${fmt(hi)}: ${fmt(s.bins[i])} row${s.bins[i] === 1 ? '' : 's'} (${pct(s.bins[i], s.nums)})`;
		};
		const at = (e) => { const r = svg.getBoundingClientRect(); return Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n))); };
		svg.addEventListener('pointermove', (e) => show(at(e)));
		svg.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') svg.setPointerCapture(e.pointerId); show(at(e)); });
		svg.addEventListener('pointerleave', () => { if (document.activeElement !== svg) show(-1); });
		svg.addEventListener('blur', () => show(-1));
		svg.addEventListener('keydown', (e) => { const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0; if (!d) return; e.preventDefault(); e.stopPropagation(); show(Math.max(0, Math.min(n - 1, (on < 0 ? (d > 0 ? -1 : n) : on) + d))); });
		show(-1);
		return h('div', { class: 'csvchart' }, read, svg, h('div', { class: 'csvaxis' }, h('span', null, short(s.min)), h('span', null, short((s.min + s.max) / 2)), h('span', null, short(s.max))));
	}
	const max = Math.max(1, ...(s.top || []).map((t) => t[1]));
	return h('div', { class: 'csvchart' }, h('div', { class: 'csvread' }, totals),
		h('div', { class: 'csvtop', role: 'list' }, (s.top || []).map(([v, c]) => h('div', { class: 'csvtoprow', role: 'listitem', title: `${v}: ${fmt(c)} (${pct(c, s.filled)})` },
			h('span', { class: 'csvtopv' }, v), h('span', { class: 'csvtopb' }, h('i', { style: `width:${Math.max(1, Math.round((c / max) * 100))}%` })), h('span', { class: 'csvtopn' }, `${fmt(c)} · ${pct(c, s.filled)}`)))));
}
