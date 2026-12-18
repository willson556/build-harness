// What the updater refuses to run (audit 2026-12-16, H1): the compose files of a release bundle come from the network, and the updater runs
// `docker compose up -d` on them as root with the Docker socket, so a bundle that asks for more than the shipped files ever do is refused BEFORE
// it is laid over the install. Input is `docker compose config --format json` of the staged files (every profile, the install's own .env):
// compose has already merged the files, expanded every ${VAR} and made bind sources absolute, so this reads one plain structure.
// Refused: privileged, cap_add, host pid/ipc/uts/network/userns/cgroup, devices, unconfined security_opt, a bind (or a local-driver volume bound
// to a folder) whose source is outside the allowed folders, the Docker socket in any service but `updater`, and any image that is not ours, caddy, tailscale/tailscale or cloudflare/cloudflared pinned by digest (the opt-in remote-access sidecars, 2026-12-18).
import path from 'node:path';

// the .env keys that name a host folder the shipped compose files mount (install.sh / install.ps1 write them; .env.example lists them)
export const PATH_KEYS = ['BUILD_INSTALL_DIR', 'BUILD_DATA_DIR', 'BUILD_PROJECTS_DIR', 'BUILD_SCRATCH_DIR', 'DATA_HOST_DIR', 'HOME_HOST_DIR', 'PROJECTS_HOST_DIR', 'HOST_CLAUDE_PROJECTS', 'BUILD_WIN_PROJECTS_DIR'];
const SOCKETS = new Set(['/var/run/docker.sock', '/run/docker.sock']);
// compose.host.yaml mounts ${HOME}/.claude and ${XDG_RUNTIME_DIR}/build-runner: folders under a variable the install's .env does not hold
const SHAPES = [/\/\.claude(\/projects)?$/, /\/build-runner$/];

