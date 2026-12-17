// Spoken commands (lib/voice.mjs): which utterances are commands, which are ordinary sentences for Claude, and how
// a spoken chat name is resolved. Plain node: `node app/test/voice-commands.test.mjs`.
import { matchCommand, norm, resolveChat, resolveProject, nameScore, COMMANDS } from '../lib/voice.mjs';
let failed = 0;
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const check = (name, got, want) => { const ok = eq(got, want); if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`); };
// the part of a match worth comparing: name + the captured argument (+ true when soft), or the escape text
const m = (t) => { const r = matchCommand(t); return r && (r.escape !== undefined ? { escape: r.escape } : [r.name, r.args.find(Boolean) ?? null, ...(r.soft ? [true] : [])]); };

console.log('-- commands');
const yes = [
	['switch to Walsh Energy', ['switch', 'walsh energy']],
	['Switch to Walsh Energy.', ['switch', 'walsh energy']],
	['Okay, build, switch to the walsh energy chat please.', ['switch', 'walsh energy chat']],
	['hey build switch to chat called boxes', ['switch', 'boxes']],
	['open chat build voice', ['switch', 'build voice']],
	['go to chat birch agent', ['switch', 'birch agent']],
	['go to birch agent', ['switch', 'birch agent', true]],
	['open birch agent', ['switch', 'birch agent', true]],
	['next chat', ['next', null]], ['Next chat.', ['next', null]], ['go to the next conversation', ['next', null]], ['switch to next chat', ['next', null]],
	['previous chat', ['previous', null]], ['last chat', ['previous', null]], ['okay previous session please', ['previous', null]],
	['back', ['back', null]], ['Go back.', ['back', null]], ['go back to the previous chat', ['back', null]],
	['new chat', ['new', null]], ['Start a new chat.', ['new', null]], ['new conversation', ['new', null]],
	['new chat in scratch', ['new', 'scratch']], ['start a new chat in the birch agent project', ['new', 'birch agent']],
	["what's running", ['status', null]], ['What is running?', ['status', null]], ['status', ['status', null]], ["what's going on", ['status', null]],
	['list chats', ['list', null]], ['list my chats', ['list', null]], ['show recent conversations', ['list', null]],
	['pin this', ['pin', 'pin']], ['Pin this chat.', ['pin', 'pin']], ['unpin this', ['pin', 'unpin']],
	['archive this', ['archive', null]], ['archive this chat please', ['archive', null]],
	['read that again', ['reread', null]], ['Repeat that.', ['reread', null]], ['say that again please', ['reread', null]], ['read the last message', ['reread', null]], ['read me the last reply', ['reread', null]], ['read the one before', ['reread2', null]], ['Read the previous message.', ['reread2', null]],
	['help', ['help', null]], ['what can I say', ['help', null]], ['What can I say?', ['help', null]], ['list commands', ['help', null]],
	// looser phrasings (2026-11-17)
	['go to my last chat', ['previous', null]], ['switch over to the next chat', ['next', null]], ['skip to the next chat', ['next', null]], ['go to the chat before this one', ['previous', null]],
	['take me back', ['back', null]], ['switch over to walsh energy', ['switch', 'walsh energy']], ['pull up the boxes chat', ['switch', 'the boxes chat', true]],
	['pull up chat boxes', ['switch', 'boxes']], ['take me to birch agent', ['switch', 'birch agent', true]], ['bring up boxes', ['switch', 'boxes', true]],
	['what chats do I have', ['list', null]], ['what are my chats?', ['list', null]], ['show me my conversations', ['list', null]],
	["what's currently running", ['status', null]], ['status update', ['status', null]], ['is anything running', ['status', null]], ['What is running right now?', ['status', null]],
	['say that again', ['reread', null]], ['Say it again.', ['reread', null]], ['read that one more time', ['reread', null]], ['what did you say', ['reread', null]],
	['pin that', ['pin', 'pin']], ['archive the current chat', ['archive', null]], ['next chat, thank you very much', ['next', null]], ['list chats right now', ['list', null]], ['Okay next chat okay', ['next', null]],
	['tell Claude to switch to the other approach', { escape: 'to switch to the other approach' }],
	['Tell Claude, next chat', { escape: 'next chat' }],
	['okay tell claude: archive this', { escape: 'archive this' }]
];
for (const [t, want] of yes) check(`match: ${t}`, m(t), want);
// ordinary sentences that merely contain the words, or only look like a command, go to Claude
const no = [
	'can you switch to the other approach', 'please can you open the file and check', 'what is running on port 80', "what's running on port 80",
	'I want you to switch to the new branch and run the tests', 'then go back and fix the bug', 'go back to the previous implementation',
	'new chat bubbles should animate', 'we need a new chat feature for the app', 'pin this version of the dependency',
	'archive this folder into a tarball', 'help me write a function', 'list the chats in the database', 'status of the build is red',
	'the next chat message should be bold', 'switch', 'go to', 'open', 'tell claude', 'back to the drawing board', 'back up the database',
	'repeat that back to me in French', 'can you read that again', 'read the file again', 'read the last message in the log', 'say that again but shorter', 'repeat that and then fix it',
	'what chats do I have in the database', 'what did you say about the migration', 'is anything running on port 80', 'say that again in French', 'archive the old logs',
	'hello', 'yes', 'thanks', '', ' ', 'what can I say about this approach', 'help me'
];
for (const t of no) check(`no match: ${JSON.stringify(t)}`, matchCommand(t), null);
// these only LOOK like commands: soft, so they act only when they resolve to a real chat and otherwise go to Claude
for (const t of ['open the file and check', 'go to bed']) check(`soft only: ${t}`, Boolean(matchCommand(t)?.soft), true);
check('"switch to ..." is a hard command (announced when nothing matches)', m('switch to the other approach'), ['switch', 'other approach']);
check('norm strips lead and trailing words', norm('Okay, hey build, Next chat, please!'), 'next chat');
check('every command has a doc line', COMMANDS.every((c) => c.doc), true);

console.log('-- names');
const rows = [
	{ id: 'a', title: 'Walsh Energy', project: 'walsh-energy' },
	{ id: 'b', title: 'Walsh Energy dashboard redesign', project: 'walsh-energy' },
	{ id: 'c', title: 'Birch agent training log', project: 'birch-agent' },
	{ id: 'd', title: 'Fix the voice bar swipe', project: 'build-harness' },
	{ id: 'e', title: 'Boxes 2026', project: 'Home' },
	{ id: 'f', title: 'Voice commands', project: 'build-harness' },
	{ id: 'g', title: 'Check the file viewer', project: 'build-harness' }
];
const ids = (x) => x.status === 'match' ? ['match', x.best.id] : x.status === 'ambiguous' ? ['ambiguous', x.candidates.map((c) => c.id).sort()] : ['none'];
const r = (q) => ids(resolveChat(q, rows));
check('exact title wins over a longer title containing it', r('walsh energy'), ['match', 'a']);
check('partial words', r('birch training'), ['match', 'c']);
check('speech noise: near spelling', r('walsh energies'), ['match', 'a']);
check('misheard letter in a long word', r('birch agant'), ['match', 'c']);
check('case and filler words', r('the Boxes chat'), ['match', 'e']);
check('prefix of a word', r('box'), ['match', 'e']);
check('longer unique query picks the longer title', r('walsh energy dashboard'), ['match', 'b']);
check('several chats about equally: ambiguous', r('voice'), ['ambiguous', ['d', 'f']]);
check('project name is a weaker signal (title match beats it)', r('birch agent'), ['match', 'c']);
check('project-only word keeps both voice chats in play', r('build harness voice'), ['ambiguous', ['d', 'f']]);
check('nothing matches', r('quantum gardening'), ['none']);
check('one stray word no longer rules out a chat that matches the rest (hard command)', r('walsh energy gardening'), ['match', 'a']);
check('but most words unmatched do', r('walsh quantum gardening'), ['none']);
check('ordinary sentence finds no chat', r('the other approach'), ['none']);
const many = ['1', '2', '3', '4', '5'].map((i) => ({ id: i, title: `Report ${i}`, project: '' }));
check('ambiguous candidates capped at 3', resolveChat('report', many).candidates.length, 3);
check('filler words are ignored', r('the boxes one'), ['match', 'e']);
check('empty query', nameScore('', 'x'), 0);
check('filler-only query', nameScore('the chat', 'x'), 0);
console.log('-- fuzzy names: speech-to-text mishearings, weighted coverage, phonetics, split/merged words, recency');
{
	const R = (id, title, project = 'Home', pinned = false) => ({ id, title, project, pinned });
	const list = [
		R('cur', 'Current thing'), R('models', 'Claude models comparison'), R('job', 'Kitchen remodel plan'), R('nash', 'Walsh Energy', 'walsh-energy'),
		R('opus', 'Opus 5 pricing'), R('eff', 'Effort levels for subagents'), R('bh', 'buildharness deploy script', 'build-harness'),
		R('tax', 'Boxes 2026'), R('maple', 'Birch agent training log', 'birch-agent'), R('cal', 'Pasadena auction sheet'), R('fan', 'Lumatec XRL DD setup', 'devbox')
	];
	const heard = (q, rows = list, opts) => ids(resolveChat(q, rows, opts));
	const table = [
		['the kitchen remodel one', 'job'], ['models chat', 'models'], ['claude model comparison', 'models'], ['the models comparison chat', 'models'],
		['walsh energies', 'nash'], ['walsh energy', 'nash'], ['walch energy', 'nash'], ['wolsh energy', 'nash'],
		['focus', 'opus'], ['opus pricing', 'opus'], ['the opus chat', 'opus'], ['expert levels', 'eff'], ['expert', 'eff'], ['effort', 'eff'], ['sub agents effort', 'eff'],
		['build harness deploy', 'bh'], ['buildharness', 'bh'], ['bill harness deploy', 'bh'], ['deploy script', 'bh'],
		['boxis', 'tax'], ['bocks 2026', 'tax'], ['birch training', 'maple'], ['birch agent', 'maple'], ['burch agent log', 'maple'],
		['pasadena', 'cal'], ['pass a dena auction', 'cal'], ['lumatic', 'fan'], ['lumatec setup', 'fan'], ['lumatic xrl', 'fan']
	];
	for (const [q, want] of table) check(`heard "${q}"`, heard(q), ['match', want]);
	// split / merged words, both ways
	check('spoken merged, title split', heard('buildharness script'), ['match', 'bh']);
	check('spoken split, title merged', heard('build harness script'), ['match', 'bh']);
	check('spoken split, title split ("walshenergy")', heard('walshenergy'), ['match', 'nash']);
	// negatives: nothing in the list is meant
	for (const q of ['quantum gardening', 'the other approach', 'dinosaur migration', 'weather forecast tomorrow', 'banana bread recipe']) check(`no chat for "${q}"`, heard(q), ['none']);
	// SOFT ("go to X" / "open X") acts only on a confident match
	check('soft: exact words act', heard('kitchen remodel', list, { soft: true }), ['match', 'job']);
	check('soft: a misheard word does not', heard('focus', list, { soft: true }), ['none']);
	check('soft: one word of two found does not', heard('kitchen gardening', list, { soft: true }), ['none']);
	check('soft: "the file and check" is no chat', heard('the file and check', list, { soft: true }), ['none']);
	check('soft: bed', heard('bed', list, { soft: true }), ['none']);
	// near-ties: pinned wins, then a clear winner wins, otherwise ambiguous (up to 3 listed)
	const dup = [R('a', 'Voice work'), R('b', 'Voice notes'), R('c', 'Voice tests')];
	check('near-tie without a hint is ambiguous (3 listed)', heard('voice', dup), ['ambiguous', ['a', 'b', 'c']]);
	check('near-tie: the pinned chat wins', heard('voice', [R('a', 'Voice work'), R('b', 'Voice notes', 'Home', true), R('c', 'Voice tests')]), ['match', 'b']);
	check('a clear winner beats a pinned weaker match', heard('voice tests', [R('a', 'Voice work', 'Home', true), R('c', 'Voice tests')]), ['match', 'c']);
	check('same title twice stays ambiguous', heard('report', [R('x', 'Report'), R('y', 'Report')]), ['ambiguous', ['x', 'y']]);
	check('exact title beats a longer one', heard('walsh energy', [R('l', 'Walsh Energy dashboard redesign'), R('s', 'Walsh Energy')]), ['match', 's']);
}
const projects = [{ name: 'Home', path: '/h' }, { name: 'birch-agent', path: '/m' }, { name: 'build-harness', path: '/b' }, { name: 'Scratch', path: '/s' }];
check('project: scratch', resolveProject('scratch', projects).best?.path, '/s');
check('project: birch', resolveProject('birch', projects).best?.path, '/m');
check('project: none', resolveProject('zebra', projects).status, 'none');

console.log('-- model fallback (hear) with a stubbed model: one call, command + chat label');
{
	const { Voice } = await import('../lib/voice.mjs');
	const { plausibleCommand, interpret } = await import('../lib/voice-nlu.mjs');
	const { mkdtempSync, readFileSync, readdirSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
	const dir = mkdtempSync(join(tmpdir(), 'vnlu-'));
	const sent = [];
	const chatRows = [{ id: 'cur', title: 'Current thing', project: 'Home' }, { id: 'jb', title: 'Kitchen remodel plan', project: 'Home' }, { id: 'tx', title: 'Boxes 2026', project: 'Home' }];
	const chat = { list: async () => chatRows, message: async (v, x) => { sent.push(x.text); return {}; }, pingFeed() {}, pin() {}, archive: async () => {}, create: async () => ({ id: 'n' }) };
	const store = { session: () => ({}), upsertSession() {} };
	const voice = new Voice({ chat, store, file: join(dir, 'voice.json'), account: 'personal', projects: () => [] });
	const spoke = []; const sp = { epoch: 0, cut() {}, announce: (t, ev) => { spoke.push([t, ev]); }, read() {} };
	const mk = () => ({ id: 'cur', speakers: new Set([sp]), saidLog: [], events: [], live: null });
	const calls = []; const stub = (ans) => async (u, rows, o) => { calls.push([u, rows.map((r) => r.title), o?.openLabel]); return typeof ans === 'function' ? await ans(u, rows) : ans; };
	const wrap = (ans, extra = {}) => (u, rows, o) => interpret(u, rows, { ...o, call: stub(ans), ...extra });
	const run = async (t, nlu, v = mk(), opts) => { calls.length = 0; sent.length = 0; spoke.length = 0; voice.interpret = nlu; voice.nluLog = () => {}; const r = await voice.hear(v, t, opts); return { r, v }; };
	const A = (command, chat = null, target = null, confidence = 'high') => ({ command, chat, target, confidence });

	check('gate: ordinary replies make no model call', ['Go ahead.', 'Run the tests again.', 'Yeah, go ahead.', 'Are we back up?', 'start the build and read the log'].map((t) => plausibleCommand(t)), [false, false, false, false, false]);
	check('gate: command-ish phrasings still do', ['what chats have I got', 'Wait, say that again.', 'What are we working on now?', 'switch over to the maple one', 'is anything running', 'go to the last chat'].map((t) => plausibleCommand(t)), [true, true, true, true, true, true]);
	check('gate: short + command-ish', [plausibleCommand('take me to the kitchen remodel one'), plausibleCommand('the weather is nice today'), plausibleCommand('go ' + 'word '.repeat(12))], [true, false, false]);
	check('gate (stage 1): replies to Claude never wait', ['Yes, go ahead', 'Why didn\'t it start?', 'Can you help me order DoorDash?', 'Can you check what Birch Agent was doing last?', 'No, don\'t make it read-only.', 'Yeah, let\'s go for that'].map((t) => plausibleCommand(t)), [false, false, false, false, false, false]);
	check('gate (stage 1): unless they name a chat or an app action', ['Can you list chats?', 'Okay, can we switch to concierge chat?', 'Can you start a new chat?', 'No, list my chats.'].map((t) => plausibleCommand(t)), [true, true, true, true]);
	let x = await run('bring me over to kitchen remodel', wrap(A('switch', 'c2', 'kitchen remodel')));
	check('model: switch by label', [x.r.command, x.r.id, sent.length], ['open', 'jb', 0]);
	check('model got the labelled list and the open chat', [calls[0][1], calls[0][2]], [['Current thing', 'Kitchen remodel plan', 'Boxes 2026'], 'c1']);
	x = await run('bring me over to kitchen remodel', wrap(A('switch', null, 'kitchen remodel')));
	check('model: switch with words only resolves through the title matcher', [x.r.command, x.r.id], ['open', 'jb']);
	x = await run('bring me over to gardening', wrap(A('switch', null, 'gardening')));
	check('model: unresolved switch falls through to Claude', [x.r.command, sent], [undefined, ['bring me over to gardening']]);
	x = await run('bring me over to gardening', wrap(A('switch', 'c9', 'gardening')));
	check('model: a label that was not offered is refused', [x.r.command, sent.length], [undefined, 1]);
	x = await run('what chats have I got', wrap(A('list')));
	check('model: list', [x.r.command, sent.length], ['say', 0]);
	x = await run('can you read that again', wrap(A('none')));
	check('model: none -> Claude', sent, ['can you read that again']);
	x = await run('what is the chat situation', wrap(A('list', null, null, 'low')));
	check('model: low confidence -> Claude', sent, ['what is the chat situation']);
	x = await run('start fresh please maybe', wrap(A('new', null, null, 'medium')));
	check('model: new needs high confidence', sent.length, 1);
	x = await run('bring that thing over', wrap(async () => { throw new Error('boom'); }));
	check('model: error -> Claude', sent, ['bring that thing over']);
	const t0 = Date.now();
	x = await run('bring that thing over now', wrap(() => new Promise(() => {}), { timeoutMs: 80 }));
	check('model: timeout -> Claude, and quickly', [sent, Date.now() - t0 < 600], [['bring that thing over now'], true]);
	x = await run('archive the chat for me please', wrap(A('archive')));
	check('model archive still asks first (its own word)', [x.r.said, typeof x.v.cmdPending?.run, sent.length], ['Archive this chat? Say archive it, or no.', 'function', 0]);
	x = await run('stop', wrap(A('next')));
	check('STOP never reaches the model', [calls.length, x.r.stopped], [0, true]);
	x = await run('next chat', wrap(A('none')));
	check('regex hit never calls the model', [calls.length, x.r.command], [0, 'open']);
	x = await run('tell Claude to go back', wrap(A('back')));
	check('escape never calls the model', [calls.length, sent], [0, ['to go back']]);
	x = await run('the weather is nice today', wrap(A('next')));
	check('non-command-ish never calls the model', [calls.length, sent.length], [0, 1]);
	x = await run('pin it for me', wrap(A('pin')));
	check('model pin maps to pin args, and asks first (stage 3)', x.r.said, 'Pin this chat? Say pin it, or no.');
	// a hard "switch to X" the matcher could not settle: the same one call picks the chat (labels only, validated)
	x = await run('switch to the hiring thing', wrap(A('switch', 'c2', 'hiring thing')));
	check('pick: nothing found -> model chooses from the list', [x.r.command, x.r.id, sent.length, calls.length], ['open', 'jb', 0, 1]);
	x = await run('switch to the hiring thing', wrap(A('switch', 'c9')));
	check('pick: a label that was not offered is refused', [x.r.said, sent.length], ['I could not find a chat called hiring thing. Nothing changed.', 0]);
	x = await run('switch to the hiring thing', wrap(A('switch', 'jb')));
	check('pick: a raw id instead of a label is refused', x.r.said, 'I could not find a chat called hiring thing. Nothing changed.');
	x = await run('switch to the hiring thing', wrap(A('switch', 'c2', null, 'low')));
	check('pick: low confidence is refused', x.r.command, 'say');
	x = await run('switch to the hiring thing', wrap(() => { throw new Error('boom'); }));
	check('pick: error keeps today\'s answer', x.r.said, 'I could not find a chat called hiring thing. Nothing changed.');
	chatRows.push({ id: 'jb2', title: 'Kitchen remodel notes', project: 'Home' });
	x = await run('switch to kitchen remodel', wrap((u, rows) => A('switch', 'c' + (rows.findIndex((q) => q.id === 'jb2') + 1))));
	check('pick: ambiguous -> the model\'s pick among the candidates (it sees only them)', [x.r.id, calls.at(-1)[1]], ['jb2', ['Kitchen remodel plan', 'Kitchen remodel notes']]);
	x = await run('switch to kitchen remodel', wrap(A('switch', 'c3')));
	check('pick: ambiguous -> a pick outside the candidates is refused, they are listed', x.r.said, 'I found Kitchen remodel plan and Kitchen remodel notes. Which one? Say switch to, and more of the name.');
	chatRows.pop();
	x = await run('open the file and check', wrap(A('switch', 'c2')));
	check('soft sentence with no chat never asks the model, goes to Claude', [calls.length, sent], [0, ['open the file and check']]);
	x = await run('go to the hiring thing', wrap(A('switch', 'c2')));
	check('soft "go to X" with nothing found never asks the model', [calls.length, sent.length], [0, 1]);
	x = await run('I think the kitchen remodel plan needs more work', wrap(A('none')));
	check('a sentence that is not a command still goes to Claude', sent, ['I think the kitchen remodel plan needs more work']);
	x = await run('can you switch to the kitchen remodel approach', wrap(A('none')));
	check('"can you switch to..." still goes to Claude', sent.length, 1);

	console.log('-- speculation: the snapshot starts the call, /turn uses it');
	let resolveCall; const slow = (u, rows, o) => interpret(u, rows, { ...o, call: stub(() => new Promise((r) => { resolveCall = () => r(A('list')); })) });
	voice.interpret = slow; calls.length = 0; const v = mk();
	await voice.speculate(v, 'what chats have I got'); await new Promise((r) => setTimeout(r, 10));
	check('speculate started one call', calls.length, 1);
	setTimeout(() => resolveCall(), 20);
	x = await run('What chats have I got?', slow, v);
	check('turn reused it (no second call)', [x.r.command, calls.length], ['say', 0]);
	voice.interpret = wrap(A('list')); calls.length = 0;
	await voice.speculate(v, 'run the tests again'); await voice.speculate(v, 'next chat');
	check('speculate makes no call for a non-command or a grammar hit', calls.length, 0);
	await voice.speculate(v, 'what chats have I got');
	x = await run('something else entirely, longer than the gate allows for sure', voice.interpret, v);
	check('different final words: the speculation is not used', sent.length, 1);

	console.log('-- decision log and kept audio');
	await voice.decisions.idle();
	const f = readdirSync(join(dir, 'voice')).filter((n) => n.startsWith('decisions-'));
	const lines = readFileSync(join(dir, 'voice', f[0]), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
	const last = lines.at(-1);
	console.log('   log lines:', lines.length);
	check('every hear() is logged, with an id that comes back', [lines.length > 25, typeof x.r.decision, last.id === x.r.decision, last.out], [true, 'number', true, 'message']);
	const sw = lines.find((l) => l.text === 'bring me over to kitchen remodel');
	check('a model decision records path, model answer and outcome', [sw.path, sw.model.command, sw.model.chat, sw.out], ['model', 'switch', 'c2', 'open']);
	const g = lines.find((l) => l.text === 'next chat');
	check('a grammar decision records the grammar row', [g.path, g.grammar], ['grammar', 'next']);
	const kept = [];
	voice.audio.keep = async (chat, id, wav) => { kept.push([chat, id, wav.length]); return 'x'; };
	const wav = Buffer.alloc(400);
	check('keep: a decision of this chat', await voice.keep(v, x.r.decision, wav), { kept: true, decision: x.r.decision });
	check('keep: only once', (await voice.keep(v, x.r.decision, wav)).kept, false);
	check('keep: not another chat\'s decision', (await voice.keep({ id: 'other' }, x.r.decision - 1, wav)).kept, false);
	const dr = await voice.keep(v, null, wav, { why: 'echo' });
	check('hear tells the page whether audio is kept', x.r.keep, true);
	const v2 = mk(); voice.interpret = wrap(A('none'));
	voice.speculate(v2, 'Run the tests again.', Buffer.alloc(500));
	const h2 = await voice.hear(v2, 'Run the tests again.', { audio: true, src: 'spoken' }); kept.length = 0;
	check('keepSnapshot: the /stt snapshot is kept for the same words, no upload', [(await voice.keepSnapshot(v2, 'Run the tests again.', h2.decision)).kept, kept[0]?.[2]], [true, 500]);
	voice.speculate(v2, 'one thing', Buffer.alloc(500));
	check('keepSnapshot: other words are not kept from it', (await voice.keepSnapshot(v2, 'another thing', h2.decision)).kept, false);
	voice.audio.on = () => false;
	check('switched off: nothing is kept', [(await voice.keep(v, null, wav, { why: 'echo' })).kept, (await voice.hear(v, 'Run the tests again.')).keep], [false, false]);
	voice.audio.on = () => true;
	check('keep: a page-dropped recording gets its own line', [dr.kept, dr.decision > x.r.decision], [true, true]);
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
