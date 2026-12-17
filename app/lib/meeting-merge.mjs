// One person cut in two by the regroup's clustering (lib/meeting.mjs #regroup, TUNE.MERGE_T; docs/features/meeting.md "One person, one speaker").
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const unit = (v) => { const n = Math.sqrt(dot(v, v)) || 1; return v.map((x) => x / n); };

// join clustering groups whose average fingerprints are at least `t` alike, most alike first (labels: one group per fingerprint).
// owner[i]: the speaker he named that fingerprint's line is under (else null); a group's owner is its most common one, and two
// groups owned by different named speakers are never joined (he said they are two people; 2026-12-17 review).
export function mergeAlike(labels, embs, t, owner = []) {
	const out = [...labels];
	for (;;) {
		const sum = new Map(), own = new Map();
		out.forEach((g, i) => {
			const v = sum.get(g) || new Array(embs[i].length).fill(0); for (let j = 0; j < v.length; j++) v[j] += embs[i][j]; sum.set(g, v);
			if (owner[i] != null) { const o = own.get(g) || new Map(); o.set(owner[i], (o.get(owner[i]) || 0) + 1); own.set(g, o); }
		});
		const ks = [...sum.keys()], c = ks.map((k) => unit(sum.get(k)));
		const top = new Map([...own].map(([g, o]) => [g, [...o].sort((a, b) => b[1] - a[1])[0][0]]));
		const apart = (a, b) => top.has(a) && top.has(b) && top.get(a) !== top.get(b);
		let best = null, b = t;
		for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) { const x = dot(c[i], c[j]); if (x >= b && !apart(ks[i], ks[j])) { b = x; best = [ks[i], ks[j]]; } }
		if (!best) return out;
		for (let i = 0; i < out.length; i++) if (out[i] === best[1]) out[i] = best[0];
	}
}
