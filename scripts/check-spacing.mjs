// Spacing on the 4 px grid (design guide §4; audit #21, Ben 2026-12-14: "everything but the sidebar"). Every padding, margin
// and gap in the page stylesheets is 0, 1, 2, 6 or a multiple of 4 px (the --sp-* steps; 2 and 6 are the half-steps for dense
// parts, 1 px is a hairline). Position offsets (top/left/inset…) are not spacing and are not checked. A deliberate exception says
// so on the rule's line: /* sp-ok: <why> */ (room kept for a button, drawing geometry). The sidebar's look is on hold: its
// off-grid values are a ratchet (SIDEBAR_MAX may fall, never rise) until Ben lifts the hold.
// node scripts/check-spacing.mjs [--root DIR] [files...]   (default: app/public/*.css and app/public/*/*.css); exit 1 on a finding.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';

export const SIDEBAR_MAX = 110;
export const SIDEBAR = /#drawer|\.drawer|\.srow|\.slabel|\.projhead|\.sect-|\.sections?\b|\.jobfold|\.accbox|\.sqwrap|\.sqicon|\.sqx|\.side-hide|\.hostbar|\.usage|\.uline|\.upace|\.chips\b|\.chiprow|#chips|\.chip-f|\.chip-sep|\.sessions|\.row-archive|\.row-pin|\.rowpeek|\.pinrow|\.drag-|\.vm-pop|\.deskpill|\.brand|(^|[\s,])\.primary\b|\.lbltogs|\.acolbox|\.markbox|\.markrow|\.mhue|\.vizpop|\.foot\b|#new\b|\.namerow|\.tmain|\.mchip|\.under\b|\.tagpair|\.sc-sw|\.rsbar\.side|\.jobmore|\.udetail|\.ugroup|\.urow|\.ubar/;
const FLOW = /^(padding|margin)(-(top|right|bottom|left|inline|block)(-(start|end))?)?$|^(gap|row-gap|column-gap)$/;
export const onGrid = (v) => v === 0 || v === 1 || v === 2 || v === 6 || v % 4 === 0;

// rules with their flow declarations: [{ sel, line, okNote, values: [{ prop, v, raw }] }]
export function scan(src) {
	const masked = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
	const out = []; const stack = []; let seg = 0;
	for (let i = 0; i < masked.length; i++) {
		const ch = masked[i];
		if (ch === '{') { stack.push({ sel: masked.slice(seg, i).trim(), open: i }); seg = i + 1; }
		else if (ch === '}') {
			const top = stack.pop(); seg = i + 1;
			if (!top || top.sel.startsWith('@') || stack.some((s) => /keyframes/.test(s.sel))) continue;
			const body = masked.slice(top.open + 1, i); if (body.includes('{')) continue;
			const lineEnd = src.indexOf('\n', i), lineStart = src.lastIndexOf('\n', top.open) + 1;
			const okNote = /sp-ok:/.test(src.slice(lineStart, lineEnd < 0 ? src.length : lineEnd)) || /sp-ok:/.test(src.slice(top.open, i));
			const values = [];
			for (const d of body.split(';')) {
				const k = d.indexOf(':'); if (k < 0) continue; const prop = d.slice(0, k).trim(); if (!FLOW.test(prop)) continue;
				for (const m of d.slice(k + 1).matchAll(/(\d+(?:\.\d+)?)px\b/g)) values.push({ prop, v: +m[1], raw: d.slice(k + 1).trim() });
			}
			if (values.length) out.push({ sel: top.sel.replace(/\s+/g, ' '), line: src.slice(0, top.open).split('\n').length, okNote, values });
		}
	}
	return out;
}

const args = process.argv.slice(2);
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('check-spacing.mjs')) {
	const ri = args.indexOf('--root'); const ROOT = ri >= 0 ? path.resolve(args[ri + 1]) : path.join(import.meta.dirname, '..', 'app', 'public');
	const given = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--root');
	const files = given.length ? given : [
		...readdirSync(ROOT).filter((f) => f.endsWith('.css')).map((f) => path.join(ROOT, f)),
		...readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory() && !['vendor', 'fonts', 'node_modules', 'concepts'].includes(d.name))
			.flatMap((d) => readdirSync(path.join(ROOT, d.name)).filter((f) => f.endsWith('.css')).map((f) => path.join(ROOT, d.name, f))),
	].filter(existsSync);
	const bad = []; let side = 0, n = 0;
	for (const f of files) for (const r of scan(readFileSync(f, 'utf8'))) {
		n++; if (r.okNote) continue;
		const off = r.values.filter((x) => !onGrid(x.v)); if (!off.length) continue;
		if (path.basename(f) === 'app.css' && SIDEBAR.test(r.sel)) { side += off.length; continue; }   // the sidebar lives in app.css only
		bad.push(`${path.relative(process.cwd(), f)}:${r.line} ${r.sel.slice(0, 70)} { ${[...new Set(off.map((x) => `${x.prop}: ${x.raw}`))].join('; ')} }`);
	}
	for (const b of bad) console.error('check-spacing: off the 4 px grid: ' + b);
	if (side > SIDEBAR_MAX) { console.error(`check-spacing: the sidebar has ${side} off-grid values, more than its ${SIDEBAR_MAX} (on hold: do not add new ones; use --sp-* steps)`); bad.push('sidebar'); }
	else if (side < SIDEBAR_MAX) console.log(`check-spacing: note: the sidebar is down to ${side} off-grid values; lower SIDEBAR_MAX in scripts/check-spacing.mjs to ${side}`);
	if (bad.length) { console.error(`check-spacing: ${bad.length} finding(s). Use 0, 2, 4, 6, 8, 12, 16… (var(--sp-*)), or mark a deliberate one /* sp-ok: why */ on the rule's line.`); process.exitCode = 1; }
	else console.log(`check-spacing: ok (${n} rules with spacing in ${files.length} stylesheets; sidebar ${side} of ${SIDEBAR_MAX} on hold)`);
}
