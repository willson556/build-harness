// The Markdown canvas's three-way merge (js/canvas.js merge()): Ben's unsaved text ("mine"), an outside change such as Claude's edit
// ("theirs") and the text both started from ("base"), as lists of Markdown blocks (each block's text with the blank lines after it).
// Pure, no imports: test/canvas.test.mjs runs it in Node.
// diff3 by hunks: each side's changes against the base (from a longest common subsequence of block texts, compared without their
// trailing whitespace, since appending after the last block changes that block's trailing blank lines, not the block) are hunks over
// base ranges. Hunks of the two sides that overlap (or insert at the same place) form one region: taken from the side that changed it,
// once when both made the same change, else both, Ben's first, with a blank line between (a conflict, said so). Hunks that only touch
// go through side by side. Blocks outside every hunk come through byte for byte, spacing from the side that changed it.
// Too big to compare (LCS table over MAX cells): null, and the caller keeps Ben's text and backs up the other.
const MAX = 4_000_000;
export const key = (s) => s.replace(/\s+$/, '');
// a index -> index of the same item in b, or -1 (a longest common subsequence)
export function lcsMap(a, b) {
	const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
	const map = new Array(n).fill(-1);
	for (let i = 0, j = 0; i < n && j < m;) { if (a[i] === b[j]) { map[i] = j; i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++; }
	return map;
}
// the hunks that turn a into b: [{s, e, bs, be}] = base items [s, e) became b's [bs, be)
function hunks(map, n, m) {
	const out = []; let i = 0, j = 0;
	while (i < n || j < m) {
		if (i < n && map[i] === j) { i++; j++; continue; }
		const s = i, bs = j;
		while (i < n && map[i] < 0) i++;
		const be = i < n ? map[i] : m;
		out.push({ s, e: i, bs, be }); j = be;
	}
	return out;
}
// does hunk h collide with base range [s, e)? Overlap, the same start, or an insertion strictly inside the other
// (an insert right before or after the other side's edit does not collide: it goes in beside it)
const collides = (h, s, e) => (h.s < e && s < h.e) || (h.s === h.e && s === e && h.s === s) || (h.s === h.e && s < h.s && h.s < e) || (s === e && h.s < s && s < h.e);
// A base, B mine, C theirs: arrays of block texts -> {text, conflict}, or null when too big to compare
export function merge3(A, B, C) {
	const [a, b, c] = [A, B, C].map((x) => x.map(key));
	let p = 0; while (p < a.length && p < b.length && p < c.length && a[p] === b[p] && a[p] === c[p]) p++; // common ends: cheap, small tables
	let q = 0; while (q < a.length - p && q < b.length - p && q < c.length - p && a[a.length - 1 - q] === b[b.length - 1 - q] && a[a.length - 1 - q] === c[c.length - 1 - q]) q++;
	const am = a.slice(p, a.length - q), bm = b.slice(p, b.length - q), cm = c.slice(p, c.length - q);
	if (am.length * Math.max(bm.length, cm.length, 1) > MAX) return null;
	const mb = lcsMap(am, bm), mc = lcsMap(am, cm);
	// base item i (in the middle part) that both sides kept: its text with the spacing of whoever changed it
	const at3 = (X, k) => ({ t: X[k], last: k === X.length - 1 }); // a block and whether it ended its own text
	const keepMid = (i) => { const k = p + mc[i]; return C[k] !== A[p + i] ? at3(C, k) : at3(B, p + mb[i]); };
	const keepEnd = (i) => { const k = c.length - (a.length - i); return C[k] !== A[i] ? at3(C, k) : at3(B, b.length - (a.length - i)); }; // i in the common tail
	const out = A.slice(0, p).map((o, i) => (C[i] !== o ? at3(C, i) : at3(B, i)));
	const hs = [...hunks(mb, am.length, bm.length).map((h) => ({ ...h, side: 'b' })), ...hunks(mc, am.length, cm.length).map((h) => ({ ...h, side: 'c' }))].sort((x, y) => x.s - y.s || x.e - y.e);
	const regions = [];
	for (const h of hs) { const r = regions.at(-1); if (r && collides(h, r.s, r.e)) { r.e = Math.max(r.e, h.e); r.hs.push(h); } else regions.push({ s: h.s, e: h.e, hs: [h] }); }
	// one side's version of region r: its hunks there, and its own copy of the base items it kept
	const version = (r, side) => {
		const X = side === 'b' ? B : C, map = side === 'b' ? mb : mc, res = []; let i = r.s;
		for (const h of r.hs.filter((x) => x.side === side)) { for (; i < h.s; i++) res.push(at3(X, p + map[i])); for (let k = p + h.bs; k < p + h.be; k++) res.push(at3(X, k)); i = Math.max(i, h.e); }
		for (; i < r.e; i++) res.push(at3(X, p + map[i]));
		return res;
	};
	let conflict = false, at = 0;
	for (const r of regions) {
		for (; at < r.s; at++) out.push(keepMid(at));
		const hasB = r.hs.some((h) => h.side === 'b'), hasC = r.hs.some((h) => h.side === 'c');
		const vb = hasB ? version(r, 'b') : [], vc = hasC ? version(r, 'c') : [];
		if (!hasC) out.push(...vb);
		else if (!hasB || vb.map((x) => key(x.t)).join('\0') === vc.map((x) => key(x.t)).join('\0')) out.push(...vc); // only theirs, or the same change on both sides
		else { conflict = true; if (vb.length) vb[vb.length - 1] = { ...vb[vb.length - 1], last: true }; out.push(...vb, ...vc); } // both, his first, apart (the join below puts a blank line between)
		at = Math.max(at, r.e);
	}
	for (; at < am.length; at++) out.push(keepMid(at));
	for (let i = a.length - q; i < a.length; i++) out.push(keepEnd(i));
	// a block that ended its own text (or the first side of a conflict) and is now followed by another gets a blank line after it;
	// every other block keeps its own spacing ("# H\ntext" stays tight)
	const text = out.map((x, k) => (k < out.length - 1 && x.last && !x.t.endsWith('\n\n') ? x.t.replace(/\n*$/, '\n\n') : x.t)).join('');
	return { text, conflict };
}
