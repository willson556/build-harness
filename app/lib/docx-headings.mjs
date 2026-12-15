/* A Word file's headings, from its own heading styles (Ben, 2026-12-04: "For Word use the heading styles from the file"). The
   converted PDF's bookmarks (LibreOffice) miss a level whenever a "heading N" style has no explicit outline level, which Word itself
   does not need, so the outline of a .docx is read from the file: word/styles.xml says which paragraph styles are headings (an
   outline level, or a built-in "heading N" name, or either inherited through basedOn; "Title" sits above them), word/document.xml
   gives the paragraphs in order with their text. lib/pdf-outline.mjs then finds each one on the converted PDF's pages.
   The file is untrusted: a small zip reader of our own (no external tool) reads only those two parts, each inflated with a cap,
   and anything it does not understand (ZIP64, encryption, a broken directory) just means "no headings here". */
import { promises as fs } from 'node:fs';
import { inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';

const inflate = promisify(inflateRaw);
const PART_MAX = 64 * 1024 * 1024; // an inflated part bigger than this is not read (a zip bomb)
const FILE_MAX = 64 * 1024 * 1024;
const WANT = ['word/document.xml', 'word/styles.xml'];

// name -> Buffer for the parts asked for that are stored or deflated; {} when the file is not a zip we can read
export async function zipParts(file, want = WANT) {
	const st = await fs.stat(file); if (st.size > FILE_MAX) return {};
	const buf = await fs.readFile(file), out = {};
	let e = -1;
	for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
	if (e < 0) return out;
	const count = buf.readUInt16LE(e + 10);
	let p = buf.readUInt32LE(e + 16);
	for (let k = 0; k < count && p + 46 <= buf.length; k++) {
		if (buf.readUInt32LE(p) !== 0x02014b50) break;
		const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
		const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), loff = buf.readUInt32LE(p + 42);
		const name = buf.toString('utf8', p + 46, p + 46 + nlen);
		p += 46 + nlen + xlen + clen;
		if (!want.includes(name) || flags & 1 || usize > PART_MAX || loff + 30 > buf.length || buf.readUInt32LE(loff) !== 0x04034b50) continue;
		const start = loff + 30 + buf.readUInt16LE(loff + 26) + buf.readUInt16LE(loff + 28);
		const data = buf.subarray(start, start + csize);
		try { out[name] = method === 0 ? data : method === 8 ? await inflate(data, { maxOutputLength: PART_MAX }) : undefined; } catch {}
	}
	return out;
}

const cp = (n, m) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, x) => (x[0] === '#' ? cp(x[1] === 'x' || x[1] === 'X' ? parseInt(x.slice(2), 16) : Number(x.slice(1)), m) : ENT[x.toLowerCase()] ?? m));
const val = (xml, tag) => { const m = new RegExp(`<w:${tag}\\b[^>]*\\bw:val="([^"]*)"`).exec(xml); return m ? unxml(m[1]) : null; };

// styleId -> level (0 = heading 1, -1 = Title), for the paragraph styles that are headings
export function headingStyles(stylesXml) {
	const raw = new Map();
	for (const m of stylesXml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
		if (!/w:type="paragraph"/.test(m[1])) continue;
		const id = /w:styleId="([^"]*)"/.exec(m[1])?.[1]; if (!id) continue;
		const name = (val(m[2], 'name') || '').toLowerCase(), lvl = val(m[2], 'outlineLvl');
		raw.set(id, { name, lvl: lvl != null ? Number(lvl) : null, based: val(m[2], 'basedOn') });
	}
	const out = new Map();
	const levelOf = (id, depth = 0) => {
		const s = raw.get(id); if (!s || depth > 12) return null;
		if (s.lvl != null) return s.lvl >= 0 && s.lvl <= 8 ? s.lvl : null; // 9 = body text: an explicit "not a heading"
		const hm = /^heading ([1-9])$/.exec(s.name); if (hm) return Number(hm[1]) - 1;
		if (s.name === 'title') return -1;
		return s.based ? levelOf(s.based, depth + 1) : null;
	};
	for (const id of raw.keys()) { const l = levelOf(id); if (l != null) out.set(id, l); }
	return out;
}

// [{ t, lv }] in document order; lv -1 is the Title. Deleted text (tracked changes) is left out: it is <w:delText>, not <w:t>.
export function docxHeadings(documentXml, styles) {
	const out = [];
	for (const m of documentXml.matchAll(/<w:p\b(?![^>]*\/>)[^>]*>([\s\S]*?)<\/w:p>/g)) { // not an empty <w:p/>: its match would run on into the next paragraph
		const p = m[1], ppr = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(p)?.[1] || '';
		const own = val(ppr.replace(/<w:rPr>[\s\S]*?<\/w:rPr>/g, ''), 'outlineLvl'), style = val(ppr, 'pStyle');
		const lv = own != null ? (Number(own) <= 8 ? Number(own) : null) : style != null && styles.has(style) ? styles.get(style) : null;
		if (lv == null) continue;
		const t = unxml([...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)].map((x) => x[1] ?? ' ').join('')).replace(/\s+/g, ' ').trim();
		if (t) out.push({ t: t.slice(0, 200), lv });
		if (out.length >= 5000) break;
	}
	return out;
}

// file: a .docx -> its headings ([] when it has none, or cannot be read)
export async function readDocxHeadings(file) {
	try {
		const parts = await zipParts(file);
		if (!parts['word/document.xml'] || !parts['word/styles.xml']) return [];
		return docxHeadings(parts['word/document.xml'].toString('utf8'), headingStyles(parts['word/styles.xml'].toString('utf8')));
	} catch { return []; }
}
