// Fonts from Google Fonts, self-hosted (Ben, 2026-11-16: "make font selectable via google fonts link").
// The SERVER fetches the family once (its CSS from fonts.googleapis.com, the woff2 files from fonts.gstatic.com),
// keeps them in DATA_DIR/fonts/<slug>/ and serves them at /userfonts/<slug>/. Pages never talk to Google, so the
// CSP stays 'self' and the font keeps working offline. Only those two hosts are ever fetched, and only the family
// name (validated) goes into the request.
import fs from 'node:fs/promises';
import path from 'node:path';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'; // a modern UA gets woff2
const KEEP = new Set(['latin', 'latin-ext']);
const MAX_FILES = 16, MAX_BYTES = 3 << 20;

// "https://fonts.google.com/specimen/Plus+Jakarta+Sans?query=x", a css/css2 link, an <link> tag pasted whole, or just "Outfit"
export function familyFrom(input) {
	let s = String(input || '').trim(); if (!s || s.length > 600) return null;
	let m;
	if ((m = /fonts\.google\.com\/(?:noto\/)?specimen\/([^/?#"'\s]+)/i.exec(s))) s = m[1];
	else if ((m = /fonts\.googleapis\.com\/css2?\?[^"'\s]*?family=([^&:#"'\s]+)/i.exec(s))) s = m[1];
	else if (/[:/<>]/.test(s)) return null; // some other link
	try { s = decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return null; }
	s = s.replace(/\s+/g, ' ').trim();
	if (!/[A-Z]/.test(s)) s = s.replace(/\b[a-z]/g, (c) => c.toUpperCase()); // Google's names are case-sensitive: "space grotesk" → "Space Grotesk"
	return /^[A-Za-z0-9][A-Za-z0-9 ]{0,48}$/.test(s) ? s : null;
}
export const fontSlug = (family) => family.toLowerCase().replace(/ /g, '-');

async function get(url, binary) {
	const u = new URL(url);
	if (u.protocol !== 'https:' || !['fonts.googleapis.com', 'fonts.gstatic.com'].includes(u.hostname)) throw new Error('refused: ' + u.hostname);
	const r = await fetch(u, { headers: { 'user-agent': UA }, redirect: 'error', signal: AbortSignal.timeout(15000) });
	if (!r.ok) return null;
	return binary ? Buffer.from(await r.arrayBuffer()) : r.text();
}

// → { family, slug, css } (css = the local stylesheet's URL). Throws { status, message } style errors via `fail`.
export async function installFont(dataDir, input, fail) {
	const family = familyFrom(input);
	if (!family) fail(400, 'Paste a Google Fonts link (fonts.google.com/specimen/…) or type a family name.');
	const slug = fontSlug(family), dir = path.join(dataDir, 'fonts', slug), out = { family, slug, css: `/userfonts/${slug}/font.css` };
	try { await fs.access(path.join(dir, 'font.css')); return out; } catch {}
	const q = family.replace(/ /g, '+');
	let css = null;
	try {
		for (const axis of [':ital,wght@0,100..900;1,100..900', ':wght@100..900', ':ital,wght@0,400;0,500;0,600;0,700;1,400;1,600', ':wght@400;500;600;700', '']) {
			css = await get(`https://fonts.googleapis.com/css2?family=${q}${axis}&display=swap`); if (css) break;
		}
	} catch (e) { fail(502, 'Could not reach Google Fonts: ' + (e.cause?.code || e.message)); }
	if (!css) fail(404, `Google Fonts has no family called "${family}". Check the spelling and capitals.`);
	// blocks look like: /* latin */ @font-face { … src: url(https://fonts.gstatic.com/….woff2) format('woff2'); … }
	let blocks = [...css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*(@font-face\s*\{[^}]*\})/g)].map((m) => ({ subset: m[1], text: m[2] }));
	if (!blocks.length) blocks = [...css.matchAll(/@font-face\s*\{[^}]*\}/g)].map((m) => ({ subset: 'latin', text: m[0] }));
	const kept = blocks.filter((b) => KEEP.has(b.subset)); if (kept.length) blocks = kept;
	const files = new Map(); let local = '';
	await fs.mkdir(dir, { recursive: true });
	try {
		for (const b of blocks) {
			const m = /url\((https:\/\/fonts\.gstatic\.com\/[^)\s]+)\)/.exec(b.text); if (!m) continue;
			if (!files.has(m[1])) {
				if (files.size >= MAX_FILES) continue;
				const buf = await get(m[1], true); if (!buf || buf.length > MAX_BYTES) continue;
				const name = `${files.size}.woff2`; await fs.writeFile(path.join(dir, name), buf); files.set(m[1], name);
			}
			local += `/* ${b.subset} */\n` + b.text.replace(m[1], `/userfonts/${slug}/${files.get(m[1])}`) + '\n';
		}
		if (!files.size) fail(502, 'Google Fonts answered, but with no font files this browser format can use.');
		await fs.writeFile(path.join(dir, 'font.css'), local);
	} catch (e) { await fs.rm(dir, { recursive: true, force: true }); throw e; }
	return out;
}
