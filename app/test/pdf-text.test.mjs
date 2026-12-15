// lib/pdf-text.mjs: a page's words and their places for the viewer's text layer (js/text-layer.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseBboxLayout, createPdfText } from '../lib/pdf-text.mjs';

const PAGE = `<doc>
  <page width="600.000000" height="800.000000">
    <flow><block xMin="60" yMin="80" xMax="300" yMax="100">
      <line xMin="60" yMin="80" xMax="300" yMax="100">
        <word xMin="60.000000" yMin="80.000000" xMax="120.000000" yMax="100.000000">Fish&amp;Chips</word>
        <word xMin="126.000000" yMin="80.000000" xMax="150.000000" yMax="100.000000">&lt;b&gt;</word>
      </line>
      <line xMin="60" yMin="104" xMax="90" yMax="116">
        <word xMin="60.000000" yMin="104.000000" xMax="90.000000" yMax="116.000000">caf&#233;</word>
        <word xMin="95.000000" yMin="104.000000" xMax="95.000000" yMax="116.000000">empty</word>
        <word xMin="560.000000" yMin="104.000000" xMax="640.000000" yMax="116.000000">off</word>
      </line>
      <line xMin="0" yMin="0" xMax="0" yMax="0"></line>
    </block></flow>
  </page>
  <page width="100.000000" height="100.000000"><line><word xMin="1" yMin="1" xMax="2" yMax="2">next</word></line></page>
</doc>`;

test('parseBboxLayout: fractions of the page, lines in order, entities, nothing from a second page', () => {
	const a = parseBboxLayout(PAGE);
	assert.equal(a.ar, 1.33333);
	assert.deepEqual(a.lines[0], [[0.1, 0.1, 0.2, 0.125, 'Fish&Chips'], [0.21, 0.1, 0.25, 0.125, '<b>']]);
	assert.deepEqual(a.lines[1].map((w) => w[4]), ['café', 'off'], 'a zero-width word is dropped');
	assert.equal(a.lines[1][1][2], 1, 'a word past the edge is clipped to the page');
	assert.equal(a.lines.length, 2, 'empty lines and the second page are left out');
});

test('parseBboxLayout: no page at all', () => {
	assert.deepEqual(parseBboxLayout('garbage').lines, []);
});

const hasPoppler = spawnSync('pdftotext', ['-v']).status === 0 && spawnSync('soffice', ['--version']).status === 0;
test('createPdfText: a real page through poppler, cached once', { skip: !hasPoppler && 'no pdftotext/soffice' }, async () => {
	const D = mkdtempSync(path.join(os.tmpdir(), 'pdftext-'));
	try {
		const fixture = path.join(import.meta.dirname, 'fixtures', 'office', 'margins.docx');
		spawnSync('soffice', [`-env:UserInstallation=file://${D}/profile`, '--headless', '--convert-to', 'pdf', '--outdir', D, fixture], { timeout: 60_000 });
		const pdf = path.join(D, 'margins.pdf');
		let runs = 0;
		const pt = createPdfText({ dataDir: D, slot: (fn) => { runs++; return fn(); } });
		const a = await pt.text(pdf, 1, 'k1');
		assert.deepEqual(a.lines[0].map((w) => w[4]), ['Section', '1:', 'Findings', 'and', 'Margins']);
		assert.ok(a.lines[0][0][0] > 0.2 && a.lines[0][0][1] > 0.12, 'the wide left and top margins are in the boxes');
		const b = await pt.text(pdf, 1, 'k1');
		assert.deepEqual(b, a); assert.equal(runs, 1, 'the second ask is the cached answer');
		assert.deepEqual(readdirSync(path.join(D, 'cache', 'pdftext')), ['k1-1.json']);
		assert.equal(await pt.text(path.join(D, 'missing.pdf'), 1, 'k2'), null);
	} finally { rmSync(D, { recursive: true, force: true }); }
});
