/* One name for every place outside this machine (Ben, 2026-11-19: "represent elsewhere and web locations more consistently.
   Network locations should show the same way ... Cluster similar locations together").

   The visualizer used to name the same place in up to three ways: remoteOf() in lib/viz.mjs wrote places elsewhere as
   `@<where>:<path>` (`@web:www.office.com/x`, `@Gmail:search_threads`, `@work-mac:/Users/…`), netOf() named each
   network call by its site (`office.com`, `Gmail` → `mail.google.com`, `work-maclocal`), and the socket scan named far
   ends by reverse DNS (`work-mac.corp.internal`, `192.168.1.42`). placeOf() turns any of those into
     { key, name, group, kind }
   key   = the place, the same whichever way it was reached (`office.com`, `work-mac`);
   name  = how to show it;
   group = the cluster it is drawn in (`Microsoft`, `Google`, `work`, `This network`, …);
   kind  = 'web' | 'machine' | 'service' | 'lan'. */

// several sites of one company are one cluster: [test on the site or service name, cluster]
const BRANDS = [
	[/(^|\.)(google|googleapis|gstatic|googleusercontent|youtube|ggpht|withgoogle)\.[a-z.]+$|^(gmail|google( [a-z]+)*|youtube)$/i, 'Google'],
	[/(^|\.)(microsoft|office|office365|live|outlook|sharepoint|onedrive|bing|azure|windows|msft|skype|teams)\.[a-z.]+$|\.microsoft$|^(microsoft( [a-z0-9]+)*|outlook|teams|sharepoint)$/i, 'Microsoft'],
	[/(^|\.)(atlassian|jira|confluence|bitbucket|trello)\.[a-z.]+$|^(atlassian( [a-z]+)*|jira|confluence)$/i, 'Atlassian'],
	[/(^|\.)(slack|slack-edge|slackb)\.com$|^slack$/i, 'Slack'],
	[/(^|\.)(github|githubusercontent|githubassets)\.com$|^(github|git remote)$/i, 'GitHub'],
	[/(^|\.)(anthropic|claude)\.(com|ai)$|^(claude( [a-z]+)*|anthropic( api)?)$/i, 'Anthropic'],
	[/(^|\.)(apple|icloud|mzstatic)\.com$/i, 'Apple'], // not the apple-notes or apple-messages MCP servers: those run on the Mac
	[/(^|\.)(zoom)\.(us|com)$|^zoom( [a-z]+)*$/i, 'Zoom'],
	[/(^|\.)(notion)\.(so|com|site)$|^notion$/i, 'Notion'],
	[/(^|\.)linear\.app$|^linear$/i, 'Linear'],
	[/(^|\.)(npmjs)\.(com|org)$|^npm$/i, 'npm'],
	[/(^|\.)(pypi\.org|pythonhosted\.org)$|^pypi$/i, 'PyPI'],
	[/(^|\.)robinhood\.com$|^robinhood/i, 'Robinhood'],
	[/^web search$|(^|\.)duckduckgo\.com$/i, 'Search'],
];
// a claude.ai connector or MCP server named by its service, to the site it stands for
const SERVICE_SITE = { gmail: 'mail.google.com', 'google calendar': 'calendar.google.com', 'google drive': 'drive.google.com', 'microsoft 365': 'office.com',
	slack: 'app.slack.com', notion: 'notion.so', linear: 'linear.app', github: 'github.com', 'claude docs': 'claude.ai' };
const SITE_ALIAS = { github: 'github.com', npm: 'npmjs.com', pypi: 'pypi.org', 'anthropic api': 'api.anthropic.com' };
const PUBLIC_TLD = /\.(com|net|org|io|dev|app|ai|co|so|us|uk|de|me|tv|info|biz|click|edu|gov|cloud|site|xyz|microsoft|google)$/i;
const PRIVATE_SUFFIX = /\.(lan|local|localdomain|home|internal|intranet|corp|tailnet|ts\.net)$/i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
export const isPrivateIp = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip || '');

