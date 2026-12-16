# The rules every change keeps

build runs every chat in one process and is used mostly on phones, so it has a few hard rules about speed and structure.
The countable ones are enforced by `scripts/check.sh`; reviewers check the rest with the lists at the end.

## Server

- **The request path is async.** Code reached from a request, a feed listener, a hook or a timer uses `fs.promises` and
  async child processes, never a `*Sync` call. One slow disk (a network mount, a sleeping drive) would freeze every chat.
  The remaining sync calls are counted and the count may only fall. Synchronous reads of build's own small state files
  before the server starts listening are fine.
- **No full rescans per request.** Work that grows with the number of chats or the size of a transcript is incremental:
  an index keyed by size and modification time (`lib/session-index.mjs`), reading the tail of a file from the end, caches
  that keep the last good copy, and one shared scan for concurrent callers. No new timer that does work while no page is open.
- **Small answers.** JSON goes out through `json()` (compressed over 2 KB), static files through `file()`. A feed frame says
  what changed and the page refetches only what it shows.
- **One owner per state file.** One module reads and writes each `DATA_DIR` file; others call its methods. Writes go to a
  temporary file renamed into place (`writeJsonAtomic()`, or one promise chain for an async writer); reads use `readJson()`,
  which sets a corrupt file aside instead of crashing the boot. Saves are debounced and never throw out of a timer.
- **Settings through `lib/config.mjs`.** A new environment variable is read there with a default and a comment, and added
  to `.env.example`. `process.env` reads elsewhere are counted and may only fall. Live-versus-test decisions use `LIVE` /
  `TEST`; anything that reaches outside the machine goes through the notification router (`lib/notify.mjs`) or a similar guarded helper.
- **Endpoints in the route table.** A new endpoint is a row in `app/routes/<group>.mjs`, never a branch in the request
  handler; update `routes.expected.mjs` deliberately (from `app/`, `RECORD=1 node test/routes.test.mjs` prints the observed table to paste in) and say so in the PR.
  Actions a chat must never trigger on its own are `ctl: 'never'`.
- **One protocol.** A new status key, event type or feed frame goes in `lib/protocol.mjs` in the same change
  (`protocol.test.mjs` fails otherwise). Features register for changes with `feed.onPing(fn)`; they never wrap
  `ChatManager` methods or reach into its internals: inject the functions they need.
- **Every `claude` start goes through the runner hooks** (`runnerSpawner()`, `chatSpawner()`, `claudeExec()`), or host
  mode breaks.

## Nothing personal in code

build is installed by people with different domains, networks, folders and names.

