#!/bin/sh
# Client smoke, run in parallel by test/smoke-run.mjs (the details are in its header). The same checks as always: syntax of every public JS
# file, then 21 stubbed-page scripts (boot, boot order, views, cards, viewer, theme and Markdown, sheets, activity and subagents, conversation
# and meeting mode, the message box and its swipe-up send, sidebar, transcript, the open chat's session (phone, desktop), shell (desktop, phone) and find/self-update/lock/
# restart pill) and 5
# scripted-backend e2e scripts that need no server. Needs Playwright (the main checkout's app/node_modules, or PLAYWRIGHT_DIR) and a headless Chromium.
# Takes about 2 to 3 minutes on an idle server; give it a 10 minute timeout. SMOKE_JOBS=1 (one at a time, 11 minutes): 15 minutes, in the background.
# Usage: sh test/smoke.sh   (npm run smoke). `npm run smoke -- --changed` runs only the checks the files changed against master need
# (test/scope.mjs; the full list when a file the whole page shares changed), SMOKE_ONLY=a,b only those by name. Prints each check's block in list order, with its time; the last line is "smoke: all passed" or "smoke: FAILED" (exit 0 / 1).
# SMOKE_JOBS=n checks at once (default from CPUs and free memory, at most 8; SMOKE_JOBS=1 = one at a time), SMOKE_TIMEOUT_S=200 per check,
# SMOKE_KEEP=1 keeps the run's scratch folder (screenshots), SMOKE_TMP is each check's own scratch folder. Two runs at once are safe.
cd "$(dirname "$0")/.." || exit 1
exec node test/smoke-run.mjs "$@"