// the site of a host: lower case, no port, no leading www.
export const siteKey = (host) => String(host || '').trim().toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');
// the domain a site belongs to (two labels; three under co.uk-like second levels)
export function domainOf(host) {
	const h = siteKey(host); if (IPV4.test(h) || !h.includes('.')) return h;
	const p = h.split('.'); const n = p.length >= 3 && /^(co|com|org|net|ac|gov|edu)$/.test(p.at(-2)) && p.at(-1).length === 2 ? 3 : 2;
	return p.slice(-n).join('.');
}
// a machine's own name: no private suffix (.lan, .internal, .corp.internal …), no user@, no trailing "local"
export function machineKey(name) {
	let h = String(name || '').trim().toLowerCase().replace(/^[^@]*@/, '').replace(/:\d+$/, '').replace(/\/\d+$/, '');
	if (IPV4.test(h)) return h;
	if (PRIVATE_SUFFIX.test(h) || (!PUBLIC_TLD.test(h) && h.includes('.'))) h = h.split('.')[0];
	if (/^[a-z][\w-]*\d[\w-]*?local$/.test(h)) h = h.replace(/local$/, ''); // a tunnel named after its machine ("work-maclocal")
	return h;
}
// machines of one family: the name without its number or last part ("work-mac01" → "work-mac", "dev-laptop" → "dev")
function machineFamily(k) {
	if (IPV4.test(k)) return null;
	const m = /^([a-z]+?)[-_]?\d+$/.exec(k) || /^([a-z]{2,}?)[-_]/.exec(k);
	return m ? m[1] : null;
}

/* kind hints: 'web' (a site or URL host), 'machine' (ssh/scp/vstun, a socket's reverse name on the LAN), 'service' (a connector or
   MCP server by name), 'ip' (a bare address); omitted = guessed */
export function placeOf(raw, hint) {
	const s = String(raw ?? '').trim();
	if (!s) return { key: '?', name: '?', group: 'Elsewhere', kind: 'web' };
	const lower = s.toLowerCase();
	if (lower === 'web search') return { key: 'Web search', name: 'Web search', group: 'Search', kind: 'web' };
	if (lower === 'git remote') return { key: 'git remote', name: 'git remote', group: 'GitHub', kind: 'web' };
	if (SITE_ALIAS[lower]) return placeOf(SITE_ALIAS[lower], 'web'); // a site already shown by its name (siteName() in lib/viz.mjs)
	// a service by name (a claude.ai connector or MCP server): its site when one is known, else itself under its company
	if (hint === 'service' || (!hint && !s.includes('.') && /\s/.test(s))) {
		const site = SERVICE_SITE[lower.replace(/^claude ai /, '')];
		if (site) return placeOf(site, 'web');
		const brand = BRANDS.find(([re]) => re.test(lower))?.[1];
		return { key: s, name: s, group: brand || s, kind: 'service', ...(brand ? { brand: true } : {}) };
	}
	const host = lower.replace(/^[a-z]+:\/\//, '').split('/')[0].replace(/^[^@]*@/, '');
	if (IPV4.test(host.replace(/:\d+$/, ''))) {
		const ip = host.replace(/:\d+$/, ''), priv = isPrivateIp(ip);
		return { key: ip, name: ip, group: priv ? 'This network' : 'Elsewhere', kind: priv ? 'lan' : 'web' };
	}
	// a public name is a site, whichever way it was reached (ssh git@github.com is GitHub); anything else is a machine
	const pub = host.includes('.') && PUBLIC_TLD.test(host) && !PRIVATE_SUFFIX.test(host);
	if (!pub) { const k = machineKey(host), fam = machineFamily(k); return { key: k, name: k, group: fam || 'Machines', kind: 'machine' }; }
	const key = siteKey(host), brand = BRANDS.find(([re]) => re.test(key))?.[1];
	return { key, name: key, group: brand || domainOf(key), kind: 'web' };
}

/* Clusters for a list of places: groups of one stay as they are; a family of machines with one member is filed under
   "Machines". Answers Map<group, places[]> in a stable order: this network and machines first, then the rest by name. */
export function clusterPlaces(places) {
	const by = new Map();
	for (const p of places) { if (!by.has(p.group)) by.set(p.group, []); by.get(p.group).push(p); }
	for (const [g, list] of [...by]) if (list.length === 1 && list[0].kind === 'machine' && g !== 'Machines') { by.delete(g); if (!by.has('Machines')) by.set('Machines', []); by.get('Machines').push(...list.map((p) => ({ ...p, group: 'Machines' }))); }
	const rank = (g, l) => (g === 'This network' ? 0 : l[0]?.kind === 'machine' ? 1 : 2);
	return new Map([...by].sort(([a, x], [b, y]) => rank(a, x) - rank(b, y) || a.localeCompare(b)));
}
