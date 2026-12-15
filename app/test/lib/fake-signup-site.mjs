// A fake website for the desktop test of generated passwords (test/e2e-vault-generate-desktop.mjs): /signup, /login, /reset, each a
// form with masked password fields, and password rules a real site might have (at most 16 characters, symbols only from "!#"), so the
// test sees a refusal, a retry with another policy, an account, a login and a reset. It keeps sha256 hashes of passwords only, never the
// passwords, and answers /state with those hashes (shortened like the vault test helper) for the test to compare.
import http from 'node:http';
import { createHash } from 'node:crypto';

const h = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:18px sans-serif;margin:0;padding:10px 40px}h1{margin:0}p{margin:6px 0}input{display:block;font-size:18px;margin-top:6px;width:360px;height:30px;box-sizing:border-box}p.msg{font-weight:bold}</style></head><body><h1>${title}</h1>${body}</body></html>`;
// field i sits at a fixed place (FIELD_XY), so the desktop test can click it like Claude would from a screenshot
const field = (name, label, type = 'password', auto = '', focus = false, i = 0) => `<label style="position:absolute;left:40px;top:${130 + 80 * i}px">${label}<input name="${name}" type="${type}" autocomplete="${auto}"${focus ? ' autofocus' : ''}></label>`;
export const FIELD_Y0 = 130, FIELD_DY = 80;
const RULES = 'Passwords: 12 to 16 characters, letters and digits, symbols only ! or #.';
const okRules = (p) => p.length >= 12 && p.length <= 16 && /^[A-Za-z0-9!#]+$/.test(p);

export function startSite(port = 0) {
	const users = new Map(); // username -> hash
	const log = [];
	const srv = http.createServer((req, res) => {
		const u = new URL(req.url, 'http://x');
		const send = (code, html) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); };
		if (req.method === 'GET') {
			if (u.pathname === '/state') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ users: Object.fromEntries(users), log })); }
			if (u.pathname === '/signup') return send(200, page('Create your account', `<p>${RULES}</p><form method="post">${field('user', 'Username', 'text', 'username', false, 0)}${field('new', 'New password', 'password', 'new-password', true, 1)}${field('confirm', 'Confirm password', 'password', 'new-password', false, 2)}<button style="position:absolute;left:40px;top:380px">Create account</button></form>`));
			if (u.pathname === '/login') return send(200, page('Sign in', `<form method="post">${field('user', 'Username', 'text', 'username', true, 0)}${field('pw', 'Password', 'password', 'current-password', false, 1)}<button style="position:absolute;left:40px;top:380px">Sign in</button></form>`));
			if (u.pathname === '/reset') return send(200, page('Change password', `<p>${RULES}</p><form method="post"><input type="hidden" name="user" value="${u.searchParams.get('user') || ''}">${field('old', 'Current password', 'password', 'current-password', true, 0)}${field('new', 'New password', 'password', 'new-password', false, 1)}${field('confirm', 'Confirm new password', 'password', 'new-password', false, 2)}<button style="position:absolute;left:40px;top:380px">Change password</button></form>`));
			return send(404, page('Not found', ''));
		}
		let body = '';
		req.on('data', (d) => { body += d; if (body.length > 1e5) req.destroy(); });
		req.on('end', () => {
			const f = Object.fromEntries(new URLSearchParams(body));
			const result = (title, msg) => { log.push(`${u.pathname}: ${title}`); send(200, page(title, `<p class="msg">${msg}</p>`)); };
			if (u.pathname === '/signup') {
				if (!f.user) return result('Signup failed', 'Username missing.');
				if (f.new !== f.confirm) return result('Signup failed', 'The passwords do not match.');
				if (!okRules(f.new || '')) return result('Signup failed', RULES);
				users.set(f.user, h(f.new)); return result('Account created', `Welcome, ${f.user}. Your account is ready.`);
			}
			if (u.pathname === '/login') return users.get(f.user) && users.get(f.user) === h(f.pw || '') ? result('Signed in', `Hello again, ${f.user}.`) : result('Sign-in failed', 'Wrong username or password.');
			if (u.pathname === '/reset') {
				if (!users.get(f.user) || users.get(f.user) !== h(f.old || '')) return result('Change failed', 'Your current password is wrong.');
				if (f.new !== f.confirm) return result('Change failed', 'The new passwords do not match.');
				if (!okRules(f.new || '')) return result('Change failed', RULES);
				users.set(f.user, h(f.new)); return result('Password changed', 'Your password was changed.');
			}
			send(404, page('Not found', ''));
		});
	});
	return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve({ port: srv.address().port, users, log, close: () => new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }) })));
}
