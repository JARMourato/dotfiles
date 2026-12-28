# Factory profile: design

Date: 2026-12-09. Status: reviewed draft, section 2 revised after checking the homeserver repo, awaiting João's approval.

## Intent

João is replacing the Mac that runs the plexthree media server with a new Mac mini (M5 Pro, 64 GB). The old Mac will be sold. The new one does two jobs on one machine:

1. **Media server.** The same Plex and container stack the `server` profile sets up today.
2. **Software factory.** It builds and tests his apps (Shelf, Playrr), runs coding agents unattended, acts as a GitHub build runner, and serves local models that the agents can use for coding.

It has no screen and is reached remotely only. A wiped Mac mini should come back with one command.

## Goals

- A new built-in profile, `factory`, that provisions both jobs.
- The media stack is taken from the `JARMourato/homeserver` repo, which is the source of truth. The Plex data location is a setting; João has not chosen the new drive yet.
- Local models are served by oMLX as a background service.
- The machine registers as a self-hosted GitHub Actions runner.
- The machine behaves like a server: never sleeps, comes back after a power cut with everything running, reachable over SSH and screen sharing.

## Non-goals

- Moving data from the old Mac (Plex library data, container config, media). Separate job.
- Choosing which models to run. Picked later by benchmarking on the machine.
- The software that drives the agents (queues, task intake). This profile only provisions the machine they run on.
- Changes to the `work` or `minimal` profiles.

## Anti-goals

- The `server` profile behaving differently after this change. With no new settings it must do exactly what it does today.
- Any step that can delete Plex data.
- Any install running on João's M3 Max while this is developed. Verification there is dry-run and typecheck only.

## Constraints

- 64 GB is shared by Plex, about 27 containers, Xcode builds, simulators and models. João chose not to cap model memory below what oMLX allows by default (its `balanced` guard, which keeps roughly 8% of RAM free).
- oMLX is pre-1.0 (v0.8.6rc1 on 2026-12-07), installs from its own Homebrew tap (`jundot/omlx`), needs macOS 15+, and runs as a service through `brew services`.
- The repo's module pattern (`ModuleV2` in `src/types.ts`, registry in `src/modules/index.ts`) is what new work follows.
- `~/.dotfiles/repo` on the M3 Max holds 2 unpushed commits (mas CLI bootstrap fix). They must reach `main` before the Mac mini is set up.

## Approaches

1. **One new profile with new modules (chosen by João).** `factory` beside `server`; drive paths become settings; new modules for oMLX and the runner. One command rebuilds the machine; `status` and `reset` see everything.
2. **Two profiles run in turn.** Keep `server`, add an `ai` profile. Less YAML, but state records one profile per machine, so `status` and `reset` only know the last one run.
3. **Profile only, no code.** Free-form package lists plus manual setup of oMLX and the runner. Fastest, but drive names stay fixed, the risky Plex step stays, and a rebuild is not one command.

## Design

### 1. Profile `profiles/factory.yaml`

