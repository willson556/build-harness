// js/csv-parse.js: the CSV table's parser (quotes, line breaks in quotes, CRLF, BOM, ragged rows, delimiter detection, partial chunks)
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, rowCells, detectSep, numericCols, guessHeader, isNum, numVal, colName, toTsv, isCsvPath, rowSpan } from '../public/js/csv-parse.js';

const all = (t) => Array.from({ length: t.rows }, (_, r) => rowCells(t, r));

test('plain rows, LF and CRLF and CR, trailing line break', () => {
	assert.deepEqual(all(parseCsv('a,b\n1,2\n')), [['a', 'b'], ['1', '2']]);
	assert.deepEqual(all(parseCsv('a,b\r\n1,2\r\n3,4')), [['a', 'b'], ['1', '2'], ['3', '4']]);
	assert.deepEqual(all(parseCsv('a,b\r1,2')), [['a', 'b'], ['1', '2']]);
});

test('quotes: commas, doubled quotes, line breaks inside; text after a closing quote; a stray quote', () => {
	const t = parseCsv('name,note\n"Smith, J","said ""hi""\nthen left"\n"x"y,a"b\n');
	assert.deepEqual(all(t), [['name', 'note'], ['Smith, J', 'said "hi"\nthen left'], ['xy', 'a"b']]);
	assert.deepEqual(all(parseCsv('"a\r\nb",c\r\n')), [['a\r\nb', 'c']]);
	assert.deepEqual(all(parseCsv('"unterminated,x\ny')), [['unterminated,x\ny']]);
});

test('BOM, blank lines, empty cells, a trailing separator', () => {
	assert.deepEqual(all(parseCsv('﻿a,b\n\n1,\n,\n')), [['a', 'b'], ['1', ''], ['', '']]);
	assert.deepEqual(all(parseCsv('a,b,')), [['a', 'b', '']]);
	assert.equal(parseCsv('').rows, 0);
	assert.equal(parseCsv('﻿').rows, 0);
	assert.deepEqual(all(parseCsv('""\n')), [['']]); // a quoted empty cell is a row
});

test('ragged rows: width of the widest, short rows padded', () => {
	const t = parseCsv('a,b\n1,2,3\n4\n');
	assert.equal(t.cols, 3); assert.equal(t.ragged, true);
	assert.deepEqual(rowCells(t, 2, 3), ['4', '', '']);
	assert.equal(parseCsv('a,b\n1,2').ragged, false);
});

test('maxRows stops early and says where; partial drops a cut last row', () => {
	const t = parseCsv('h\n1\n2\n3\n', { maxRows: 2 });
	assert.equal(t.rows, 2); assert.equal(t.cut, true); assert.equal(t.end, 4);
	const p = parseCsv('a,b\n1,2\n3,"cut he', { partial: true });
	assert.deepEqual(all(p), [['a', 'b'], ['1', '2']]); assert.equal(p.cut, true); assert.equal(p.end, 8);
	const q = parseCsv('a,b\n1,2\n', { partial: true });
	assert.equal(q.rows, 2); assert.equal(q.cut, false);
	const r = parseCsv('a,b\n1,2', { partial: true }); // no line break at the end: may be cut
	assert.equal(r.rows, 1);
});

test('delimiter detection: comma, tab, semicolon (with decimal commas), pipe; fallbacks', () => {
	assert.equal(detectSep('a,b,c\n1,2,3\n'), ',');
	assert.equal(detectSep('a\tb\tc\n1\t2,5\t3\n'), '\t');
	assert.equal(detectSep('name;price;qty\nfoo;1,50;2\nbar;3,25;10\nbaz;"x;y";1\n'), ';');
	assert.equal(detectSep('a|b\n1|2\n'), '|');
	assert.equal(detectSep('single\ncolumn\n', 'tsv'), '\t');
	assert.equal(detectSep('single\ncolumn\n', 'csv'), ',');
	assert.equal(detectSep('"x, y",b\n"1, 2",c\n'), ','); // commas inside quotes do not count
});

test('numbers: which cells read as numbers, their values, numeric columns and the header guess', () => {
	for (const v of ['1', '-2.5', '1,234', '$3.50', '12%', '2.5e3', '.5', ' 7 ']) assert.ok(isNum(v), v);
	for (const v of ['', 'abc', '1.2.3', '12a', '-', '1,23']) assert.ok(!isNum(v), v);
	assert.ok(isNum('1,5', ';')); assert.equal(numVal('1,5', ';'), 1.5);
	assert.equal(numVal('$1,234.5'), 1234.5); assert.ok(Number.isNaN(numVal('x')));
	const t = parseCsv('name,qty,price\nfoo,1,2.5\nbar,10,n/a\nbaz,3,4\n');
	const num = numericCols(t, 1, t.rows);
	assert.deepEqual([...num], [0, 1, 0]); // 2 of 3 filled price cells: below 90%
	assert.equal(guessHeader(t, num), true);
	const noHead = parseCsv('1,2\n3,4\n');
	assert.equal(guessHeader(noHead, numericCols(noHead, 1, 2)), false);
});

test('helpers: column names, TSV for the clipboard, CSV paths, row spans', () => {
	assert.deepEqual([0, 25, 26, 27, 701, 702].map(colName), ['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
	assert.equal(toTsv([['a', 'b\tc'], ['say "x"', 'line\nbreak']]), 'a\t"b\tc"\n"say ""x"""\t"line\nbreak"');
	assert.ok(isCsvPath('/x/y.CSV')); assert.ok(isCsvPath('a.tsv:12')); assert.ok(!isCsvPath('a.csv.md'));
	const t = parseCsv('ab,c\n"d",e\n');
	assert.deepEqual(rowSpan(t, 1), [5, 10]);
});

test('a big file parses in reasonable time and keeps no strings', () => {
	const line = '12345,"quoted, text",plain text here,3.14159\n';
	const text = 'id,q,t,n\n' + line.repeat(200_000); // ~9 MB
	const t0 = Date.now(), t = parseCsv(text);
	assert.equal(t.rows, 200_001); assert.equal(t.cols, 4);
	assert.deepEqual(rowCells(t, 123_456), ['12345', 'quoted, text', 'plain text here', '3.14159']);
	assert.ok(Date.now() - t0 < 3000, `parse took ${Date.now() - t0} ms`);
});

test('rainbow Source: one tint per column in turn, every character escaped, the text unchanged', async () => {
	const { rainbowHtml } = await import('../public/js/csv-parse.js');
	const text = 'a,<b>,c\r\n"x&y",2,3,4,5,6,7\n';
	const out = rainbowHtml(parseCsv(text));
	assert.ok(!/<(?!\/?span\b)/.test(out), out); // no tag but the tints
	assert.equal(out.replace(/<\/?span[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'), text);
	assert.match(out, /<span class="rb1">&lt;b&gt;<\/span>/);
	assert.match(out, /<span class="rb0">7<\/span>/); // the 7th column takes the first tint again
});

test('review fixes: an exponent needs a digit before it; lines of spaces are blank', () => {
	for (const v of ['e5', 'E10', '$e3']) assert.ok(!isNum(v), v);
	for (const v of ['1e5', '.5', '-.5', '$.5']) assert.ok(isNum(v), v);
	assert.deepEqual(all(parseCsv('a,b\n   \n\t\n1,2\n')), [['a', 'b'], ['1', '2']]);
	assert.deepEqual(all(parseCsv('a\n" "\n')), [['a'], [' ']]); // a quoted space is a value
});
