// The AskUserQuestion tool result, as Claude Code writes it, read back into answers + notes (chat.mjs parseAnswers).
// Wordings copied from the 2.1.274 binary: "Your questions have been answered: …" (plain picks) and
// "The user answered: …" (when any answer carries a note, or is not one of the options).
import { parseAnswers, answersText } from '../lib/chat.mjs';
let failed = 0;
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const check = (name, got, want) => { const ok = eq(got, want); if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`); };

check('two plain answers',
	parseAnswers('Your questions have been answered: "Tabs or spaces?"="Spaces", "Deploy now?"="Yes, commit (Recommended)". You can now continue with these answers in mind.'),
	{ answers: { 'Tabs or spaces?': 'Spaces', 'Deploy now?': 'Yes, commit (Recommended)' } });
check('a note on one answer, none on the other',
	parseAnswers('The user answered: "Tabs or spaces?"="Spaces" notes: four wide, please, "Deploy now?"="Yes". Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.'),
	{ answers: { 'Tabs or spaces?': 'Spaces', 'Deploy now?': 'Yes' }, notes: { 'Tabs or spaces?': 'four wide, please' } });
check('a note with a period and a comma inside, on the last answer',
	parseAnswers('The user answered: "Which fruit?"="Banana" notes: Ripe ones, not green. Thanks. Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.'),
	{ answers: { 'Which fruit?': 'Banana' }, notes: { 'Which fruit?': 'Ripe ones, not green. Thanks' } });
check('no option picked but a note left',
	parseAnswers('The user answered: "Which fruit?"=(no option selected) notes: none of these. Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.'),
	{ answers: { 'Which fruit?': '' }, notes: { 'Which fruit?': 'none of these' } });
check('a preview annotation is skipped, its note kept',
	parseAnswers('The user answered: "Layout?"="B" selected preview:\n<div>mock</div> notes: tighter. Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.'),
	{ answers: { 'Layout?': 'B' }, notes: { 'Layout?': 'tighter' } });
check('a "Something else" answer that is not an option',
	parseAnswers('The user answered: "Tabs or spaces?"="neither, use a formatter". Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.'),
	{ answers: { 'Tabs or spaces?': 'neither, use a formatter' } });
check('our own wording when a note about the answers as a whole was added (response replaces the CLI summary)',
	parseAnswers('The user responded: "Tabs or spaces?"="Spaces" notes: four wide, never two, "Deploy now?"="Yes". About the answers as a whole: thanks for asking, kestrel. Read the answers and the note carefully: they may ask for changes or that you not proceed. Follow what they say.'),
	{ answers: { 'Tabs or spaces?': 'Spaces', 'Deploy now?': 'Yes' }, notes: { 'Tabs or spaces?': 'four wide, never two' }, note: 'thanks for asking, kestrel' });
check('answersText lays answers out the way the CLI does',
	answersText([{ question: 'A?' }, { question: 'B?' }, { question: 'C?' }], { 'A?': 'x', 'C?': '' }, { 'A?': { notes: 'n1' }, 'C?': { notes: 'n3' } }),
	'"A?"="x" notes: n1, "C?"=(no option selected) notes: n3');
check('unrelated text yields nothing', parseAnswers('The user did not answer the questions.'), { answers: {} });
console.log(failed ? `${failed} FAILED` : 'all passed'); process.exit(failed ? 1 : 0);
