// PDF attachments, the pure parts (chat.mjs): the line that tells Claude where the file is, reading those lines back
// from a transcript into file chips, and the name a PDF is saved under.
import { splitAttached, attachedLine, safeName } from '../lib/chat.mjs';
let failed = 0;
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const check = (name, got, want) => { const ok = eq(got, want); if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`); };
const D = '/tmp/build-data';

check('line for a short PDF', attachedLine({ path: `${D}/uploads/s1/m2abc-0-brief.pdf`, pages: 3 }), `Attached file: ${D}/uploads/s1/m2abc-0-brief.pdf (PDF, 3 pages; open it with the Read tool)`);
check('line for one page', attachedLine({ path: '/x/a.pdf', pages: 1 }), 'Attached file: /x/a.pdf (PDF, 1 page; open it with the Read tool)');
check('line for a long PDF tells Claude to page through it', attachedLine({ path: '/x/a.pdf', pages: 40 }), 'Attached file: /x/a.pdf (PDF, 40 pages; open it with the Read tool, a few pages at a time)');
check('line with no page count (no pdfinfo)', attachedLine({ path: '/x/a.pdf', pages: null }), 'Attached file: /x/a.pdf (PDF; open it with the Read tool)');

const line = attachedLine({ path: `${D}/uploads/s1/m2abc-0-brief.pdf`, pages: 3 });
check('read back: text then one file', splitAttached(`Summarize this\n${line}`, D), { text: 'Summarize this', files: [{ name: 'brief.pdf', url: '/uploads/s1/m2abc-0-brief.pdf', pages: 3 }] });
check('read back: a PDF with no text', splitAttached(line, D), { text: '', files: [{ name: 'brief.pdf', url: '/uploads/s1/m2abc-0-brief.pdf', pages: 3 }] });
check('read back: two files, one without a page count', splitAttached(`hi\n${line}\n${attachedLine({ path: `${D}/uploads/s1/m2abc-1-x.y.pdf`, pages: null })}`, D),
	{ text: 'hi', files: [{ name: 'brief.pdf', url: '/uploads/s1/m2abc-0-brief.pdf', pages: 3 }, { name: 'x.y.pdf', url: '/uploads/s1/m2abc-1-x.y.pdf', pages: null }] });
check('read back: a file outside the uploads folder has no link', splitAttached('Attached file: /elsewhere/q.pdf (PDF; open it with the Read tool)', D), { text: '', files: [{ name: 'q.pdf', url: null, pages: null }] });
check('read back: ordinary text is untouched', splitAttached('Attached file: something I typed\nand more', D), { text: 'Attached file: something I typed\nand more', files: [] });
check('read back: a mention mid-sentence is not a file', splitAttached('see Attached file: /x/a.pdf (PDF)', D), { text: 'see Attached file: /x/a.pdf (PDF)', files: [] });
check('read back: no data dir', splitAttached(line, undefined).files[0].url, null);

check('safe name keeps word characters, dots and dashes', safeName('Q3 report (final) v2.pdf'), 'Q3-report-final-v2.pdf');
check('safe name drops directories', safeName('../../etc/passwd.pdf'), 'passwd.pdf');
check('safe name adds .pdf once', safeName('scan.PDF'), 'scan.pdf');
check('safe name for nothing', safeName(''), 'document.pdf');
check('safe name for dots only', safeName('...'), 'document.pdf');
check('safe name is bounded', safeName('a'.repeat(200) + '.pdf').length, 64);
check('safe name is what the /uploads route serves', /^[\w.-]+$/.test(safeName('weird name!! @#.pdf')), true);

// any file type (2026-11-16)
check('other types keep their extension', safeName('Cell data (rev 2).XLSX', false), 'Cell-data-rev-2.xlsx');
check('other types: no directories, no traversal', safeName('../../.ssh/authorized_keys', false), 'authorized_keys');
check('other types: no extension', safeName('Makefile', false), 'Makefile');
check('other types: nothing', safeName('', false), 'file');
check('other types: dotfile', safeName('.env', false), 'file.env');
check('other types are what the /uploads route serves', /^[\w.-]+$/.test(safeName('we ird/na me!!.tar.gz', false)), true);
check('line for a text file', attachedLine({ path: '/x/a.csv', mediaType: 'text/csv', size: 2048 }), 'Attached file: /x/a.csv (CSV file; 2 KB; open it with the Read tool)');
check('line for a binary file', /^Attached file: \/x\/a\.xlsx \(XLSX file; 1\.5 MB; the Read tool may not open this type/.test(attachedLine({ path: '/x/a.xlsx', mediaType: 'application/vnd', size: 1572864 })), true);
check('read back: a non-PDF line becomes a chip', splitAttached('look\n' + attachedLine({ path: `${D}/uploads/s1/m2abc-0-data.csv`, mediaType: 'text/csv', size: 10 }), D), { text: 'look', files: [{ name: 'data.csv', url: '/uploads/s1/m2abc-0-data.csv', pages: null }] });

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
