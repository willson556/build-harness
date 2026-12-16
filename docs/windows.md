# build on Windows (Docker Desktop), and host mode

build's app runs in Docker Desktop on Windows. Claude Code runs either inside the container (sandboxed, the default) or, in
**host mode**, as a normal Windows process on this PC.

## Install

**One line.** `install.ps1` on its own (not inside an unpacked bundle) downloads the release bundle, checks its SHA-256, unpacks it
into `%USERPROFILE%\build` (`-Dir FOLDER` picks another; an existing `.env` and your data are kept) and runs the `install.ps1`
inside, with your other options. Nothing in an existing install is touched until the download has been checked.

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/xbenng/build-harness/main/install.ps1))) -Channel edge
```

This installs the newest release (edge), and the same form takes options (`-Channel`, `-Version V`, `-Dir FOLDER`, and every
installer option below). Once a release has been promoted to stable, the short form installs that one instead:

```powershell
irm https://github.com/xbenng/build-harness/releases/latest/download/install.ps1 | iex
```

`-Channel stable|edge` is written to `.env` as `UPDATE_CHANNEL`; without it a new install is stable and an existing one keeps
its channel. `-Version V` installs one release. A stable channel with no release yet stops with a message to use `-Channel edge`. The SHA-256 file published next to each bundle is required: a download without one is not installed. With no `-Dir`, an install already made by hand in another folder (found through its running or stopped containers) is updated in place, not duplicated. `-DryRun` stops after the download is checked and says what it would do; `-Down` needs no download.
**Running the same line again is the update** (it waits for running chats, see Updating).

**By hand**, from a downloaded bundle:

1. Install Docker Desktop (WSL 2 backend, the default) and start it. Docker Compose 2.24 or newer (any recent Docker Desktop).
2. Download the release bundle (`build-<version>.tar.gz`) and extract it into a folder of its own. The archive has one top folder
   (`build-<version>/`), which `--strip-components=1` removes, so the files land directly in your install folder (Windows 10 and
   later have `tar`):
   ```
   mkdir C:\build
   tar -xzf build-<version>.tar.gz --strip-components=1 -C C:\build
   cd C:\build
   ```
3. If the images are in a private registry, sign in once: `docker login ghcr.io -u <github user>` with a token that has `read:packages`.
4. In the extracted folder:
   ```
   powershell -ExecutionPolicy Bypass -File .\install.ps1 -Owner <registry owner>
   ```
5. Open http://localhost:3009 and sign Claude in from **Settings -> Claude account** (your own subscription or an API key).

`-Owner` is only needed the first time, and only when the bundle does not already carry it (`.env` has `GHCR_OWNER`).
`.\install.ps1 -DryRun` shows what it would write and do. `.\install.ps1 -Down` stops build (data stays).

## Options

| Option | What it does |
|---|---|
| `-Host` | host mode (below); needs `-History` |
| `-Sandboxed` | back from host mode: Claude inside the container again; removes the runner's scheduled task |
| `-History C:\Users\you\code` | your projects folder: chats work there, and this PC's Claude Code chats under it are shared with build, both ways (`claude --resume` finds chats started in build). Without it chats work in `.\workspace` and nothing is shared |
| `-Voice` | also run the voice service (speech recognition and synthesis). A large download and up to 3 GB of memory; off by default |
| `-Access caddy -Domain NAME -Allow LIST` / `-Access proxy ...` | reach build from phones: bundled Caddy with a certificate, or your own reverse proxy (see the README's "Reaching it") |
| `-Name`, `-Port`, `-Tag`, `-Owner` | your name for prompts, the port on 127.0.0.1, the image tag, the registry owner |
| `-Build`, `-LocalImages` | build the images here / use the ones already on this PC |
| `-Now`, `-Wait MIN` | on an update: do not wait for running chats / wait at most MIN minutes (default 45) |
| `-Force` | write a new `.env` (the old one is kept as `.env.bak`, and the one before that as `.env.bak.1`; a backup is made only when `.env` actually changes) |

On a new `.env` the tag is the release you downloaded. An existing `.env` is kept: `-Tag`, `-Owner`, `-History`, `-Host`, `-Sandboxed` and
`-Voice` change it; `-Port`, `-Name`, `-Access`, `-Domain` and `-Allow` only apply to a new one (`-Force`).

## Storage

build's own state and home (the Claude login and sessions) live in two Docker volumes, `build_build-data` and `build_build-home`
(`compose.windows.yaml`), not in folders next to the install: Docker Desktop cannot give a Linux user ownership of files on an NTFS
drive. Your projects are a normal Windows folder (`.\workspace`, or the one you pass to `-History`). Look inside the volumes with
`docker compose exec build sh`. `docker compose down -v` removes them, the Claude login included.
Docker Desktop (WSL 2) takes half of this PC's memory by default; `BUILD_MEM_LIMIT` in `.env` (default 8g) caps the app container.

## Updating

Run the one-liner above again (same `-Dir`). Or by hand:

Download the new bundle and extract it into the same install folder the same way
(`tar -xzf build-<version>.tar.gz --strip-components=1 -C C:\build`; without `--strip-components=1` you get a new
`build-<version>` folder with no `.env`, and host mode and shared history would be dropped). `.env`, `workspace` and the volumes
are not in the bundle, so they stay. Then run `.\install.ps1` again. When build is already running it first stops new turns from starting, waits until no chat or job is busy
(they finish; messages sent meanwhile go out after the restart), pulls, restarts and checks the new version is healthy.
`-Now` skips the wait. A `.env` pinned to an old test tag (`BUILD_TAG=test-N`) is moved to this release's tag.

## Host mode

Every chat's Claude runs as a normal **Windows** process: your own `claude.exe`, in your real projects folder, with your PowerShell,
files, GPU programs and desktop apps, and full access as you, like a terminal. The app itself still runs in Docker Desktop. A small
runner (`runner\windows\build-runner.mjs`, Node.js) starts `claude.exe` when build asks; it listens on 127.0.0.1 only and refuses
anything without its token.

Once:
1. **Claude Code for Windows**, native installer (gives `%USERPROFILE%\.local\bin\claude.exe`; npm's `claude.cmd` will not do):
   `irm https://claude.ai/install.ps1 | iex`. Run `claude` once and sign in.
