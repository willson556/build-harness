// the shared icon map renders every entry, and the pin and bell keep the markup the sidebar and header had; stroke is optical (36 / size, capped at 2.4 in a 24 box, wave 3)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// the page imports core.js by absolute URL; the pure part (no h) loads from its text with that line swapped for a stub
const src = readFileSync(new URL('../public/js/icons.js', import.meta.url), 'utf8').replace(/^import .*core\.js';$/m, 'const h = () => null;');
const { ICONS, iconSvg } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
test('every icon renders an svg of the asked size', () => {
	for (const k of Object.keys(ICONS)) assert.match(iconSvg(k, 16), /^<svg viewBox="0 0 \d+ \d+" width="16" height="16"[^>]*aria-hidden="true">.+<\/svg>$/, k);
	assert.equal(iconSvg('nope'), '');
});
test('pin is the filled 16-box glyph, strokes follow the size (36 / size, 16 box scaled)', () => {
	assert.match(iconSvg('pin', 13), /viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M10.2 1.6/);
	assert.match(iconSvg('bell', 20), /stroke-width="1.8"/);
	assert.match(iconSvg('bell', 18), /stroke-width="2"/);
	assert.match(iconSvg('bell', 14), /stroke-width="2.4"/);
	assert.match(iconSvg('bell', 12), /stroke-width="2.4"/); // capped: 3 went blobby at 12 px
	assert.match(iconSvg('copy', 16), /viewBox="0 0 16 16"[^>]*stroke-width="1.5"/); // 16 box at 16 px: 1.5 px is 1.5 units
	assert.match(iconSvg('copy', 13), /stroke-width="1.6"/); // 16 box at 13 px: capped at vb / 10
});
