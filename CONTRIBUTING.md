# Contributing to build

Thanks for wanting to help. build is a phone-first web app that drives real Claude Code sessions, so a bug here can run
commands on someone's machine. The rules below are mostly about keeping it safe, fast and easy to review.

- **Developer guide:** [docs/dev/](docs/dev/README.md): architecture, dev setup, testing, and the rules every change keeps.
- **Security problems:** never in a public issue. See [SECURITY.md](SECURITY.md).
- **Behaviour:** [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Before you start

- **Small fixes** (a bug, a typo, a missing setting): open a pull request directly.
- **Anything bigger** (a new feature, a new dependency, a new endpoint, a change to how chats run or what they may touch):
  open an issue first and describe the problem and your idea. build has a lot of moving parts that are not obvious from one
  file, and a short discussion saves you rewriting a finished PR.
- **New dependencies** need a reason. The server has few, the page has no bundler and no framework, and that is on purpose.

## How a change gets in

This GitHub repository is a **published export** of the maintainer's main development tree, not the tree itself. Each
release is produced by a script that copies the code, leaves out private notes and deployment files, checks that nothing
personal is left, and publishes the result. That means a pull request here cannot be merged with the Merge button. Instead:

1. **You open a PR** against `main` here, as usual. Fill in the template: what changed, why, and what you tested.
2. **Review happens on the PR.** The maintainer (and anyone else) comments; you push fixes to your branch.
3. **The maintainer applies it upstream.** Once it is approved, your commits are applied to the main tree with
   `git am` (or cherry-picked), so **your name and email stay as the commit author** and your `Signed-off-by` line is kept.
   The maintainer may squash, rebase or make small follow-up edits there (in a separate commit where practical).
4. **The full checks run upstream**, including the end-to-end and browser checks that need fixtures not shipped in this repo.
   If they fail, the maintainer tells you on the PR what broke.
5. **The next release carries it.** When the export that includes your change is published, the PR is closed with a comment
   naming the release (for example "Applied in v0.4.0, thanks!"). It shows as *closed*, not *merged*: that is expected.
   Contributors are credited by name in the release notes.

The upstream tree is private; this repository is its public face. Every release adds **one commit** to `main` with the whole
tree (no history of the individual upstream changes), tagged `v<version>` with a [GitHub Release](../../releases) carrying the
install bundle. New releases go out to the *edge* channel automatically and are promoted to *stable* after a day of use, so an
applied PR usually appears within hours; ask on the PR if you need it sooner.

Because each release is a snapshot, a branch of yours made before a release may not rebase cleanly onto the new `main`. Move
your work across with a fresh branch from the new `main` and `git cherry-pick` your commits before you ask for a final review.
