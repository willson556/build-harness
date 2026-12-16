#!/usr/bin/env bash
# Installs the build host runner (host mode) for this user and pins the claude it runs.
#
#   runner/install-runner.sh [options] <image | path>
#
#   <image>  a build image (e.g. ghcr.io/OWNER/build:1.2): the SDK's bundled claude is copied out of it, so the
#            host runs exactly the CLI that image's SDK expects. Re-run after every image upgrade.
#   <path>   instead: a claude binary, an app/node_modules dir, or an app dir that has node_modules.
#
#   --prefix DIR      where build-runner and claude go          (default ~/.local/share/build)
#   --bin-dir DIR     where the pinned claude goes instead       (default: PREFIX; install.sh passes <install>/runner/bin,
#                     where the updater replaces it with each new image's claude: docs/features/packaging.md "Claude Code version")
#   --socket PATH     the socket the unit serves                (default $XDG_RUNTIME_DIR/build-runner/sock)
#   --unit-name NAME  systemd user unit name, without .service  (default build-runner)
#   --no-systemd      only copy the files (no unit, no daemon-reload/enable)
#   --bin-path P      in-image path of claude, if not the usual one
#
# Writes PREFIX/build-runner, BIN_DIR/claude and ~/.config/systemd/user/NAME.service, then
# `systemctl --user daemon-reload && systemctl --user enable --now NAME` (restart if it was running).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PREFIX=$HOME/.local/share/build
SOCKET=
BIN_DIR=
UNIT=build-runner
SYSTEMD=1
BIN_PATH=
SRC=
APP_DIR=/opt/build/app   # docker/Dockerfile WORKDIR

die() { echo "install-runner: $*" >&2; exit 1; }
usage() { sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
while (($#)); do
	case $1 in
		--prefix) PREFIX=${2:?}; shift 2 ;;
		--socket) SOCKET=${2:?}; shift 2 ;;
		--bin-dir) BIN_DIR=${2:?}; shift 2 ;;
		--unit-name) UNIT=${2:?}; shift 2 ;;
		--no-systemd) SYSTEMD=0; shift ;;
		--bin-path) BIN_PATH=${2:?}; shift 2 ;;
		-h|--help) usage ;;
		-*) die "unknown option $1" ;;
		*) [[ -z $SRC ]] || die "one image or path, please"; SRC=$1; shift ;;
	esac
done
[[ -n $SRC ]] || usage
[[ $UNIT =~ ^[A-Za-z0-9@_.-]+$ ]] || die "bad unit name: $UNIT"
command -v python3 >/dev/null || die "python3 is needed on the host (the runner is stdlib-only Python 3)"
PREFIX=$(realpath -m "$PREFIX")
BIN_DIR=$(realpath -m "${BIN_DIR:-$PREFIX}")
[[ -z $SOCKET ]] || SOCKET=$(realpath -m "$SOCKET")

case $(uname -m) in x86_64|amd64) ARCH=x64 ;; aarch64|arm64) ARCH=arm64 ;; *) die "unsupported CPU $(uname -m)" ;; esac
PKG=@anthropic-ai/claude-agent-sdk-linux-$ARCH

mkdir -p "$PREFIX" "$BIN_DIR"
tmp=$(mktemp "$BIN_DIR/.claude.XXXXXX"); trap 'rm -f "$tmp"' EXIT

# 1. the pinned claude
if [[ -e $SRC ]]; then
	if [[ -f $SRC ]]; then from=$SRC
	elif [[ -f $SRC/$PKG/claude ]]; then from=$SRC/$PKG/claude              # a node_modules dir
	elif [[ -f $SRC/node_modules/$PKG/claude ]]; then from=$SRC/node_modules/$PKG/claude   # an app dir
	elif [[ -f $SRC/app/node_modules/$PKG/claude ]]; then from=$SRC/app/node_modules/$PKG/claude   # a checkout
	else die "no $PKG/claude under $SRC"; fi
	cp -L "$from" "$tmp"
	echo "claude from $from"
else
	command -v docker >/dev/null || die "$SRC is not a path, and docker is not installed to read it as an image"
	docker image inspect "$SRC" >/dev/null 2>&1 || docker pull "$SRC" >/dev/null || die "no such image: $SRC"
	img_arch=$(docker image inspect -f '{{.Architecture}}' "$SRC")
	case $img_arch in amd64) [[ $ARCH == x64 ]] ;; arm64) [[ $ARCH == arm64 ]] ;; *) false ;; esac || die "image is $img_arch, this host is $(uname -m)"
	in_image=${BIN_PATH:-$APP_DIR/node_modules/$PKG/claude}
	cid=$(docker create "$SRC")
	trap 'rm -f "$tmp"; docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
	docker cp -L "$cid:$in_image" "$tmp" || die "could not copy $in_image out of $SRC (try --bin-path)"
	echo "claude from $SRC:$in_image"
fi
chmod 755 "$tmp"
ver=$("$tmp" --version 2>/dev/null) || die "the copied claude does not run on this host"
mv -f "$tmp" "$BIN_DIR/claude"
echo "pinned $BIN_DIR/claude ($ver)"

# 2. the runner
install -m 755 "$HERE/build-runner" "$PREFIX/build-runner"
echo "runner $PREFIX/build-runner"

# 3. the unit
if ((SYSTEMD)); then
	command -v systemctl >/dev/null || die "no systemctl: use --no-systemd and start $PREFIX/build-runner yourself"
	dir=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user; mkdir -p "$dir"
	exec_start="$PREFIX/build-runner --socket ${SOCKET:-%t/build-runner/sock} --claude-bin $BIN_DIR/claude"
	sed -e "s|^ExecStart=.*|ExecStart=$exec_start|" -e "s|^Documentation=.*|Documentation=file://$PREFIX/build-runner|" \
		"$HERE/build-runner.service" >"$dir/$UNIT.service"
	echo "unit $dir/$UNIT.service"
	systemctl --user daemon-reload
	if systemctl --user is-active -q "$UNIT"; then systemctl --user restart "$UNIT"; else systemctl --user enable --now "$UNIT"; fi
	systemctl --user is-enabled -q "$UNIT" || systemctl --user enable "$UNIT"
	loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q yes || echo "note: without lingering (loginctl enable-linger $USER) the runner stops when you log out" >&2
	sock=${SOCKET:-${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/build-runner/sock}
	for _ in $(seq 50); do [[ -S $sock ]] && break; sleep 0.1; done
	[[ -S $sock ]] || die "$UNIT started but $sock did not appear (journalctl --user -u $UNIT)"
	echo "running: CLAUDE_RUNNER=$sock"
	# only now that the unit runs the copy in BIN_DIR: an older unit may still have pointed at this one
	[[ $BIN_DIR == "$PREFIX" || ! -e $PREFIX/claude ]] || { rm -f "$PREFIX/claude"; echo "removed the old copy at $PREFIX/claude"; }
else
	echo "files only; start it with: $PREFIX/build-runner --claude-bin $BIN_DIR/claude${SOCKET:+ --socket $SOCKET}"
fi