- A value that differs per install (a domain, a host name, an address range, a folder, a person's name, an app id) is a
  setting in `lib/config.mjs` with a generic default; empty usually means the feature hides itself.
- Text Claude or the user reads names the user through `USER_NAME` (`lib/site.mjs` helpers), with they/them.
- Examples and test fixtures use `example.com`, `build.example.com`, documentation address ranges (`192.0.2.0/24`,
  `198.51.100.0/24`, `203.0.113.0/24`) and made-up names.
- No secrets, tokens, real hostnames or real email addresses anywhere, including comments, tests and screenshots. The
  release export refuses to publish a tree that contains the maintainer's private values, so a PR that adds one cannot ship.

## Page

- **`app.js` is wiring only** (imports, `initX` calls in boot order, the keyboard map, view routing, the feed handler).
  Its size is ratcheted.
- **New code goes in `public/js/<name>.js`** behind `export function initX(ctx)`. Leaves of pure helpers may export
  functions directly.
- **A module does nothing at load.** Top level: imports and declarations only. Listeners, timers, observers, requests,
  `localStorage` reads and DOM writes happen inside `initX`. `scripts/check-loadtime.mjs` enforces it.
- **Lazy wrappers for later inits.** A function another `initX` returns further down is still in its temporal dead zone
  when an earlier init runs: pass `(...a) => fn(...a)`, never `fn` itself.
- **Reassigned variables through accessors.** If `app.js` reassigns a `let`, pass it as a getter (and setter), never a copy.
- **One `modulepreload` per module** `app.js` imports, and none for a file that does not exist (checked).
- **No inline script** (the CSP forbids it), no bundler, imports as `/js/x.js` or relative paths.
- **Repaint by keyed reconcile.** Debounce feed-driven refetches and skip them on hidden pages.
- **Clean up.** Listeners, timers and observers added when a chat or sheet opens are removed when it closes; opening and
  closing a chat 20 times leaves listener counts flat. Scroll and touch listeners are passive and do layout work only in an
  animation frame.

## Design

- **Tokens, not literals.** Colours are role tokens (`--bg`, `--surface`, `--fg`, `--muted`, `--line`, `--accent`,
  `--ok`/`--warn`/`--bad`, ...) defined for both themes in `public/tokens.css`; `color-mix()` tints of a role are fine,
  a new hex value is not. Type sizes, weights (400/500/600/700 only), radii (`--r-4/8/12/16/pill`), shadows and durations
  (`--dur-1..4`, `--ease-out`) are tokens too.
- **The 4 px grid.** Every padding, margin and gap is 0, 1 (a hairline), 2, 6 or a multiple of 4 (`--sp-1` 4 ... `--sp-8`
  32). `scripts/check-spacing.mjs` fails anything else; a deliberate exception says why on its line: `/* sp-ok: why */`.
- **No fixed looks inline in page JS.** A `style` string with nothing computed in it is a class (the utilities at the end
  of `tokens.css`, or a component rule); a deliberate exception carries `style-ok: why`. Run-time values (a width, a
  position, a CSS variable) may still be inline.
- **Bars, not bent borders.** A coloured "current item" bar is a straight `::before`, never a thick left border or inset
  shadow on an element with rounded left corners (`scripts/check-bars.mjs`; `/* bar-ok: why */` for an exception).
- **Icons** come from `public/js/icons.js` (one 24 px set, `currentColor`), never text glyphs like ✕ or ⋯. Icon-only
  buttons have an `aria-label` and a `title`.
- **Phone first.** Every control has a 44 px touch target; on a wide screen with a mouse the same components get one
  density step tighter. Gestures work with touch, mouse, trackpad and keyboard alike; use the shared gesture code
  (`public/js/gesture.js`).
- **State is never colour alone** (add a dot, weight, icon or words), and Reduce Motion is honoured: travel and scale go,
  working indicators become still.
- Both themes (dark Obsidian, light Classic) must look right; include screenshots of both for visible changes.

## Tests

- **Characterise before you move.** Before restructuring code, add a check that pins today's behaviour, see it pass on the
  old code, and see it pass unchanged after the move.
- **A new check must be able to fail.** Run it against the code before your fix and see it fail.
- **Goldens change only on purpose**, and the PR says what changed in them.
- **No fixed sleeps, no fixed ports, throwaway instances only**, temporary folders from `mkdtemp`, and delete only what
  the test created.
- **No real side effects.** Tests never send pushes, emails or messages, and never touch your real Claude history.
- **End test scripts with `end(code)` or `summary()`**, not a raw `process.exit()` (counted, may only fall).

## Performance budgets and ratchets

- `scripts/arch-baseline.json` counts sync calls in server code, `process.env` reads outside `lib/config.mjs`, raw
  `process.exit` in test scripts, and file sizes in lines. A count **above** its baseline fails. A count **below** it also
  fails until you record the improvement with `node scripts/check-arch.mjs --update` in the same commit, so the slack cannot
  be used up later. A deliberate rise needs `--update --rise "reason"` and the reason in the PR.
- `app/test/perf/budgets.json` holds the performance limits. `node test/perf/run.mjs --calibrate` rewrites them and is
  for deliberate changes only; a PR that changes budgets explains why and shows the old numbers.
- **Never raise a baseline or budget just to get a change through.** A small, explained cost for a real feature is
  acceptable; say what it costs and why it is worth it.

## What reviewers look for

**Architecture:** `app.js` gaining anything but wiring; a page module with effects at load; a later init passed by value;
a module without `modulepreload`; inline script; an endpoint outside the route table or a chat-forbidden action without
`ctl: 'never'`; `process.env` read outside `lib/config.mjs`; a state file with two writers or a non-atomic write; a new
frame or status key missing from `lib/protocol.mjs`; a feature reaching into `ChatManager` internals; a per-install value
hard-coded.

**Performance:** a `*Sync` call on a request, feed, hook or timer path; a listener, timer or `EventSource` added on every
open without removal; work per request that grows with the number of chats or a transcript's size; an unbounded cache;
a timer working with no page open; JSON not sent through `json()`; new requests at page load; a panel rebuilt whole on
every update; a non-passive scroll or touch listener.

**Design:** literals instead of tokens, off-grid spacing, inline fixed styles, text glyphs as icons, touch targets under
44 px, state shown by colour alone, a gesture that works on only one kind of input.
