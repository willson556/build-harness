#!/usr/bin/env bash
# Would the updaters already out there take this bundle? (the 2026-12-18 break: 2026.12.18-2 and -3 put the Tailscale and Cloudflare
# services in compose.yaml, and the updater of 2026.12.17-1, which checks every service of the files in COMPOSE_FILE against its own
# allow-list, refused every update from then on.)
#
#   scripts/update-compat.sh BUNDLE_DIR OWN_IMAGE [--self] [IMAGE ...]
#
#   BUNDLE_DIR  an unpacked release bundle (compose*.yaml, docker/)
#   OWN_IMAGE   the app image the updater runs as (ghcr.io/OWNER/NAME-app:anything): the repositories its check allows follow from it
#   IMAGE ...   published app images (ghcr.io/OWNER/NAME-app:VERSION, pulled when missing): each one's OWN lib/compose-check.mjs, run inside
#               it, checks the bundle the way that release's updater does (`docker compose config --profile '*'` over the files of
#               COMPOSE_FILE, the install's .env), for every COMPOSE_FILE the installers write
#   --self      also this tree's app/lib/compose-check.mjs (the updater this bundle ships), with the tunnel files added as an install that
#               turned them on has them
# Exit 0 = every check passed; 1 = a refusal or a compose that does not load (printed); 2 = a check could not run (no docker, no image,
# an image without lib/compose-check.mjs).
set -uo pipefail
BUNDLE=${1:?bundle dir}; OWN=${2:?own image}; shift 2
SELF=0; IMAGES=()
for a in "$@"; do if [[ $a == --self ]]; then SELF=1; else IMAGES+=("$a"); fi; done
HERE=$(cd "$(dirname "$0")/.." && pwd)
command -v docker >/dev/null && docker compose version >/dev/null 2>&1 || { echo "update-compat: docker compose is needed" >&2; exit 2; }
# the .env an install has (folders as install.sh / install.ps1 write them); the check allows binds from these
ENVV=(PATH="$PATH" HOME=/home/u XDG_RUNTIME_DIR=/run/user/1000 BUILD_HOME=/home/u BUILD_RUNTIME_DIR=/run/user/1000 BUILD_UID=1000 BUILD_GID=1000
	BUILD_DATA_DIR=/home/u/.local/state/build BUILD_PROJECTS_DIR=/home/u/projects HOST_CLAUDE_PROJECTS=/home/u/.claude/projects
	BUILD_WIN_PROJECTS_DIR=C:/Users/u/code BUILD_RUNNER_TOKEN=x ${DOCKER_HOST:+DOCKER_HOST=$DOCKER_HOST})
ENVT=$(printf '%s\n' BUILD_DATA_DIR=/home/u/.local/state/build BUILD_PROJECTS_DIR=/home/u/projects HOST_CLAUDE_PROJECTS=/home/u/.claude/projects BUILD_WIN_PROJECTS_DIR=C:/Users/u/code)
# every COMPOSE_FILE the installers write (install.sh: default, host, history, + remote; install.ps1: windows with history / host)
BASE=(compose.yaml compose.yaml:compose.host.yaml compose.yaml:compose.history.yaml compose.yaml:compose.remote.yaml compose.yaml:compose.host.yaml:compose.remote.yaml compose.yaml:compose.history.yaml:compose.remote.yaml
	compose.yaml:compose.windows.yaml compose.yaml:compose.windows.yaml:compose.history-windows.yaml
	compose.yaml:compose.windows.yaml:compose.history-windows.yaml:compose.host-windows.yaml compose.yaml:compose.windows.yaml:compose.remote.yaml
	compose.yaml:compose.windows.yaml:compose.history-windows.yaml:compose.remote.yaml compose.yaml:compose.windows.yaml:compose.history-windows.yaml:compose.host-windows.yaml:compose.remote.yaml)
TUNNELS=(compose.yaml:compose.tailscale.yaml compose.yaml:compose.cloudflare.yaml compose.yaml:compose.host.yaml:compose.tailscale.yaml:compose.cloudflare.yaml
	compose.yaml:compose.windows.yaml:compose.tailscale.yaml:compose.cloudflare.yaml)
CHECK_JS="import {checkCompose} from 'CC'; let s=''; process.stdin.on('data', (d) => s += d).on('end', () => { const b = checkCompose(JSON.parse(s), { installDir: process.env.DIR, envText: process.env.ENVT, ownImage: process.env.OWN }); console.log(b.length ? 'REFUSED (' + b.length + '): ' + b.join('; ') : 'ok'); });"
config() { # config COMBO: the merged compose JSON, as the updater gets it
	local -a args=() fs; local f; IFS=: read -ra fs <<<"$1"
	for f in "${fs[@]}"; do [[ -e $BUNDLE/$f ]] || { echo "MISSING $f"; return 1; }; args+=(-f "$BUNDLE/$f"); done
	env -i "${ENVV[@]}" docker compose --project-directory "$BUNDLE" -p update-compat --profile '*' "${args[@]}" config --format json 2>&1
}
rc=0
in_image() { docker run --rm -i --network none --entrypoint node -e DIR="$BUNDLE" -e ENVT="$ENVT" -e OWN="$OWN" "$1" --input-type=module -e "${CHECK_JS/CC//opt/build/app/lib/compose-check.mjs}"; }
in_tree() { DIR="$BUNDLE" ENVT="$ENVT" OWN="$OWN" node --input-type=module -e "${CHECK_JS/CC/$HERE/app/lib/compose-check.mjs}"; }
run_checks() { # run_checks LABEL RUNNER... -- COMBO...: RUNNER (a command) reads the JSON on stdin and prints ok / REFUSED
	local label=$1 c j out; shift; local -a runner=()
	while [[ $1 != -- ]]; do runner+=("$1"); shift; done; shift
	for c in "$@"; do
		if ! j=$(config "$c"); then echo "  $label $c: does not load: ${j: -300}"; rc=1; continue; fi
		out=$(printf '%s' "$j" | "${runner[@]}" 2>&1 | tail -1)
		if [[ $out == ok ]]; then echo "  $label $c: ok"
		elif [[ $out == REFUSED* ]]; then echo "  $label $c: $out"; rc=1
		else echo "  $label $c: the check did not run: $out"; ((rc)) || rc=2; fi
	done
}
for img in ${IMAGES[@]+"${IMAGES[@]}"}; do
	docker image inspect "$img" >/dev/null 2>&1 || docker pull -q "$img" >/dev/null 2>&1 || { echo "update-compat: could not get $img" >&2; exit 2; }
	# the image's own check file (where the Dockerfile puts the app): its updater imports exactly this
	run_checks "${img##*:}" in_image "$img" -- "${BASE[@]}"
done
((SELF)) && run_checks "this tree" in_tree -- "${BASE[@]}" "${TUNNELS[@]}"
exit $rc