- `core`: jq, curl, wget, tree, bat, fd, ripgrep, htop, bun, gh, plus a new `tmux` item (keeps unattended agent sessions alive over SSH). `config.core.formulas` exists in the types but no module reads it, so tmux is a real item.
- `terminal`: as `server`.
- `languages`: none. João dropped Python and Ruby on 2026-12-10.
- `ios`: xcode, swiftlint, swiftformat, xcbeautify, asc. New items: `xcodegen` (Playrr's project is generated with it) and `flowdeck` (official install script into `~/.local`). FlowDeck needs a licence activated by hand; João's shows 2 of 2 machines in use, so one must be released first.
- `cloud`: orbstack, docker-compose. Not Docker Desktop. (My call: one container runtime, the lighter one.)
- `apps`: tailscale-app, google-chrome. No Visual Studio Code.
- `ai`: claude-code, codex, claude (the desktop app). No ChatGPT app.
- `localai`: new module, below.
- `runner`: new module, below.
- `homeserver`: all current items.
- `mas`: Amphetamine.
- `macos`: dock, finder, keyboard, power, menu-bar, window-tiling, xcode, plus the new `remote-access` item. No trackpad, mouse or hot-corner items.
- `macos_complex`: spotlight.
- `cleanup`: the same five Apple apps as `server`.
- `encryption: true`.

### 2. Media stack comes from the homeserver repo

Revised 2026-12-09 (evening) after checking `JARMourato/homeserver` at `73f5937`. That repo is the source of truth for the live stack. The copy in this repo (`services/homeserver/docker-compose.yml`) was synced to it in `d1eb1a6` and is identical today, but a compose file alone cannot start the stack: it also needs `smb-volume.sh`, `brokarr.env`, the Shelfarr env files and add-on scripts, which live only in the homeserver repo.

How the live stack stores things today:

- Container config: `/Users/jarmourato/HomeServer/DockerContainers` on the internal disk.
- Media: the Synology share, mounted inside the containers through two Docker volumes (`homeserver_media`, `homeserver_media_private`) that `smb-volume.sh` creates from `.env`.
- Plex data: `/Volumes/4TB/Plex Media Server`, linked from the Plex folder in the home Library.
- Runtime: OrbStack.

So `factory` does not carry its own compose file. New optional profile config:

```yaml
config:
  homeserver:
    source: repo                          # absent = the bundled copy, as `server` uses today
    repo: JARMourato/homeserver
    repo_dir: ~/Workspace/Git/homeserver  # the path the current module and reset already use
    plex_data_dir: /Volumes/Data/Plex Media Server   # external NVMe SSD, João names it "Data"
```

With `source: repo` the module:

1. Clones or fast-forwards the homeserver repo into `repo_dir`.
2. Decrypts that repo's `.env.enc` with the existing keychain password.
3. Creates `~/HomeServer/DockerContainers` if missing.
4. Runs the repo's `smb-volume.sh` to create the media volumes.
5. Starts the stack from the repo's `docker-compose.yml`.

Steps 4 and 5 and the Plex link wait for `start_services` (section 9). The module does not run the repo's `setup-new-mac.sh`: it repeats what this profile already does, installs Docker Desktop, and its Plex step deletes the local folder.

The only drive left to name is where Plex data lives on the new Mac (`plex_data_dir`). If that folder's drive is missing, the module warns and skips the Plex link. It does not create folders under `/Volumes`.

`server` keeps using the bundled copy and its module code is unchanged. Known gap, not fixed here: since `d1eb1a6` that copy expects the media volumes and `brokarr.env`, which the current module (`src/modules/homeserver.ts`) never creates, and the module still checks `/Volumes/4TB` and `/Volumes/Media`. A from-scratch `server` install would not start the stack. Moving `server` to `source: repo` as well, and dropping the copy, is a separate decision for João.

### 3. Plex data link made safe

Today, when the local Plex data folder is a real folder, the step deletes it and links to the external drive. New behaviour: rename the local folder to `Plex Media Server.local-<date>` and then link. Nothing is deleted. Applies to `server` too; this is the one behaviour change there, and it only removes a deletion.

### 4. New module `localai`

Revised 2026-12-10 after reading oMLX's formula and source.

Items:
- `omlx`: tap `jundot/omlx`, then install `jundot/omlx/omlx`. `factory` builds the native kernels (`--with-custom-kernel`), which needs full Xcode and its Metal toolchain.
- `omlx-service`: writes `~/.omlx/settings.json`, then starts oMLX through `brew services`. The service runs `omlx serve` with no flags, so the settings file is the only place it reads from.

Config:

```yaml
config:
  localai:
    model_dir: ~/.omlx/models   # move to a drive later if wanted
    memory_guard_gb:            # empty = oMLX's default guard
    listen: all                 # all = every network address, key required; localhost = this Mac only
    port: 8000
    custom_kernel: true
```

- João wants other machines on his tailnet (the M3 Max) to use the models, so `factory` sets `listen: all`. My call: oMLX binds to every address instead of only the Tailscale one, so agents on the Mac mini keep working when Tailscale is down. The price is that the port also answers on the home network, protected by the key.
- With `listen: all` oMLX refuses to start without a key. The module generates one on first install, stores it in the login keychain (service `omlx-api-key`) and writes it into `~/.omlx/settings.json` (owner-only), because the service needs it there. It is never written to the repo or printed.
- An existing `settings.json` keeps its other keys. A file that cannot be read as JSON stops the step.
- Depends on `core` and `ios`. No models are downloaded.

### 5. New module `runner`

Registers the Mac as a self-hosted GitHub Actions runner.

Config:

```yaml
config:
  runner:
    user: runner                    # separate macOS account that jobs run under
    repos: [JARMourato/Playrr, JARMourato/Reeder, JARMourato/Player]
    labels: [self-hosted, macOS, ARM64, factory]
    work_dir: ~/actions-runner      # in the runner user's home
```

- All three repos are private (checked 2026-12-09).
- **Separate user (João's choice).** Jobs run as a standard, non-admin `runner` account so workflow code cannot read the server `.env`, the decrypted dotfile secrets, or João's Claude, Codex and GitHub sign-ins. The module creates the account if missing and asks for its password once.
- For each repo: download the runner into the runner user's home, get a registration token with `gh api repos/<repo>/actions/runners/registration-token` (run as João, who has the rights), configure and install it as a service for the runner user.
- Xcode is installed once, system-wide, and usable by both accounts.
- Simulator UI tests need the runner user to have a desktop session. Only one account can be the one that logs in by itself (section 8), and that is João's. First version: the runner service runs without a desktop session, which covers builds and unit tests. Whether UI tests then work is checked on the machine; if they don't, that becomes a follow-up, not part of this change.
- One job at a time per registration. With three repos that allows up to three builds at once; if that hurts Plex, reduce `repos` or add a shared lock later.
- Needs `gh` signed in with rights on the repos. If not, the module says so and skips.

### 6. Server behaviour (macos)

- `power`: existing `sleep_on_power: 0`, `disable_power_nap: true`. New keys: `restart_after_power_failure: true` (`pmset -a autorestart 1`), `disable_disk_sleep: true` (`pmset -a disksleep 0`).
- New item `remote-access`: turn on Remote Login (SSH) and Screen Sharing. Both need sudo, which the tool already asks for.

### 7. Xcode version and simulators (ios)

New optional config, used by `factory` and ignored when absent:

```yaml
config:
  ios:
    xcode_version: latest        # or an exact version
    simulator_runtimes: [iOS]    # downloaded after Xcode installs
```

Absent means today's behaviour (latest release, no runtimes), so `work` is unchanged.

### 8. Comes back by itself (auto-login)

João chose to have the Mac log in to his account by itself after a restart, accepting that FileVault disk encryption stays off.

- New `macos` item `auto-login`: checks FileVault is off (stops with a clear message if it is on), then enables automatic login for João's account. macOS needs his password for this; the module asks once and does not store it.
- Login items so the desktop session starts everything: Plex Media Server, OrbStack, Tailscale. oMLX returns through `brew services`.
- Containers use `restart: unless-stopped` where they don't already, so they return when OrbStack does.

### 9. Safe first run before data is moved

`factory` ships with:

```yaml
config:
  homeserver:
    start_services: false
```

While false, the module installs Plex, clones the homeserver repo and decrypts its `.env`, but does not create the media volumes, link Plex data or start the containers. This keeps about 27 containers from starting against empty folders, and keeps the Cloudflare tunnel from coming up with the same token while the old Mac is still serving. João sets it to true after the data is moved. Absent means true, so `server` is unchanged.

### 10. Docs and housekeeping

- README profile table gains `factory`.
- The 2 unpushed commits in `~/.dotfiles/repo` are rebased onto current `main` and opened as their own pull request, before this work merges.

## Verification

- `npm run typecheck` and `npm run build` pass.
- `--profile factory --dry-run` runs to the end on the M3 Max with no install performed.
- `--profile server --dry-run` output is the same before and after, apart from the Plex link wording.
- Real install is only ever run on the Mac mini.

## Changed while building (2026-12-10)

- Simulator runtimes are their own `ios` item, `simulators`, so a failed download is retried on the next run.
- Xcode is installed with `--select`, so it becomes the active developer folder.
- Auto-login with FileVault on warns and carries on instead of stopping the other macOS items.
- Without `gh auth login`, the homeserver clone and runner registration are skipped with a message.
- oMLX's settings are re-applied when the profile's address, port, model folder or memory limit changes.
- The oMLX install is not marked must-have, because dry runs report a false failure for must-have items that are not installed yet.

## Left to the builder

- Check on the Mac mini whether Prowlarr and Jellyfin still need `DOTNET_EnableArm64Sve=0`; the compose file sets it for a crash seen on the M4.
- File layout inside the new modules, detection logic for `status`, and matching `reset` steps for oMLX and the runner.
- Dock and Finder values for `factory` (copy `server`).
- Wording of prompts and warnings.

## Decided with João on 2026-12-09

- One new profile, `factory`.
- Factory jobs: build and test apps, unattended coding agents, GitHub runner, local models for coding.
- oMLX as the model server, reachable over Tailscale, memory at oMLX's default.
- New drives, names not known yet: a placeholder path in the profile (only Plex data needs one).
- No screen. Logs in by itself after a restart; FileVault off.
- Runner serves Playrr, Reeder and Player, under a separate `runner` user.
- 2026-12-10: Plex data at `/Volumes/Data/Plex Media Server` (external NVMe SSD). `server` moves to the homeserver repo as a follow-up. Install list reviewed: Python and Ruby dropped; FlowDeck, Google Chrome and the Claude desktop app added; Amphetamine and the terminal look kept.

## My calls (João can overrule)

- OrbStack only, no Docker Desktop (the live stack already runs on it).
- `factory` uses the homeserver repo's compose file instead of the copy here; `server` is left as it is.
- `start_services: false` until the data is moved.
- Xcode version and simulator runtimes as settings.
- Runner first version covers builds and unit tests; UI tests checked on the machine.
- The machine's name is asked by the existing hostname step at install time.
