// The Outline panel's server side (Ben, 2026-12-04): lib/pdf-outline.mjs (bookmarks, headings by size, pages, a docx's styles placed
// on the PDF's pages) and lib/docx-headings.mjs (heading styles, the zip reader). XML here is written the way pdftohtml -xml writes it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { parsePdfXml } from '../lib/pdf-outline.mjs';
import { headingStyles, docxHeadings, readDocxHeadings, zipParts } from '../lib/docx-headings.mjs';

const FIX = path.join(import.meta.dirname, 'fixtures', 'outline');
const page = (n, body, h = 1188) => `<page number="${n}" position="absolute" top="0" left="0" height="${h}" width="918">\n${body}</page>\n`;
const font = (id, size) => `\t<fontspec id="${id}" size="${size}" family="X" color="#000000"/>\n`;
const text = (top, left, f, t, w = 300) => `<text top="${top}" left="${left}" width="${w}" height="20" font="${f}">${t}</text>\n`;
const doc = (pages, outline = '') => `<?xml version="1.0" encoding="UTF-8"?>\n<pdf2xml producer="poppler" version="26.11.0">\n${pages.join('')}${outline}</pdf2xml>\n`;
const body = (n) => Array.from({ length: n }, (_, i) => text(400 + i * 20, 87, 0, 'plain body text that goes on for a while like body text does')).join('');

test('bookmarks: nested levels, placed where their text sits on the page; a contents line is not taken twice', () => {
	const xml = doc([
		page(1, font(0, 14) + font(1, 24) + text(100, 87, 1, '<b>1. Overview</b>') + body(5)),
		page(2, text(594, 87, 1, '<b>1.1 Detail &amp; more</b>') + body(5)),
	], '<outline>\n<item page="1">1. Overview</item>\n<outline>\n<item page="2">1.1 Detail &amp; more</item>\n</outline>\n<item page="9">Off the end</item>\n</outline>\n');
	const o = parsePdfXml(xml, { pages: 2 });
	assert.equal(o.source, 'bookmarks');
	assert.deepEqual(o.items.map((i) => [i.t, i.lv, i.p]), [['1. Overview', 0, 1], ['1.1 Detail & more', 1, 2], ['Off the end', 0, 9]]);
	assert.equal(o.items[0].y, Math.round((98 / 1188) * 1000) / 1000);
	assert.equal(o.items[1].y, 0.498);
	assert.equal(o.items[2].y, 0); // not found on its page: the page's top
});

test('Impress-style "Slide N" bookmarks are no outline: the pages, with each slide\'s most prominent line as its title', () => {
	const xml = doc([1, 2, 3].map((n) => page(n, font(0, 66) + font(1, 30) + text(60, 400, 0, `Slide ${n}`) + text(200, 80, 1, n === 2 ? 'Budget' : 'point'))), '<outline>\n<item page="1">Slide 1</item>\n<item page="2">Slide 2</item>\n<item page="3">Slide 3</item>\n</outline>\n');
	const o = parsePdfXml(xml, { pages: 3 });
	assert.equal(o.source, 'pages');
	assert.deepEqual(o.titles, ['Slide 1', 'Slide 2', 'Slide 3']); // repeated only up to its digits: still each slide's own title
});

test('no bookmarks: headings found by size (levels by size, bold first), running heads, page numbers and long bold lines left out', () => {
	const pages = [1, 2, 3, 4].map((n) => page(n, font(0, 14) + font(1, 24) + font(2, 18) + font(3, 12)
		+ text(40, 87, 3, `Acme report — page ${n}`) // a running head (digits folded: at the page's edge)
		+ text(80, 87, 1, `<b>Chapter ${n}</b>`)
		+ text(120, 87, 2, `<b>Section ${n}.1</b>`)
		+ text(150, 87, 0, `<b>A bold line at body size, page ${n}</b>`)
		+ text(180, 87, 0, '<b>Question one asks about a lot of things that run on and on over the</b>') + text(200, 87, 0, '<b>next line too, so it is a bold paragraph rather than a heading at all</b>')
		+ text(1100, 450, 1, String(n)) // a page number
		+ body(12)));
	const o = parsePdfXml(doc(pages), { pages: 4 });
	assert.equal(o.source, 'headings');
	const p1 = o.items.filter((i) => i.p === 1).map((i) => [i.t, i.lv]);
	assert.deepEqual(p1, [['Chapter 1', 0], ['Section 1.1', 1], ['A bold line at body size, page 1', 2]]);
	assert.ok(!o.items.some((i) => /Acme|^\d+$|Question/.test(i.t)));
});

test('a heading set over two lines is one entry; neither bookmarks nor headings: pages', () => {
	const two = doc([page(1, font(0, 14) + font(1, 24) + text(100, 87, 1, 'A long title that') + text(124, 87, 1, 'wraps onto a second line') + text(300, 87, 1, 'Next') + body(10))]);
	assert.deepEqual(parsePdfXml(two).items.map((i) => i.t), ['A long title that wraps onto a second line', 'Next']);
	const flat = parsePdfXml(doc([page(1, font(0, 14) + body(10)), page(2, font(0, 14) + body(10))]), { pages: 2 });
	assert.equal(flat.source, 'pages'); assert.equal(flat.titles.length, 2);
});

