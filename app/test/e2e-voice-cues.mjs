// The conversation-mode activity sounds engine (public/voice/cues.js, 2026-12-07) in a real browser: its rules, not its notes.
// A page loads /voice/cues.js, makes its own AudioContext (autoplay allowed) and drives the engine directly; an analyser on the
// destination tells sound from silence. Checks:
//   1. turnStart plays the start cue at once; a state change inside the first 3 s is silent (a short turn)
//   2. after 3 s the current state's loop plays
//   3. finish() returns the cue's length, clearAt() is in the future, ringing() is true; speechStart(at) silences it from `at`
//   4. bargeIn() silences everything within ~0.15 s, and no loop pulse comes after it, also inside the first 3 s
//   4d. the thinking sound: sparkles follow the pace and the words, 2 s ramp, a sentence accent, a subagent sparkle (not while the main agent thinks), quiet after the grace
//   5. with the switch off (enabled() false) nothing plays and nothing throws
// Usage: node app/test/e2e-voice-cues.mjs <base>   (a throwaway instance)
import { chromium } from 'playwright';
const base = process.argv[2] || 'http://127.0.0.1:3994';
const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await b.newPage(); const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${base}/voice/cues.js`); // same origin, so the script can be added to a blank document
await page.setContent('<!doctype html><title>cues</title>');
await page.addScriptTag({ url: `${base}/voice/cues.js` });
const fails = [];
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails.push(what); };
await page.evaluate(async () => {
	const ctx = new AudioContext(); await ctx.resume();
	const an = ctx.createAnalyser(); an.fftSize = 2048; const buf = new Float32Array(2048);
	// tap the destination: everything the engine connects to ctx.destination also reaches the analyser through a monitor node
	const realDest = ctx.destination, mon = ctx.createGain(); mon.connect(realDest); mon.connect(an);
	Object.defineProperty(ctx, 'destination', { get: () => mon });
	window.T = { ctx, on: true, level: () => { an.getFloatTimeDomainData(buf); let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v)); return m; } };
	window.S = window.ActivityCues.create({ getCtx: () => ctx, enabled: () => window.T.on });
});
const sleep = (ms) => page.waitForTimeout(ms);
const level = () => page.evaluate(() => window.T.level());
const loudest = async (ms, step = 40) => { let m = 0; for (let t = 0; t < ms; t += step) { m = Math.max(m, await level()); await sleep(step); } return m; };
const SOUND = 1e-3, QUIET = 2e-4;

// 1. start cue, then a silent change inside the short-turn window
await page.evaluate(() => { localStorage.voiceCuePerc = '0'; T.t0 = T.ctx.currentTime; S.turnStart(); });
ok(await loudest(600) > SOUND, 'turnStart plays the start cue');
await sleep(900); // let the start cue's tail die (~0.8 s)
await page.evaluate(() => S.set('reading'));
ok(await page.evaluate(() => S.state()) === 'reading', 'state follows set()');
{ const q = await loudest(700); ok(q < QUIET * 5, `a change inside the first 3 s is silent (${q.toExponential(1)}, at ${(await page.evaluate(() => T.ctx.currentTime - T.t0)).toFixed(2)} s)`); }
// 2. the loop after 3 s
ok(await loudest(3200) > SOUND, 'after 3 s the loop plays');
// 3. finish, clearAt, ringing, speechStart(at)
const fin = await page.evaluate(() => { const len = S.finish('finished'); return { len, clear: S.clearAt() - T.ctx.currentTime, ringing: S.ringing(), active: S.active() }; });
ok(fin.len > 0.1 && fin.len < 1, `finish() returns the cue length (${fin.len})`);
ok(fin.clear > 0.05, `clearAt() is in the future (${fin.clear.toFixed(2)} s)`);
ok(fin.ringing && !fin.active, 'after finish: ringing, not an active turn');
await page.evaluate(() => S.speechStart(T.ctx.currentTime + 0.25));
ok(await loudest(200) > SOUND, 'the cue still sounds before the speech starts');
await sleep(400); // `at` plus the 30 ms fade, with room for the page round trips
ok(await loudest(300) < QUIET, 'speechStart(at) silences the cue from `at`');
// 3b. a finished cue with no speech after it stops counting as ringing after its tail (else loops stay off for the rest of the turn
//     after a spoken message mid-turn: Ben, 2026-12-08, "after the spoken section, i dont hear the sounds anymore")
await page.evaluate(() => { S.turnStart(); S.finish('finished'); });
ok(await page.evaluate(() => S.ringing()), 'right after finish(): ringing');
await sleep(1800);
ok(await page.evaluate(() => !S.ringing()), 'about 1.5 s later: no longer ringing');
await page.evaluate(() => S.set('tool'));
ok(await loudest(1500) > SOUND, 'and the next work state sounds again (cue and loop)');
await page.evaluate(() => S.bargeIn()); await sleep(300);
// 4. barge-in during a loop: silent within ~0.15 s and no pulse afterwards
await page.evaluate(() => { S.turnStart(); S.set('tool'); });
await sleep(4200); // long turn: the tool loop is running
await page.evaluate(() => S.bargeIn());
await sleep(150);
ok(await loudest(2500) < QUIET, 'bargeIn() silences everything and no loop pulse follows');
ok(await page.evaluate(() => S.state()) === null, 'bargeIn() leaves no state');
// 4b. barge-in inside the short-turn window (a silent state has no bus, only the armed 3 s timer): nothing may start later
await page.evaluate(() => S.turnStart());
await sleep(1000);
await page.evaluate(() => { S.set('reading'); S.bargeIn(); });
await sleep(250); // the cut fades in ~50 ms; the analyser holds the last 43 ms
ok(await loudest(3800) < QUIET, 'a barge-in in the first 3 s leaves nothing to start later');
ok(await page.evaluate(() => !S.sounded() && !S.active()), 'after barge-in: no turn, nothing sounded');
// 4c. the settings preview (App Settings → Conversation sounds): audible at 50, silent at 0
await page.evaluate(() => ActivityCues.preview(T.ctx, { volume: 50, perc: 50 }));
ok(await loudest(900) > SOUND, 'preview(volume 50) is audible');
await sleep(2000);
await page.evaluate(() => ActivityCues.preview(T.ctx, { volume: 0, perc: 50 }));
ok(await loudest(900) < QUIET, 'preview(volume 0) is silent');
// 4d. the thinking sound (Ben, 2026-12-08, variant I of the audition): word sparkles and loop hits follow the stream, snappy ramp (2 s), a
//     sentence accent, a subagent sparkle only while the main agent is not thinking, silence after the grace, nothing outside thinking
await page.evaluate(() => { S.bargeIn(); window.__tok = 0; S.turnStart(); });
const feed = async (rate, secs) => { for (let i = 0; i < secs * 5; i++) { await page.evaluate((r) => { window.__tok += r / 5; S.thinkStream({ tokens: window.__tok }); }, rate); await sleep(200); } };
const sd = () => page.evaluate(() => S.streamDebug());
await page.evaluate(() => S.thinkStream({ tokens: 0 })); await sleep(260);
ok((await sd()).grains >= 1, 'the first sparkle comes within ~100 ms of the stream starting');
await feed(60, 0.8);
{ const d = await sd(); ok(d.ramp > 0.2 && d.ramp < 0.75, `the ramp starts at once (ramp ${d.ramp.toFixed(2)} after ~1 s)`); }
await feed(60, 1.6);
{ const d = await sd(); ok(d.ramp === 1, `full level after 2 s (ramp ${d.ramp})`); }
let a = (await sd()).grains; await feed(40, 3); const slow = (await sd()).grains - a;
a = (await sd()).grains; await feed(175, 3); const fast = (await sd()).grains - a;
ok(fast > slow && slow >= 2, `faster thinking, more sparkles (${slow} in 3 s at 40 tokens/s, ${fast} at 175)`);
{ const d = await sd(); ok(d.ticks > 0, `the loop's tom and shaker follow the stream (${d.ticks} hits so far)`); }
await sleep(1700); a = (await sd()).grains; await sleep(1500); { const after = (await sd()).grains - a; ok(after === 0, `the stream goes quiet: sparkles stop within the grace (${after} after that)`); }
// a new block restarts the estimate lower: the pace carries on
await page.evaluate(() => { window.__tok = 5000; S.thinkStream({ tokens: window.__tok }); }); await feed(120, 1.5);
await page.evaluate(() => { window.__tok = 30; S.thinkStream({ tokens: 30 }); }); a = (await sd()).grains; await feed(120, 3);
{ const d = await sd(); ok(d.grains - a >= 4 && d.rate >= 60, `after an estimate reset the pace holds (${d.grains - a} sparkles in 3 s, rate ${d.rate})`); }
await sleep(1700);
// text: sparkles on word chunks, a sentence start accents
a = (await sd()).grains; let ac = (await sd()).accents;
await page.evaluate(() => S.thinkStream({ text: 'First idea.' })); await sleep(200);
ok((await sd()).accents === ac + 1, 'the first chunk of a stretch is a sentence start (accent)');
for (let i = 0; i < 24; i++) { await page.evaluate(() => S.thinkStream({ text: 'some more words ' })); await sleep(150); }
{ const d = await sd(); ok(d.grains - a >= 8 && d.accents === ac + 1, `word chunks play sparkles, no accent mid-sentence (${d.grains - a} sparkles, ${d.accents - ac} accents)`); }
ac = (await sd()).accents; await page.evaluate(() => S.thinkStream({ text: 'and so it ends.' })); await sleep(150); await page.evaluate(() => S.thinkStream({ text: ' Next, a new sentence' })); await sleep(150);
ok((await sd()).accents === ac + 1, 'a word after ". " is a sentence start (one accent)');

