#!/usr/bin/env bash
# Opt another repo in to the Build-Chat commit trailer: scripts/install-commit-trailer.sh <repo>
# Copies .githooks/prepare-commit-msg into that repo's hooks folder (honours core.hooksPath). Never overwrites a different hook: it says so and stops.
set -euo pipefail
repo="${1:?usage: install-commit-trailer.sh <repo>}"
src="$(cd "$(dirname "$0")/.." && pwd)/.githooks/prepare-commit-msg"
dir="$(git -C "$repo" rev-parse --path-format=absolute --git-path hooks)"
dst="$dir/prepare-commit-msg"
mkdir -p "$dir"
if [[ -e $dst ]] && ! cmp -s "$src" "$dst"; then echo "install-commit-trailer: $dst already exists and differs; merge it by hand" >&2; exit 1; fi
cp "$src" "$dst"; chmod +x "$dst"; echo "installed $dst"
