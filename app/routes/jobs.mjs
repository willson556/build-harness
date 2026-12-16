// Scheduled jobs (Ben, 2026-11-17): cjob's jobs, their runs and logs; run / stop / pause / resume / edit job.toml (lib/jobs.mjs).
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json, body, HttpError } from '../lib/http.mjs';
import { markJobChat } from '../lib/job-chats.mjs';

export function jobsRoutes({ jobs, jobTimes, JOB_NAME, chat, accounts = [], notifier = null }) {
	const where = { name: JOB_NAME };
	return [
		['GET', '/api/jobs', async ({ res }) => json(res, 200, await jobs.list())],
		['POST', '/api/jobs/calendar', async ({ req, res }) => { const b = await body(req); return json(res, 200, { times: await jobTimes([String(b.expr || '').slice(0, 200)].filter(Boolean), 3) }); }],
		// `build-job exec` (a run started by a systemd timer, no server) tells the page a run started or ended: {t:'jobs'} on the feed
		['POST', '/api/jobs/poke', async ({ res }) => { jobs.onChange?.(); return json(res, 200, { ok: true }); }],
		// `build-job exec` and jobs-parity (no server of their own): a job's push goes through the router, JOBS_NOTIFY=0 = none
		['POST', '/api/jobs/push', async ({ req, res, who }) => {
			if (!who.ctl) throw new HttpError(403, 'only on the control socket');
			const b = await body(req); const args = Array.isArray(b.args) ? b.args.map((a) => String(a)).slice(0, 12) : [];
			if (!args.length || !notifier) throw new HttpError(400, 'args required');
			const n = await notifier.external(args, { kind: b.failed ? 'failed' : 'done', why: 'job push', sw: 'JOBS_NOTIFY' });
			return json(res, 200, { ok: true, reached: n });
		}],
		// `build-job exec` after an ok claude run: file its transcript under Archived, origin 'job' (lib/job-chats.mjs)
		['POST', '/api/jobs/chat-mark', async ({ req, res, who }) => { if (!who.ctl) throw new HttpError(403, 'only on the control socket'); const b = await body(req); return json(res, 200, { ok: true, changed: await markJobChat(chat, accounts, b) }); }],
		['POST', '/api/jobs/check', async ({ req, res }) => { const b = await body(req); return json(res, 200, await jobs.validate(String(b.name || ''), String(b.toml || ''))); }],
		['GET', '/api/jobs/:name', async ({ res, params }) => json(res, 200, await jobs.detail(params.name)), { where }],
		['GET', '/api/jobs/:name/log/**', async ({ res, url, params }) => { const f = url.searchParams.get('from'); return json(res, 200, await jobs.log(params.name, url.searchParams.get('run') || '', f == null ? null : Number(f))); }, { where }],
		['POST', '/api/jobs/:name/:action', async ({ req, res, params }) => { const b = await body(req); return json(res, 200, await jobs.act(params.name, params.action, b)); }, { where }],
	];
}
