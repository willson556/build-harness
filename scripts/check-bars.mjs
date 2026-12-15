// Bent bars (design guide §9 "Current-item bar"; Ben, 2026-12-10: "how did we miss this before?" -> "add the check"):
// a coloured bar drawn as a thick left border (border-left >= 2px) or a left inset box-shadow (inset Npx 0, N >= 2) on
// an element with a rounded top-left or bottom-left corner bends into a bracket. The standard is a straight ::before
// bar (--bar-w, inset from top and bottom). This flags every rule that gives such a bar to an element that is rounded
// on its left, either in the same rule or by any rule for the same element (matched by the first class of the
// selector's last part, e.g. `.notice.k-failed` -> notice, `.srow-wrap.armed .srow` -> srow).
// A deliberate exception says so on the rule's line: /* bar-ok: <why> */.
// node scripts/check-bars.mjs [files...]   (default: app/public/*.css and app/public/*/*.css); exit 1 on a finding.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..', 'app', 'public');
const files = process.argv.slice(2).length ? process.argv.slice(2) : [
	...readdirSync(ROOT).filter((f) => f.endsWith('.css')).map((f) => path.join(ROOT, f)),
	...readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory() && !['vendor', 'fonts', 'node_modules'].includes(d.name))
		.flatMap((d) => readdirSync(path.join(ROOT, d.name)).filter((f) => f.endsWith('.css')).map((f) => path.join(ROOT, d.name, f))),
].filter(existsSync);

// split at top-level commas (not inside :is(a, b) or :not(...))
function splitTop(s) { const out = []; let depth = 0, cur = ''; for (const c of s) { if (c === '(') depth++; if (c === ')') depth--; if (c === ',' && !depth) { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out.map((x) => x.trim()).filter(Boolean); }
// the first class of the selector's last compound part, pseudo-elements and :is()/:not() dropped
function key(sel) {
	const last = sel.replace(/::?[\w-]+(\([^)]*\))?/g, (m) => (m.startsWith(':is(') || m.startsWith(':where(') ? m.slice(m.indexOf('(') + 1, -1) : '')).trim().split(/\s+|>|\+|~/).filter(Boolean).pop() || '';
	const m = last.match(/\.([\w-]+)/); return m ? m[1] : null;
}
// rounded on the left? border-radius: a b c d -> top-left a, bottom-left d (or b, or a)
function leftRadius(decls) {
	const m = decls.match(/(?:^|;)\s*border-radius\s*:\s*([^;]+)/); if (!m) return null;
	const v = m[1].replace(/!important/, '').trim().split('/')[0].trim().split(/\s+(?![^(]*\))/);
	const zero = (x) => /^0(px|%|rem|em)?$/.test(x || '0');
	const tl = v[0], bl = v[3] ?? v[1] ?? v[0];
	return !(zero(tl) && zero(bl));
}
function hasBar(decls) {
	const bl = decls.match(/(?:^|;)\s*border-left\s*:\s*([^;]+)/); if (bl && !/\bnone\b/.test(bl[1])) { const w = bl[1].match(/(\d*\.?\d+)px/); if (w && Number(w[1]) >= 2) return `border-left: ${bl[1].trim()}`; }
	const bw = decls.match(/(?:^|;)\s*border-left-width\s*:\s*(\d*\.?\d+)px/); if (bw && Number(bw[1]) >= 2) return `border-left-width: ${bw[1]}px`;
	const sh = decls.match(/(?:^|;)\s*box-shadow\s*:\s*([^;]+)/); if (sh) { const m = sh[1].match(/inset\s+(\d*\.?\d+)px\s+0(px)?\s/); if (m && Number(m[1]) >= 2) return `box-shadow: ${sh[1].trim()}`; }
	return null;
}

const rules = [];
for (const f of files) {
	const text = readFileSync(f, 'utf8');
	const re = /([^{}]+)\{([^{}]*)\}/g; let m;
	while ((m = re.exec(text))) {
		const selText = m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim(); if (!selText || selText.startsWith('@')) continue;
		const line = text.slice(0, m.index + m[1].length).split('\n').length;
		const after = text.slice(re.lastIndex, text.indexOf('\n', re.lastIndex) + 1 || undefined);
		const decls = m[2].replace(/\/\*[\s\S]*?\*\//g, '');
		rules.push({ f: path.relative(path.join(ROOT, '..', '..'), f), page: path.dirname(f) === ROOT ? '' : path.basename(path.dirname(f)), line, sels: splitTop(selText), decls, ok: /bar-ok/.test(m[2] + after) });
	}
}
const rounded = new Map(); // page|class -> where it is rounded on the left (a page = app/public itself, or one folder such as viz/: they never share elements)
for (const r of rules) { const lr = leftRadius(r.decls); if (lr == null) continue; for (const s of r.sels) { const k = key(s); if (k && lr) rounded.set(`${r.page}|${k}`, `${r.f}:${r.line}`); } }
const found = [];
for (const r of rules) {
	const bar = hasBar(r.decls); if (!bar || r.ok || /(?:^|;)\s*width\s*:\s*0(px)?\s*(;|$)/.test(r.decls)) continue; // width 0: a CSS triangle drawn with borders, not a bar
	const own = leftRadius(r.decls);
	for (const s of r.sels) {
		const k = key(s); const via = own === true ? 'this rule' : own === false ? null : (k && rounded.get(`${r.page}|${k}`));
		if (via) found.push(`${r.f}:${r.line}  ${s}\n      ${bar}\n      on an element rounded on the left (${via}): use the straight ::before bar (design guide §9) or mark /* bar-ok: why */`);
	}
}
if (found.length) { console.error(`check-bars: ${found.length} bar(s) that bend round a rounded corner:\n  ` + found.join('\n  ')); process.exitCode = 1; }
else console.log(`check-bars: ok (${rules.length} rules in ${files.length} stylesheets)`);
