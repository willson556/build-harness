<!-- Thanks! This repository is an export of the main tree: an approved PR is applied upstream with your authorship
     and shipped in the next release, then closed here naming that release. See CONTRIBUTING.md. -->

## What and why

<!-- What changes for the user or the code, and why. Link the issue if there is one. -->

## How I tested it

- [ ] `scripts/check.sh` passes
- [ ] Unit / end-to-end tests added or updated (a bug fix has a test that fails without it)
- [ ] Browser checks run for the page area touched (`cd app && node test/scope.mjs` lists them): <!-- which -->
- [ ] Perf run for request-path, chat-list, chat-open or page-boot changes (table below)
- [ ] Tried it on a throwaway instance (`app/test/instance.sh start`) at phone width and desktop width, both themes

<!-- Paste perf tables, screenshots (phone + desktop) or a short recording here. -->

## Checklist

- [ ] Follows `docs/dev/rules.md` (async request path, settings in `lib/config.mjs`, route table, page modules, design tokens and 4 px grid)
- [ ] No baseline or budget raised (or the reason is given above)
- [ ] Nothing personal or secret: no real hostnames, addresses, names, tokens or emails in code, tests or screenshots
- [ ] Docs / `.env.example` updated if a setting or behaviour changed
- [ ] Every commit is signed off (`git commit -s`, see CONTRIBUTING.md)
