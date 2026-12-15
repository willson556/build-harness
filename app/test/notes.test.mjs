// node test/notes.test.mjs — the CLI's <task-notification> message parsed into the "In the background" line; pure.
import { taskNotification } from '../lib/chat.mjs';
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const real = `<task-notification>
<task-id>a2d370df248a97ee0</task-id>
<tool-use-id>toolu_018CNWAZmxvV1N3fXiEi7fyv</tool-use-id>
<output-file>/tmp/claude-1000/-home-sean/baef5909/tasks/a2d370df248a97ee0.output</output-file>
<status>completed</status>
<summary>Agent "Survey ML researcher websites" finished</summary>
<note>A task-notification fires each time this agent stops with no live background children of its own.</note>
<result>Research is complete (25 fetches, 1 search; \`joschu.net\` refused the connection twice).
Here is the report.</result>
</task-notification>`;
const t = taskNotification(real);
check('status, summary and result come out of a real notification', t.status === 'completed' && t.summary === 'Agent "Survey ML researcher websites" finished' && /^Research is complete/.test(t.result) && /Here is the report\.$/.test(t.result) && t.taskId === 'a2d370df248a97ee0', JSON.stringify(t).slice(0, 160));
const bare = taskNotification('<task-notification>\n<task-id>x1</task-id>\n<status>failed</status>\n</task-notification>');
check('a notification without summary or result still yields its status', bare.status === 'failed' && bare.summary === '' && bare.result === '' && bare.taskId === 'x1', JSON.stringify(bare));
check('no status at all reads as completed', taskNotification('<task-notification><summary>done</summary></task-notification>').status === 'completed');
const long = taskNotification(`<task-notification><status>completed</status><result>${'x'.repeat(10_000)}</result></task-notification>`);
check('a long result is clipped, with a note of how much is missing', long.result.length < 4200 && /more characters\)$/.test(long.result), String(long.result.length));
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