2. **Git for Windows** (Claude Code uses its Git Bash): `winget install Git.Git`.
3. **Node.js 18 or newer** (runs the runner): `winget install OpenJS.NodeJS.LTS`. Open a new PowerShell afterwards.

Turn it on:
```
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Host -History C:\Users\you\code
```
`install.ps1` registers the runner as the scheduled task **build-runner** (starts at logon, hidden, restarts if it stops), makes the
token `%USERPROFILE%\.build-runner\token` and puts it in `.env` as `BUILD_RUNNER_TOKEN`, adds `compose.host-windows.yaml` to
`COMPOSE_FILE`, starts build, and checks the whole path, container -> runner -> `claude.exe`. It ends with
`claude on Windows: <version>`, then "build is running". Back to Claude inside the container: `.\install.ps1 -Sandboxed`.

What works and what does not:
- Chats run on Windows in your projects folder (a chat in `/workspace/app` runs in `C:\Users\you\code\app`) and show up in
  `claude --resume` there. They use the Windows Claude login: Settings -> sign in runs `claude auth login` on Windows. Scratch is
  `<projects folder>\.build-scratch`.
- Start chats in a project folder or Scratch. A chat started in Home runs in your Windows user folder, and build does not show its
  history after a restart.
- Chats on this PC have build's control tools (start, message and follow other chats, `list_chats`, ...) through a local door on `127.0.0.1:3012`
  (`BUILD_CTL_PORT` in `.env` changes the number). Each chat has its own key, which ends with the chat's process; nothing outside this PC can reach it.
  They need the runner that comes with this version: if chats start without the tools, run `install.ps1` again to update the runner.
- The Concierge runs in the container, where the same tools work, as long as the container has a Claude login of its own
  (signed in before turning host mode on; or once: `docker compose exec -it build claude auth login`).
- A chat whose history Windows cannot find starts fresh (keeping its name and place) instead of failing.
- Not in host mode: spare logins, a second Claude profile
  (every profile uses the Windows login). Still in the container (Linux): `run_script` and the virtual desktops.
- Anyone who can open build's page can run commands as you on this PC. Keep it on localhost (the default). Read SECURITY.md.

If something is wrong:
- Runner log: `%USERPROFILE%\.build-runner\runner.log`. Task: Task Scheduler -> build-runner, or `Get-ScheduledTask build-runner`.
- "cannot reach the runner": Docker Desktop normally forwards `host.docker.internal` to this PC's 127.0.0.1. If yours does not (for
  example with WSL "mirrored" networking), check the runner log and `docker compose logs --tail 40 build`.
- "claude not found": install Claude Code with the native installer, or pass `-ClaudeBin C:\path\to\claude.exe`.
- Version warning: the image was made with one Claude Code version and your `claude.exe` is another. That usually works; if chats
  fail to start, install the version it names.
- Stop the runner: `.\runner\windows\install-runner.ps1 -Uninstall`.

## Updates

The stack has an `updater` container (see the README, "Updates by themselves"): it checks for releases every hour and installs them
when no chat or job is busy, from 01:00 to 06:00 or after 30 quiet minutes, and puts the old version back if the new one does not
start. It needs Docker Desktop's socket and mounts the install folder as `/run/desktop/mnt/host/<drive>/...` (`install.ps1` writes
`BUILD_INSTALL_DIR`, `BUILD_INSTALL_MOUNT` and `UPDATER_TOKEN` to `.env`; run it once more after upgrading from an older bundle). Settings →
Updates shows what happened. `UPDATE_MODE=notify` only tells you, `off` does nothing.

**Host mode (`-Host`):** an update never restarts the Windows runner (a container cannot). When a release changes
`runner\windows\build-runner.mjs`, Settings and a notification say: "The Windows runner changed: re-run install.ps1 (or restart the
build-runner task)". The app itself is updated either way.
