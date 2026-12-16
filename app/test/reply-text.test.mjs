// node --test test/reply-text.test.mjs: a reply's Markdown as plain text for "Copy message" (public/js/reply-text.js), with marked's
// lexer set up as the page sets it (gfm, breaks)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marked } from 'marked';
import { plainText, replyText } from '../public/js/reply-text.js';

marked.setOptions({ gfm: true, breaks: true });
const lex = (s) => marked.lexer(s);
const P = (s) => plainText(s, lex);

test('paragraphs, headings and emphasis lose their marks, blocks stay a blank line apart', () => {
	assert.equal(P('# Done\n\nThe **share** prompt is _live_ and ~~old~~ gone.\nNext line.'), 'Done\n\nThe share prompt is live and old gone.\nNext line.');
});

test('lists keep a mark, tasks a box, nested items an indent', () => {
	assert.equal(P('- one\n- two\n  - deeper\n\n3. c\n4. d'), '• one\n• two\n  • deeper\n\n3. c\n4. d');
	assert.equal(P('- [ ] todo\n- [x] done'), '• [ ] todo\n• [x] done');
	assert.equal(P('1. first\n\n   more of it\n2. second'), '1. first\n   more of it\n2. second');
});

test('code is its own text, without fences, entities or a Copy label', () => {
	assert.equal(P('Run:\n\n```bash\nif [ a < b ] && c; then\n\n  echo "&amp;"\nfi\n```\n\nand `x<y` inline.'), 'Run:\n\nif [ a < b ] && c; then\n\n  echo "&amp;"\nfi\n\nand x<y inline.');
});

test('links keep their address when the words differ; bare addresses once', () => {
	assert.equal(P('See [the doc](https://e.com/d) and <https://f.com> and https://g.com/x.'), 'See the doc (https://e.com/d) and https://f.com and https://g.com/x.');
	assert.equal(P('Mail <a@b.co>'), 'Mail a@b.co');
	assert.equal(P('[Q3 Report](</mnt/x/Q3 Report.pdf>)'), 'Q3 Report (/mnt/x/Q3 Report.pdf)');
	assert.equal(P('![a picture](/tmp/p.png)'), 'a picture');
});

test('tables are tab-separated rows, quotes keep their mark, rules and HTML tags go', () => {
	assert.equal(P('| a | b |\n|---|---|\n| 1 & 2 | <b>x</b> |'), 'a\tb\n1 & 2\tx');
	assert.equal(P('> quoted\n> more\n\nafter'), '> quoted\n> more\n\nafter');
	assert.equal(P('one\n\n---\n\ntwo'), 'one\n\ntwo');
	assert.equal(P('<details><summary>More</summary>\n\ninner\n\n</details>'), 'More\n\ninner');
	assert.equal(P('x&amp;y &copy; &#x1F600; &bogus;'), 'x&y © \u{1F600} &bogus;');
});

test('review cases: loose task lists, code spans as written, tag-like text, maths, a list from 0, a comment left open', () => {
	assert.equal(P('- [ ] a\n\n- [x] b'), '\u2022 [ ] a\n\u2022 [x] b');
	assert.equal(P('`&amp;lt;` and \\* star'), '&amp;lt; and * star');
	assert.equal(P('x < y and y > z, Vec<String> stays; <span>gone</span> <kbd>K</kbd>'), 'x < y and y > z, Vec<String> stays; gone K');
	assert.equal(P('a<b and c>d'), 'ad', 'a real <b> tag (the page shows it bold) goes like the page drops it');
	assert.equal(P('0. zero\n1. one'), '0. zero\n1. one');
	assert.equal(P('<center>c</center> <section>s</section> <custom-el>e</custom-el> <a title="a>b">t</a>'), 'c s e t');
	assert.equal(P('<div>\nhi <script>alert(1)</script><style>p{}</style> there\n</div>'), 'hi  there');
	const t1 = Date.now(); P('y ' + '<script>'.repeat(20000)); assert.ok(Date.now() - t1 < 1000, 'many open scripts are quick');
	const t0 = Date.now(); P('x ' + '<!--'.repeat(20000)); assert.ok(Date.now() - t0 < 1000, 'a long open comment is quick');
	// build's maths tokens (js/markdown.js): raw keeps the $ marks
	const fake = () => [{ type: 'paragraph', tokens: [{ type: 'text', text: 'E is ' }, { type: 'tex', raw: '$E=mc^2$', text: 'E=mc^2' }] }, { type: 'texBlock', raw: '$$\na+b\n$$\n', text: 'a+b' }];
	assert.equal(plainText('anything', fake), 'E is $E=mc^2$\n\n$$\na+b\n$$');
});

test('no lexer, empty text, a lexer that throws: the Markdown as it is', () => {
	assert.equal(plainText('**b**', null), '**b**');
	assert.equal(plainText('   ', lex), '');
	assert.equal(plainText(' a ', () => { throw new Error('x'); }), 'a');
});

test('replyText: the kept Markdown, else what the element shows', () => {
	const prev = globalThis.marked; globalThis.marked = marked;
	try {
		assert.equal(replyText({ _src: '**Hi** there', innerText: 'Hi there Copy' }), 'Hi there');
		assert.equal(replyText({ innerText: '  shown  ' }), 'shown');
		assert.equal(replyText(null), '');
	} finally { globalThis.marked = prev; }
});
