// Stubbed-page boot check (no server): node test/smoke-stub.mjs
// The page boots from app/public through page-stub.mjs with no console or page errors, the sidebar paints from a stub
// /api/sessions, and a chat opens from a stub event stream and shows a streamed reply.
import { launch, ctx, check, summary, waitFor } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '11111111-2222-4333-8444-bbbbbbbbbbbb';
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Smoke chat', since: null, activity: null };
const row = (id, title, last) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Smoke chat', Date.now()), row(B, 'Another chat', Date.now() - 60000)] },
				[`/api/sessions/${A}`]: { status },
				[`/api/sessions/${A}/older`]: { events: [], older: 0 },
			},
			streams: {
				'/api/feed': [{ t: 'version', version: 'test' }],
				[`/api/sessions/${A}/events`]: [HELLO, { t: 'caughtup' }],
			},
		});
		await page.goto(stub.url());
		const rows = await waitFor(() => page.locator('#sessions .srow').count().then((n) => n >= 2 && n), { timeout: 8000 });
		check(`${kind}: the sidebar paints both stub sessions`, rows === 2, `rows ${rows}`);
		check(`${kind}: the first row carries its title`, /Smoke chat/.test(await page.locator('#sessions .srow').first().innerText().catch(() => '')));
		await page.goto(stub.url(`#/s/${A}`));
		check(`${kind}: the chat opens its event stream`, Boolean(await waitFor(async () => (await stub.streams()).some((u) => u.includes(`/api/sessions/${A}/events`)), { timeout: 8000 })));
		await stub.push(`/api/sessions/${A}/events`, { t: 'user', uuid: 'u1', seq: 1, text: 'hello from the stub' });
		await stub.push(`/api/sessions/${A}/events`, { t: 'assistant', uuid: 'a1', seq: 2, blocks: [{ type: 'text', text: 'A **stubbed** reply.' }] });
		const shown = await waitFor(() => page.locator('#log').innerText().then((t) => /hello from the stub/.test(t) && /stubbed reply/.test(t)), { timeout: 8000 });
		check(`${kind}: pushed messages render in the chat`, Boolean(shown), (await page.locator('#log').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120));
		check(`${kind}: no console or page errors`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
await browser.close();
summary();
