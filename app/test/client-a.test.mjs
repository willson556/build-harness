// Source guards for the page fixes of the architecture review (2026-11-25): app.js is not importable, so these pin the shape of each fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const viewerSrc = readFileSync(new URL('../public/js/viewer.js', import.meta.url), 'utf8'); // the file viewer moved out of app.js
const transcriptSrc = readFileSync(new URL('../public/js/transcript.js', import.meta.url), 'utf8'); // and the transcript renderer
const composerSrc = readFileSync(new URL('../public/js/composer.js', import.meta.url), 'utf8'); // so did the message box
const sessionSrc = readFileSync(new URL('../public/js/session.js', import.meta.url), 'utf8'); // the stream and openSession (wave 3)
const shellSrc = readFileSync(new URL('../public/js/shell.js', import.meta.url), 'utf8'); // the self-update check moved there (wave 3)
const sidebarSrc = readFileSync(new URL('../public/js/sidebar.js', import.meta.url), 'utf8'); // and the sidebar
test('a reconnect does not force the view to the end', () => {
	// one rule since the merge with ef097f1 (scroll spots): the first caughtup restores the saved spot, a later one keeps the anchor taken
	// before any rebuilt copy is swapped in, unless he was following the end
	assert.match(sessionSrc, /const first = !S\.caught, keep = !first && !app\.stuck && S\.shown \? spAnchor\(\) : null;/);
	assert.match(sessionSrc, /if \(first\) \{ if \(!spRestore\(true\)\) \{ scrollDown\(true\); revealLog\(\); \} \}/);
	assert.match(sessionSrc, /const el = keep && !keep\.end \? spFind\(keep\.at\) : null; if \(el\) spPlace\(el, keep\.off\);/);
	assert.doesNotMatch(sessionSrc, /scrollDown\(jump\)/);
	// a peer's message or build's own (status update, wake-up: sysRow) does not pull him to the end; his own does
	assert.match(transcriptSrc, /scrollDown\(!pf && !fc\)/);
	assert.match(transcriptSrc, /sysRow\(ev, inj, \{ first \}\); if \(!app\.R\.catching\) scrollDown\(false\)/);
	// the anchor is read before the R.target swap replaces what he was reading
	const cu = sessionSrc.slice(sessionSrc.indexOf("if (ev.t === 'caughtup')"), sessionSrc.indexOf("if (ev.t === 'status') return setStatus"));
	assert.ok(cu.indexOf('spAnchor()') < cu.indexOf('$log.replaceChildren(...box.childNodes)'));
});
test('the update reload waits for a send, a typed box, a live conversation', () => {
	assert.match(shellSrc, /!meetBusy\(\) && !S\.sending && !otherTyping\(\) && !convoLive\(\)/);
	assert.match(composerSrc, /S\.sending--/);
});
test('viewer Esc leaves modified keys and the Files filter alone', () => {
	assert.match(viewerSrc, /e\.key !== 'Escape' \|\| composing\(e\) \|\| e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey \|\| e\.shiftKey \|\| !V\.el/);
	assert.match(viewerSrc, /\(e\.target\?\.classList\?\.contains\('ffilter'\) && e\.target\.value\) \|\|/);
	// the CSV filter / Columns list and the CAN database checks are code, not inside the line's trailing comment (they were, 12-11 to 12-17)
	const line = viewerSrc.split('\n').find((l) => l.includes("contains('ffilter')"));
	for (const k of ["closest?.('.csvcolmenu')) return", "closest?.('.dbcwrap')?._esc?.()"]) assert.ok(line.indexOf(k) >= 0 && line.indexOf(k) < line.indexOf('//'), k);
});
test('search hit scrolls only when asked; hidden tabs skip the list reload', () => {
	assert.match(sidebarSrc, /function markHit\(on = true, scroll = false\)/);
	assert.match(sidebarSrc, /if \(scroll\) el\?\.scrollIntoView/);
	assert.match(src, /if \(document\.hidden \|\| STANDALONE\) return; feedTimer/);
});