const norm = (p) => {
	let s = String(p).replace(/\\/g, '/');
	const win = /^[A-Za-z]:\//.test(s);
	s = path.posix.normalize(s).replace(/\/+$/, '') || '/';
	return win ? s.toLowerCase() : s;
};
const inside = (p, root) => p === root || p.startsWith(root === '/' ? '/' : `${root}/`);
// "ghcr.io/o/x-app:tag@sha256:..." -> "ghcr.io/o/x-app"
export const imageRepo = (ref) => { let r = String(ref).split('@')[0]; const slash = r.lastIndexOf('/'); const colon = r.lastIndexOf(':'); if (colon > slash) r = r.slice(0, colon); return r; };
const CADDY = new Set(['caddy', 'docker.io/caddy', 'docker.io/library/caddy', 'library/caddy', 'index.docker.io/library/caddy']);
// the opt-in remote-access sidecars (Ben, 2026-12-18: "Both, as options"; compose profiles tailscale / cloudflare), every spelling imageRepo() may give
// (compose.tailscale.yaml / compose.cloudflare.yaml, in COMPOSE_FILE only when turned on); third-party images, so only as the signed bundle
// pins them: by digest (release.sh pin_sidecars), never a tag that could move (review of the updater break, 2026-12-18)
const SIDECARS = new Set(['tailscale/tailscale', 'docker.io/tailscale/tailscale', 'index.docker.io/tailscale/tailscale', 'cloudflare/cloudflared', 'docker.io/cloudflare/cloudflared', 'index.docker.io/cloudflare/cloudflared']);
const PINNED = /@sha256:[0-9a-f]{64}$/;
// the repositories a release's compose may use: the updater's own image (an -app image) and its -voice sibling, and caddy
export function allowedRepos(ownImage) {
	const own = imageRepo(ownImage || ''), set = new Set();
	if (own && /-app$/.test(own)) { set.add(own); set.add(own.replace(/-app$/, '-voice')); } else if (own) set.add(own);
	return set;
}
// folders a bind may come from: the install folder, and the absolute ones in the install's own .env (relative ones are inside the install folder)
export function allowedRoots(installDir, envText) {
	const roots = [norm(installDir)];
	for (const k of PATH_KEYS) {
		const m = new RegExp(`^${k}=(.*)$`, 'm').exec(String(envText || '')); if (!m) continue;
		const v = m[1].trim().replace(/^(["'])(.*)\1$/, '$2');
		if (/^(\/|[A-Za-z]:[\\/])/.test(v)) roots.push(norm(v));
	}
	return roots;
}
export function checkCompose(cfg, { installDir, envText = '', ownImage = '' }) {
	const bad = [], roots = allowedRoots(installDir, envText), repos = allowedRepos(ownImage);
	const bindOk = (src) => { const n = norm(src); return roots.some((r) => inside(n, r)) || SHAPES.some((re) => re.test(n)); };
	const services = cfg?.services;
	if (!services || typeof services !== 'object' || !Object.keys(services).length) return ['the compose files define no services'];
	for (const [name, sv] of Object.entries(services)) {
		const no = (what) => bad.push(`service ${name}: ${what}`);
		if (sv.privileged) no('privileged');
		if (Array.isArray(sv.cap_add) && sv.cap_add.length) no(`cap_add ${sv.cap_add.join(',')}`);
		for (const k of ['pid', 'ipc', 'uts', 'network_mode', 'userns_mode', 'cgroup']) if (String(sv[k] || '').toLowerCase() === 'host') no(`${k}: host`);
		if (Array.isArray(sv.devices) && sv.devices.length) no('devices');
		// another service's volumes (the updater's Docker socket) or its namespaces, borrowed without a bind entry (review 2026-12-16)
		if (Array.isArray(sv.volumes_from) && sv.volumes_from.length) no(`volumes_from ${sv.volumes_from.join(',')}`);
		for (const k of ['pid', 'ipc', 'network_mode']) if (/^(container|service):/i.test(String(sv[k] || ''))) no(`${k}: ${sv[k]}`);
		if (Array.isArray(sv.device_cgroup_rules) && sv.device_cgroup_rules.length) no('device_cgroup_rules');
		for (const o of sv.security_opt || []) if (/unconfined|label[=:]disable/i.test(String(o))) no(`security_opt ${o}`);
		if (sv.sysctls && Object.keys(sv.sysctls).some((k) => !/^net\./.test(k))) no('a sysctl outside net.*');
		if (!sv.image) no('no image (a service must name one of ours)');
		else if (SIDECARS.has(imageRepo(sv.image))) { if (!PINNED.test(String(sv.image))) no(`image ${sv.image}: the tailscale and cloudflared sidecars are allowed only pinned by digest (name:tag@sha256:...), as a release's bundle has them`); }
		else if (!repos.has(imageRepo(sv.image)) && !CADDY.has(imageRepo(sv.image))) no(`image ${sv.image} is not one of ours, caddy, tailscale/tailscale or cloudflare/cloudflared`);
		for (const v of sv.volumes || []) {
			if (v.type !== 'bind') continue;
			const src = String(v.source || '');
			if (SOCKETS.has(norm(src))) { if (name !== 'updater') no(`mounts the Docker socket (${src})`); continue; }
			if (!bindOk(src)) no(`mounts ${src}, outside the install folder and the folders in .env`);
		}
	}
	// a named volume of the local driver can be a bind in disguise (driver_opts device + o=bind)
	for (const [name, vol] of Object.entries(cfg.volumes || {})) {
		const dev = vol?.driver_opts?.device;
		if (dev && String(vol.driver_opts.o || '').includes('bind') && !bindOk(dev)) bad.push(`volume ${name}: bound to ${dev}, outside the install folder and the folders in .env`);
	}
	for (const kind of ['secrets', 'configs']) for (const [name, o] of Object.entries(cfg[kind] || {})) if (o?.file && !bindOk(o.file)) bad.push(`${kind.slice(0, -1)} ${name}: reads ${o.file}, outside the install folder`);
	return bad;
}
