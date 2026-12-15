// Characterisation of the transcript readers (title lines, previews, last message time, appended files, paths, names).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const D = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-test-'));
process.env.ACCOUNTS = `personal:,work:${D}/work`;
await import('../lib/chat.mjs'); // wires the account dirs into transcripts.mjs
const { userTitle, transcriptPath, mirrorAgentName, lastMessageAt, tailText, tailPreview, moveSync, isAppSession, projectName, setScratch } = await import('../lib/transcripts.mjs');
const L = (o) => JSON.stringify(o) + '\n';
const user = (text, at) => L({ type: 'user', timestamp: new Date(at).toISOString(), message: { role: 'user', content: text } });
const asst = (text, at) => L({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } });
const file = (name, body) => { const f = path.join(D, name); fs.writeFileSync(f, body); return f; };
test.after(() => fs.rmSync(D, { recursive: true, force: true }));

test('userTitle: last custom-title line wins, none gives null, appended lines are seen', () => {
	const f = file('a.jsonl', user('hi', 1000) + L({ type: 'custom-title', customTitle: 'First' }) + asst('ok', 2000) + L({ type: 'custom-title', customTitle: 'Second' }) + L({ type: 'cost-state' }));
	assert.equal(userTitle(f), 'Second');
	assert.equal(userTitle(f), 'Second'); // cached
	fs.appendFileSync(f, L({ type: 'custom-title', customTitle: 'Third' }));
	assert.equal(userTitle(f), 'Third');
	fs.appendFileSync(f, user('more', 3000));
	assert.equal(userTitle(f), 'Third');
	assert.equal(userTitle(file('b.jsonl', user('x', 1))), null);
	assert.equal(userTitle(path.join(D, 'missing.jsonl')), null);
	assert.equal(userTitle(null), null);
});
test('userTitle: a rewritten (shorter or different) file is rescanned; a small chunk size still finds it', () => {
	const f = file('c.jsonl', L({ type: 'custom-title', customTitle: 'Old' }) + user('x'.repeat(5000), 1));
	assert.equal(userTitle(f, 256), 'Old');
	fs.writeFileSync(f, L({ type: 'custom-title', customTitle: 'New' }) + user('y'.repeat(9000), 1));
	assert.equal(userTitle(f, 256), 'New');
	fs.writeFileSync(f, user('short', 1));
	assert.equal(userTitle(f, 256), null);
});
test('lastMessageAt: last user/assistant line, not bookkeeping or sidechains; cached by mtime; follows appends', () => {
	const f = file('d.jsonl', user('a', 1_700_000_000_000) + asst('b', 1_700_000_100_000) + L({ type: 'cost-state', timestamp: new Date(1_800_000_000_000).toISOString() }) + L({ type: 'assistant', isSidechain: true, timestamp: new Date(1_800_000_000_000).toISOString() }));
	assert.equal(lastMessageAt(f), 1_700_000_100_000);
	fs.appendFileSync(f, user('c', 1_700_000_200_000)); const t = new Date(Date.now() + 5000); fs.utimesSync(f, t, t);
	assert.equal(lastMessageAt(f), 1_700_000_200_000);
	assert.equal(lastMessageAt(file('e.jsonl', L({ type: 'cost-state' }))), null);
	assert.equal(lastMessageAt(path.join(D, 'nope')), null);
	assert.equal(lastMessageAt(null), null);
	// the message is further back than the first 64 KB window
	const big = file('f.jsonl', user('a', 1_700_000_300_000) + L({ type: 'cost-state', pad: 'z'.repeat(200_000) }));
	assert.equal(lastMessageAt(big), 1_700_000_300_000);
});
test('tailText: start of the last real line, markdown lead-in stripped, fences and rules skipped', () => {
	assert.equal(tailText('first\n\n- last **item** here'), 'last **item** here');
	assert.equal(tailText('para\n```js\ncode\n```'), 'code');
	assert.equal(tailText('text\n---\n'), 'text');
	assert.equal(tailText('# Heading\n> quoted   words'), 'quoted words');
	assert.equal(tailText('1. one\n2) two'), 'two');
	assert.equal(tailText('x'.repeat(300)).length, 220);
	assert.equal(tailText('x'.repeat(300), 10).length, 10);
	assert.equal(tailText(null), '');
});
test('tailPreview: Claude last words, or "You: " when the user spoke last; skips meta, sidechain, tool results, system notes', () => {
	assert.equal(tailPreview(file('g.jsonl', user('q', 1) + asst('Answer one.\nFinal line', 2))), 'Final line');
	assert.equal(tailPreview(file('h.jsonl', asst('Done', 1) + user('Thanks a lot', 2))), 'You: Thanks a lot');
	assert.equal(tailPreview(file('i.jsonl', asst('Done', 1) + user('<system-reminder>x</system-reminder>', 2) + L({ type: 'user', isMeta: true, message: { content: 'meta' } }) + L({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'side' }] } }) + L({ type: 'user', message: { content: [{ type: 'tool_result', content: 'r' }] } }))), 'Done');
	assert.equal(tailPreview(file('j.jsonl', L({ type: 'cost-state' }))), '');
	assert.equal(tailPreview(path.join(D, 'nope')), '');
	assert.equal(tailPreview(file('k.jsonl', asst('Early', 1) + L({ type: 'cost-state', pad: 'z'.repeat(200_000) }))), 'Early'); // beyond the first window
});
test('transcriptPath: slug guess, then a search of every project folder; null when absent', () => {
	const proj = path.join(D, 'work', 'projects');
	fs.mkdirSync(path.join(proj, '-a-b-c'), { recursive: true }); fs.mkdirSync(path.join(proj, 'other'), { recursive: true });
	fs.writeFileSync(path.join(proj, '-a-b-c', 'id1.jsonl'), ''); fs.writeFileSync(path.join(proj, 'other', 'id2.jsonl'), '');
	assert.equal(transcriptPath('id1', '/a/b/c', 'work'), path.join(proj, '-a-b-c', 'id1.jsonl'));
	assert.equal(transcriptPath('id2', '/a/b/c', 'work'), path.join(proj, 'other', 'id2.jsonl'));
	assert.equal(transcriptPath('id3', '/a/b/c', 'work'), null);
	assert.equal(transcriptPath('id1', '/x/y', 'work'), path.join(proj, '-a-b-c', 'id1.jsonl'));
});
test('mirrorAgentName: writes an agent-name line only where the transcript has one, and the job state file', () => {
	const proj = path.join(D, 'work', 'projects', '-m'); fs.mkdirSync(proj, { recursive: true });
	const id = 'abcdef12-0000-4000-8000-000000000000';
	const f = path.join(proj, id + '.jsonl');
	fs.writeFileSync(f, L({ type: 'agent-name', agentName: 'old', sessionId: id }) + user('x', 1));
	const jobs = path.join(D, 'work', 'jobs', 'abcdef12'); fs.mkdirSync(jobs, { recursive: true });
	fs.writeFileSync(path.join(jobs, 'state.json'), JSON.stringify({ sessionId: id, name: 'old' }));
	mirrorAgentName(id, '/m', 'work', 'Fresh');
	const last = fs.readFileSync(f, 'utf8').trim().split('\n').at(-1);
	assert.deepEqual(JSON.parse(last), { type: 'agent-name', agentName: 'Fresh', sessionId: id });
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(jobs, 'state.json'), 'utf8')), { sessionId: id, name: 'Fresh', nameSource: 'user' });
	const id2 = 'abcdef13-0000-4000-8000-000000000000', f2 = path.join(proj, id2 + '.jsonl'); fs.writeFileSync(f2, user('x', 1));
	mirrorAgentName(id2, '/m', 'work', 'Nope'); assert.equal(fs.readFileSync(f2, 'utf8'), user('x', 1));
});
test('moveSync: file and folder', () => {
	const a = file('mv1', 'data'); moveSync(a, path.join(D, 'mv2')); assert.equal(fs.readFileSync(path.join(D, 'mv2'), 'utf8'), 'data'); assert.ok(!fs.existsSync(a));
	fs.mkdirSync(path.join(D, 'dir1')); fs.writeFileSync(path.join(D, 'dir1', 'x'), '1'); moveSync(path.join(D, 'dir1'), path.join(D, 'dir2')); assert.equal(fs.readFileSync(path.join(D, 'dir2', 'x'), 'utf8'), '1');
});
test('isAppSession and projectName', () => {
	assert.equal(isAppSession('01234567-0123-5123-8123-0123456789ab'), true);
	assert.equal(isAppSession('01234567-0123-4123-8123-0123456789ab'), false);
	assert.equal(projectName(''), '');
	assert.equal(projectName(os.homedir()), 'Home');
	assert.equal(projectName(path.join(os.homedir(), 'projects', 'foo', 'bar')), 'foo');
	assert.equal(projectName('/srv/thing'), 'thing');
	setScratch('/tmp/scr'); assert.equal(projectName('/tmp/scr'), 'Scratch');
});