test('a huge outline keeps its shallow levels whole and says how many deeper ones it left out', () => {
	let ol = '<outline>\n';
	for (let i = 0; i < 20; i++) { ol += `<item page="1">Part ${i}</item>\n<outline>\n`; for (let j = 0; j < 200; j++) ol += `<item page="1">Leaf ${i}.${j}</item>\n`; ol += '</outline>\n'; }
	ol += '</outline>\n';
	const o = parsePdfXml(doc([page(1, font(0, 14) + body(3))], ol), { pages: 1 });
	assert.equal(o.items.length, 20); assert.equal(o.more, 4000);
});

test('a docx\'s heading styles: built-in names, outline levels, basedOn, Title; level 9 is body text', () => {
	const styles = `<w:styles>
		<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
		<w:style w:type="paragraph" w:styleId="MyHead"><w:name w:val="Fancy"/><w:basedOn w:val="Heading1"/></w:style>
		<w:style w:type="paragraph" w:styleId="Lvl"><w:name w:val="Chapter"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
		<w:style w:type="paragraph" w:styleId="NotHead"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>
		<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
		<w:style w:type="character" w:styleId="Heading1Char"><w:name w:val="heading 1 char"/></w:style>
	</w:styles>`;
	const s = headingStyles(styles);
	assert.deepEqual([...s].sort(), [['Heading1', 0], ['Lvl', 2], ['MyHead', 0], ['Title', -1]].sort());
	const body = `<w:body><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Report</w:t></w:r></w:p>
		<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">Over</w:t></w:r><w:r><w:t>view &amp; aims</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>
		<w:p><w:pPr><w:pStyle w:val="NotHead"/></w:pPr><w:r><w:t>Not a heading</w:t></w:r></w:p>
		<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>Direct level</w:t></w:r></w:p>
		<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr></w:p></w:body>`;
	assert.deepEqual(docxHeadings(body, s), [{ t: 'Report', lv: -1 }, { t: 'Overview & aims', lv: 0 }, { t: 'Direct level', lv: 1 }]);
});

test('the fixture docx: its zip read by our own reader, both heading levels (its bookmarks only have level 2)', async () => {
	const parts = await zipParts(path.join(FIX, 'headings.docx'));
	assert.ok(parts['word/document.xml']?.length > 1000 && parts['word/styles.xml']?.length > 1000);
	const hs = await readDocxHeadings(path.join(FIX, 'headings.docx'));
	assert.equal(hs.length, 16);
	assert.deepEqual(hs.slice(0, 2), [{ t: '1. Introduction', lv: 0 }, { t: '1.1 Introduction part 1', lv: 1 }]);
	const d = mkdtempSync(path.join(os.tmpdir(), 'docx-')); // not a zip, or a broken one: no headings, no throw
	try { writeFileSync(path.join(d, 'x.docx'), 'PK\u0003\u0004 not really'); assert.deepEqual(await readDocxHeadings(path.join(d, 'x.docx')), []); } finally { rmSync(d, { recursive: true, force: true }); }
});

test('styles on the pages: after the last one found (a contents page is skipped), Word\'s numbering kept from the print', () => {
	const xml = doc([
		page(1, font(0, 14) + font(1, 24) + text(80, 87, 1, 'Contents') + text(120, 87, 0, '1 Overview ........ 2') + text(140, 87, 0, '2 Plan ........ 2') + body(4)),
		page(2, font(0, 14) + font(1, 24) + text(100, 87, 1, '1 Overview') + body(4) + text(700, 87, 1, '2 Plan') + body(2)),
	]);
	const o = parsePdfXml(xml, { pages: 2, styles: [{ t: 'Overview', lv: 0 }, { t: 'Plan', lv: 0 }, { t: 'Missing one', lv: 1 }] });
	assert.equal(o.source, 'styles');
	assert.deepEqual(o.items.map((i) => [i.t, i.p]), [['1 Overview', 2], ['2 Plan', 2], ['Missing one', 2]]);
	assert.equal(o.items[1].y, o.items[2].y); // not found: the place of the one before
});

test('hostile input: an out-of-range character reference, a line of very many runs, an empty <w:p/>, thousands of headings not in the PDF', () => {
	const runs = Array.from({ length: 130_000 }, (_, i) => `<text top="100" left="${i}" width="1" height="20" font="0">x</text>`).join('\n');
	const o = parsePdfXml(doc([page(1, font(0, 14) + runs + text(300, 87, 0, 'bad &#x110000; ref'))]));
	assert.equal(o.source, 'pages'); // no RangeError from either
	const s = new Map([['H', 0]]);
	assert.deepEqual(docxHeadings('<w:p/><w:p><w:pPr><w:pStyle w:val="H"/></w:pPr><w:r><w:t>Real</w:t></w:r></w:p><w:p><w:r><w:t>&#x110000;</w:t></w:r></w:p>', s), [{ t: 'Real', lv: 0 }]);
	const many = doc([page(1, font(0, 14) + Array.from({ length: 3000 }, (_, i) => text(10 + i, 87, 0, `body line ${i}`)).join(''))]);
	const t0 = performance.now();
	const out = parsePdfXml(many, { styles: Array.from({ length: 5000 }, (_, i) => ({ t: `Missing heading ${i}`, lv: 0 })) });
	assert.equal(out.items.length, 3000); // capped whole level; each miss looked a bounded way ahead
	assert.ok(performance.now() - t0 < 3000, `took ${performance.now() - t0} ms`);
});