// abbreviations and list numbers are not sentence ends (reviewer: "e.g. the", "Mr. X", "1. foo", "3.5")
ac = (await sd()).accents;
for (const t of ['so, e.g. the first thing', ' and Mr. Smith agreed', ' then 1. do this', ' with 3.5 tokens per second']) { await page.evaluate((t) => S.thinkStream({ text: t }), t); await sleep(150); }
ok((await sd()).accents === ac, `"e.g.", "Mr.", "1." and "3.5" make no accent (${(await sd()).accents - ac} extra)`);
// the pace is not inflated when the token estimate and the text both arrive (reviewer: dt was measured from the last text frame)
await sleep(1700); await page.evaluate(() => { window.__tk = 100; S.thinkStream({ tokens: 100 }); });
for (let i = 0; i < 12; i++) { await sleep(250); await page.evaluate(() => { S.thinkStream({ text: 'some words ' }); }); if (i % 4 === 3) await page.evaluate(() => { window.__tk += 40; S.thinkStream({ tokens: window.__tk }); }); } // ~40 tokens a second by the estimate, text frames between
{ const d = await sd(); ok(d.rate > 20 && d.rate < 80, `the pace follows the estimate, not the text frames (rate ${d.rate}, ~40 expected)`); }
await sleep(1900);
// a subagent's sparkle: plays while the main agent is quiet, not while it thinks, gone after the grace
const subFeed = async (secs, n = 1) => { for (let i = 0; i < secs * 4; i++) { await page.evaluate((n) => S.thinkStream({ sub: 1, subCount: n, chars: 40 }), n); await sleep(250); } };
let sb = (await sd()).subs; await subFeed(3); const quietSubs = (await sd()).subs - sb;
ok(quietSubs >= 2, `a subagent thinking while the main agent is quiet sparkles (${quietSubs} in 3 s)`);
await page.evaluate(() => S.thinkStream({ tokens: 10 })); await sleep(300); sb = (await sd()).subs;
for (let i = 0; i < 12; i++) { await page.evaluate(() => { window.__tok += 30; S.thinkStream({ tokens: window.__tok }); S.thinkStream({ sub: 2, chars: 40 }); }); await sleep(250); }
ok((await sd()).subs === sb, 'when the main agent thinks, the subagent sparkle stops (main takes over)');
await sleep(1700); sb = (await sd()).subs; await sleep(1700);
ok((await sd()).subs === sb, 'and after the grace nothing plays');
await page.evaluate(() => S.set('tool')); sb = (await sd()).subs; a = (await sd()).grains; await subFeed(3, 2);
ok((await sd()).subs - sb >= 2, 'a subagent thinking while the main agent runs a tool sparkles');
await feed(175, 2);
ok((await sd()).grains === a, 'no main-agent sparkles outside the thinking state');
await page.evaluate(() => S.bargeIn()); await sleep(300);
// 4e. the loop's own tom and shaker play with NO thinking stream (Ben: "we got rid of too much of the tom and shaker")
await page.evaluate(() => { S.bargeIn(); S.turnStart(); });
await sleep(3300); const t0 = (await sd()).ticks; await sleep(10000);
{ const d = await sd(); ok(d.ticks - t0 >= 3, `no stream: the loop still plays its tom and shaker (${d.ticks - t0} hits in 10 s)`); }
await page.evaluate(() => S.bargeIn()); await sleep(300);
// 5. switched off
await page.evaluate(() => { T.on = false; S.turnStart(); S.set('tool'); S.finish(); });
ok(await loudest(800) < QUIET, 'with sound cues off nothing plays');
ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join('; ') : ''}`);
await b.close();
console.log(fails.length ? `FAIL (${fails.length})` : 'ok');
process.exitCode = fails.length ? 1 : 0;
