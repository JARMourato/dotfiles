# Factory Profile Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `factory` profile that provisions a headless Mac mini as both the plexthree media server and a software factory (Xcode, coding agents, oMLX, GitHub runners).

**Architecture:** Each behaviour change is split into a pure function (settings resolution, command and file builders) that is unit-tested, and a thin `ModuleV2` shell that runs the commands through the existing `runCommand` helpers. Two new modules (`localai`, `runner`) join the registry; `homeserver`, `macos`, `ios` and `core` gain items and settings. The media stack is taken from the `JARMourato/homeserver` repo when `config.homeserver.source: repo`.

**Tech Stack:** TypeScript (CommonJS, Node 18+), tsup, `@clack/prompts`, `execa`, `yaml`; Vitest (new, dev only).

**Spec:** `docs/superpowers/specs/2026-12-09-factory-profile-design.md`

## Global Constraints

- Nothing is installed on the development Mac (João's M3 Max). Tests call pure functions only; they never spawn `brew`, `sudo`, `gh`, `docker`, `sysadminctl` or `launchctl`. Real installs happen only on the Mac mini.
- Every command that changes the machine goes through `runCommand`/`runAsUser` with `dryRun: opts.dryRun`, so `--dry-run` performs nothing. New interactive prompts are skipped when `opts.dryRun` is true.
- `server` profile behaviour is unchanged when the new settings are absent, with one exception: the Plex data step renames instead of deleting.
- No step may delete Plex data. No `rm -rf` on a Plex path anywhere.
- No secret is written into the repo or printed: the oMLX key and runner registration tokens never reach logs, including dry-run output (print `<redacted>`).
- Follow the existing module pattern: `ModuleV2` in `src/types.ts`, registry in `src/modules/index.ts`, item ids in kebab-case.
- oMLX facts (verified against `jundot/omlx` on 2026-12-10): tap `jundot/omlx` from the project's GitHub repo; formula `jundot/omlx/omlx`; `brew services` runs `omlx serve` with no flags, so it reads only `~/.omlx/settings.json`; a non-loopback host with no `auth.api_key` makes the service crash-loop; `GET /health` needs no key.
- Commit on `feat/factory-profile` only. Do not push and do not open a pull request; João asks for those.

## Review Focus

1. **Profile lists an item id that no module has.** The loader drops unknown ids silently (the `server` profile's `docker` is dropped today). Expected: a test fails if `factory.yaml` names an unknown id. → Task 7.
2. **`~/.omlx/settings.json` already exists, or is not valid JSON.** Expected: existing keys are kept; an unreadable file stops the step with a message and is not overwritten. → Task 5.
3. **oMLX set to listen on all addresses with no key available.** Expected: the settings builder throws; it never writes a non-loopback host without `auth.api_key`. → Task 5.
4. **Plex data path is on a drive that is not mounted, or a backup folder with today's name already exists.** Expected: no link, no rename, a warning; the backup name carries a time so two runs never collide. → Task 3.
5. **A repo or user name with unexpected characters reaches a path or a plist.** Expected: `resolveRunnerSettings` rejects anything outside `owner/name` and a plain unix user name. → Task 6.
6. **The homeserver repo path already holds something that is not that repo** (the bundled mode leaves a symlink at `~/Workspace/Git/homeserver`). Expected: the step stops with a message; it does not clone over it or pull in it. → Task 3.
7. **The compose file names an `env_file` that is not on disk** (`brokarr.env` is gitignored). Expected: containers are not started; the missing files are listed. → Task 3.

---

### Task 0: Carry the two unpushed commits (needs João's OK before running)

`~/.dotfiles/repo` holds 2 commits that are not on `origin/main` (`b3db364`, the App Store CLI bootstrap fix, plus a merge). They must reach `main` before the Mac mini is set up.

- [ ] **Step 1:** Ask João to confirm. Do nothing in `~/.dotfiles/repo` until he does.
- [ ] **Step 2:** In `~/Workspace/Git/dotfiles`: `git fetch ~/.dotfiles/repo main:carry/mas-bootstrap-src`, create `fix/mas-bootstrap` from `origin/main`, `git cherry-pick b3db364`.
- [ ] **Step 3:** `npm run typecheck && npm run build` pass. Show João the diff. Push and open the pull request only when he says so.

---

### Task 1: Test runner and settings types

**Files:**
- Modify: `package.json` (devDependency `vitest`, script `"test": "vitest run"`)
- Create: `vitest.config.ts` (include `tests/**/*.test.ts`, environment `node`)
- Modify: `src/types.ts`
- Create: `tests/smoke.test.ts`

**Interfaces — Produces** (added to `ProfileConfig` in `src/types.ts`):

```ts
homeserver?: string[]; localai?: string[]; runner?: string[];
// inside config:
homeserver?: { source?: 'bundled' | 'repo'; repo?: string; repo_dir?: string; plex_data_dir?: string; start_services?: boolean };
localai?: { model_dir?: string; listen?: 'localhost' | 'all'; port?: number; custom_kernel?: boolean; memory_guard_gb?: number };
runner?: { user?: string; repos?: string[]; labels?: string[]; work_dir?: string };
ios?: { formulas?: string[]; xcode_version?: string; simulator_runtimes?: string[] };
```

- [ ] **Step 1:** `npm install --save-dev vitest` (project-local; nothing global).
- [ ] **Step 2:** Write `tests/smoke.test.ts`: imports `modules` from `src/modules/index` and asserts every module name is unique and every `defaultItems` id exists in that module's `items`.
- [ ] **Step 3:** Run `npm test`. Expected: PASS (this pins today's registry before it changes).
- [ ] **Step 4:** Add the types above. Run `npm run typecheck`. Expected: no errors.
- [ ] **Step 5:** Commit: `chore: add vitest and settings types for the factory profile`.

---

### Task 2: New install items in `core` and `ios`; Xcode version and simulators

`config.core.formulas` and `config.ios.formulas` are declared in the types but no module reads them, so tmux and xcodegen become real items.

**Files:**
- Modify: `src/modules/core.ts`, `src/modules/ios.ts`, `src/status.ts` (add `tmux`, `xcodegen` to `MANAGED_FORMULAS`)
- Create: `src/modules/ios-config.ts`, `tests/ios-config.test.ts`

**Interfaces — Produces** (`src/modules/ios-config.ts`):

```ts
export function xcodesInstallArgs(version: string | undefined): string[];
export function simulatorCommands(runtimes: string[] | undefined): string[][];
/** argv that pipes FlowDeck's official install script (flowdeck.studio/install.sh, fetched with `curl -sSL`) to `sh`. */
export const FLOWDECK_INSTALL: string[];
```

- [ ] **Step 1: Write the failing tests**

```ts
expect(xcodesInstallArgs(undefined)).toEqual(['install', '--latest', '--experimental-unxip']);
expect(xcodesInstallArgs('latest')).toEqual(['install', '--latest', '--experimental-unxip']);
expect(xcodesInstallArgs('27.2')).toEqual(['install', '27.2', '--experimental-unxip']);
expect(simulatorCommands(undefined)).toEqual([]);
expect(simulatorCommands(['iOS'])).toEqual([['xcodebuild', '-downloadPlatform', 'iOS']]);
expect(() => simulatorCommands(['iOS; rm'])).toThrow();   // only iOS, watchOS, tvOS, visionOS
expect(FLOWDECK_INSTALL.slice(0, 2)).toEqual(['bash', '-c']);
expect(FLOWDECK_INSTALL[2]).toContain('flowdeck.studio/install.sh');
```

- [ ] **Step 2:** `npm test -- ios-config`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `ios-config.ts`.
- [ ] **Step 4:** In `core.ts` add item `{ id: 'tmux', label: 'tmux' }`. In `ios.ts` add items `{ id: 'xcodegen', label: 'xcodegen' }` and `{ id: 'flowdeck', label: 'FlowDeck CLI' }`. `runXcodesInstall` takes the args from `xcodesInstallArgs(opts.profile.config.ios?.xcode_version)`. After a successful Xcode install run each `simulatorCommands(...)` entry through `runCommand` with `continueOnError`. `flowdeck`: detect by `test -x ~/.local/bin/flowdeck`; install with `runAsUser(FLOWDECK_INSTALL...)`; then `log.warn` that the licence must be activated by hand (`flowdeck license activate <KEY>`; João's licence shows 2 of 2 machines used, so one must be deactivated first). The formula filters in `detect`/`install` must exclude both `xcode` and `flowdeck`.
- [ ] **Step 5:** `npm test && npm run typecheck`. Expected: PASS, including the Task 1 smoke test.
- [ ] **Step 6:** Commit: `feat(ios): xcodegen, FlowDeck, Xcode version and simulator settings; tmux in core`.

---

### Task 3: `homeserver` from the homeserver repo, safe Plex link, first-run switch

**Files:**
- Create: `src/modules/homeserver-config.ts`, `tests/homeserver-config.test.ts`
- Modify: `src/modules/homeserver.ts`

**Interfaces — Produces** (`src/modules/homeserver-config.ts`):

```ts
export interface HomeserverSettings {
  source: 'bundled' | 'repo'; repo: string; repoDir: string; plexDataDir: string; startServices: boolean;
}
export function resolveHomeserverSettings(profile: ProfileConfig, home: string): HomeserverSettings;
/** '/Volumes/Data/Plex Media Server' -> '/Volumes/Data'; a path outside /Volumes -> null (internal disk). */
export function volumeRoot(p: string): string | null;
export type PlexLinkAction =
  | { kind: 'already-linked' } | { kind: 'volume-missing'; volume: string }
  | { kind: 'link' } | { kind: 'rename-then-link'; backupPath: string };
export function planPlexLink(
  s: { localIsSymlink: boolean; localIsDir: boolean; volumeMounted: boolean },
  plexLocal: string, plexDataDir: string, stamp: string,   // stamp: 'YYYY-MM-DD-HHmmss'
): PlexLinkAction;
/** Paths of every env_file entry in the compose text that does not exist, relative entries resolved against repoDir. */
export function missingEnvFiles(composeText: string, repoDir: string, exists: (p: string) => boolean): string[];
```

Defaults when keys are absent: `source: 'bundled'`, `repo: 'JARMourato/homeserver'`, `repoDir: <home>/Workspace/Git/homeserver`, `plexDataDir: '/Volumes/4TB/Plex Media Server'`, `startServices: true`. A leading `~` in `repo_dir` or `plex_data_dir` expands to `home`.

- [ ] **Step 1: Write the failing tests**

```ts
const home = '/Users/x';
expect(resolveHomeserverSettings({ name: 's', description: '', config: {} }, home)).toEqual({
  source: 'bundled', repo: 'JARMourato/homeserver', repoDir: '/Users/x/Workspace/Git/homeserver',
  plexDataDir: '/Volumes/4TB/Plex Media Server', startServices: true });
// factory values
const f = resolveHomeserverSettings({ name: 'f', description: '', config: { homeserver: {
  source: 'repo', plex_data_dir: '/Volumes/Data/Plex Media Server', start_services: false } } }, home);
expect(f.source).toBe('repo'); expect(f.startServices).toBe(false);
expect(f.plexDataDir).toBe('/Volumes/Data/Plex Media Server');
expect(volumeRoot('/Volumes/Data/Plex Media Server')).toBe('/Volumes/Data');
expect(volumeRoot('/Users/x/Plex')).toBeNull();
const L = '/Users/x/Library/Application Support/Plex Media Server', D = '/Volumes/Data/Plex Media Server';
expect(planPlexLink({ localIsSymlink: true, localIsDir: false, volumeMounted: true }, L, D, 't')).toEqual({ kind: 'already-linked' });
expect(planPlexLink({ localIsSymlink: false, localIsDir: true, volumeMounted: false }, L, D, 't')).toEqual({ kind: 'volume-missing', volume: '/Volumes/Data' });
expect(planPlexLink({ localIsSymlink: false, localIsDir: false, volumeMounted: true }, L, D, 't')).toEqual({ kind: 'link' });
expect(planPlexLink({ localIsSymlink: false, localIsDir: true, volumeMounted: true }, L, D, '2026-12-10-101500'))
  .toEqual({ kind: 'rename-then-link', backupPath: L + '.local-2026-12-10-101500' });
const compose = 'services:\n  a:\n    env_file:\n      - ./brokarr.env\n  b:\n    env_file: /abs/x.env\n';
expect(missingEnvFiles(compose, '/r', (p) => p === '/abs/x.env')).toEqual(['/r/brokarr.env']);
```

- [ ] **Step 2:** `npm test -- homeserver-config`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `homeserver-config.ts` (parse the compose text with the `yaml` package).
- [ ] **Step 4:** `npm test -- homeserver-config`. Expected: PASS.
- [ ] **Step 5: Rewire `homeserver.ts`.** Resolve settings once per `detect`/`install` from `opts.profile`. Add item `{ id: 'repo', label: 'Clone the homeserver repo' }` (not in `server.yaml`, so `server` never runs it). Behaviour by item:

| Item | `bundled` (today's behaviour kept) | `repo` |
|---|---|---|
| `repo` | no-op | If `repoDir` is absent: `gh repo clone <repo> <repoDir>`. If it is a git work tree whose `origin` URL ends in `<repo>` or `<repo>.git`: `git -C <repoDir> pull --ff-only`. Anything else (including a symlink): throw `"<repoDir> exists and is not a clone of <repo>"`. |
| `volumes` | checks `/Volumes/4TB` and `/Volumes/Media` | checks only `volumeRoot(plexDataDir)`; `null` counts as present |
| `plex-symlink` | uses `planPlexLink` with `plexDataDir` | same, but skipped with an info line while `startServices` is false |
| `decrypt-env` | `services/homeserver/.env.enc` | `<repoDir>/.env.enc` → `<repoDir>/.env` |
| `docker-start` | as today | skipped with an info line while `startServices` is false. Otherwise: `mkdir -p ~/HomeServer/DockerContainers`; if `missingEnvFiles` is non-empty, warn with the list and stop; else `bash smb-volume.sh` with `cwd: repoDir`, then `docker compose -f <repoDir>/docker-compose.yml up -d`. |
| `backup-scripts` | as today | `chmod +x` the same four scripts in `repoDir`; no symlink is created |

`plex-symlink` execution for both modes: `already-linked` → nothing; `volume-missing` → `log.warn`, nothing else; `link` → quit Plex, `mkdir -p plexDataDir`, symlink; `rename-then-link` → quit Plex, `fs.rename(plexLocal, backupPath)`, `mkdir -p plexDataDir`, symlink, `log.info` naming the backup. Delete the `rm -rf` call. The Docker warning text says "OrbStack or Docker" instead of "Docker Desktop".
- [ ] **Step 6:** `grep -n "rm" src/modules/homeserver.ts` shows no `rm` of a Plex path. `npm test && npm run typecheck` pass.
- [ ] **Step 7:** Commit: `feat(homeserver): take the stack from the homeserver repo; never delete Plex data`.

---

### Task 4: `macos` server behaviour

**Files:**
- Create: `src/modules/macos-server.ts`, `tests/macos-server.test.ts`
- Modify: `src/modules/macos.ts`

**Interfaces — Produces** (`src/modules/macos-server.ts`; every entry is an argv run with `sudo` by the caller):

```ts
export function serverPowerCommands(power: Record<string, unknown>): string[][];
export const REMOTE_ACCESS_COMMANDS: string[][];
export function fileVaultIsOn(fdesetupStatusOutput: string): boolean;
export function loginItemScript(appPath: string): string;   // AppleScript, adds a hidden login item unless one with that path exists
```

- [ ] **Step 1: Write the failing tests**

```ts
expect(serverPowerCommands({})).toEqual([]);
expect(serverPowerCommands({ restart_after_power_failure: true, disable_disk_sleep: true }))
  .toEqual([['pmset', '-a', 'autorestart', '1'], ['pmset', '-a', 'disksleep', '0']]);
expect(REMOTE_ACCESS_COMMANDS).toEqual([
  ['systemsetup', '-setremotelogin', 'on'],
  ['launchctl', 'enable', 'system/com.apple.screensharing'],
  ['launchctl', 'bootstrap', 'system', '/System/Library/LaunchDaemons/com.apple.screensharing.plist'],
]);
expect(fileVaultIsOn('FileVault is On.')).toBe(true);
expect(fileVaultIsOn('FileVault is Off.')).toBe(false);
expect(loginItemScript('/Applications/OrbStack.app')).toContain('/Applications/OrbStack.app');
expect(() => loginItemScript('/Applications/Bad".app')).toThrow();   // no quotes or backslashes
```

- [ ] **Step 2:** `npm test -- macos-server`. Expected: FAIL.
- [ ] **Step 3:** Implement `macos-server.ts`.
- [ ] **Step 4: Wire into `macos.ts`.**
  - Inside the existing `power` block, run `serverPowerCommands(power)`.
  - New item `remote-access`: run `REMOTE_ACCESS_COMMANDS` with `continueOnError`; then `log.warn("Screen Sharing may be view-only until it is switched on once in System Settings > General > Sharing.")`.
  - New item `auto-login`: skip in dry-run. Run `fdesetup status`; if `fileVaultIsOn`, throw `"FileVault is on. Auto-login needs it off."`. Otherwise run `sudo sysadminctl -autologin set -userName <user>` through `runInteractive` so macOS asks for the password itself; the password never passes through this program.
  - New item `login-items`: for each path in `config.macos.login_items` (string array) that exists on disk, run `osascript -e loginItemScript(path)` as the user.
  - Add the three ids to `items`. They have no `sectionKeyByItem` entry and are not part of the defaults backup.
- [ ] **Step 5:** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 6:** Commit: `feat(macos): power-failure restart, remote access, auto-login and login items`.

---

### Task 5: `localai` module (oMLX)

**Files:**
- Create: `src/modules/localai-config.ts`, `src/modules/localai.ts`, `tests/localai-config.test.ts`
- Modify: `src/modules/index.ts` (register after `aiModule`), `src/status.ts` (`omlx` in `MANAGED_FORMULAS`)

**Interfaces — Produces** (`src/modules/localai-config.ts`):

```ts
export interface LocalAiSettings { modelDir: string; listen: 'localhost' | 'all'; port: number; customKernel: boolean; memoryGuardGb?: number }
export function resolveLocalAiSettings(profile: ProfileConfig, home: string): LocalAiSettings;
export function generateApiKey(): string;                     // 32 lowercase hex characters
export function buildOmlxSettings(existing: Record<string, unknown>, s: LocalAiSettings, apiKey: string | null): Record<string, unknown>;
export function omlxInstallCommand(s: LocalAiSettings): string[];
export const OMLX_KEYCHAIN_SERVICE = 'omlx-api-key';
```

Defaults: `modelDir: <home>/.omlx/models`, `listen: 'localhost'`, `port: 8000`, `customKernel: false`. `buildOmlxSettings` deep-merges into `existing` and sets `server.host` (`127.0.0.1` or `0.0.0.0`), `server.port`, `model.model_dirs: [modelDir]`; with `listen: 'all'` it sets `auth.api_key` and throws if `apiKey` is null; `memory.memory_guard_custom_ceiling_gb` only when `memoryGuardGb` is set.

- [ ] **Step 1: Write the failing tests**

```ts
const home = '/Users/x';
const d = resolveLocalAiSettings({ name: 'p', description: '', config: {} }, home);
expect(d).toEqual({ modelDir: '/Users/x/.omlx/models', listen: 'localhost', port: 8000, customKernel: false });
expect(generateApiKey()).toMatch(/^[0-9a-f]{32}$/);
expect(generateApiKey()).not.toBe(generateApiKey());
const all = { ...d, listen: 'all' as const };
expect(() => buildOmlxSettings({}, all, null)).toThrow();
const out = buildOmlxSettings({ ui: { theme: 'dark' }, server: { log_level: 'info' } }, all, 'k'.repeat(32)) as any;
expect(out.ui.theme).toBe('dark'); expect(out.server.log_level).toBe('info');
expect(out.server.host).toBe('0.0.0.0'); expect(out.server.port).toBe(8000);
expect(out.model.model_dirs).toEqual(['/Users/x/.omlx/models']);
expect(out.auth.api_key).toBe('k'.repeat(32));
expect((buildOmlxSettings({}, d, null) as any).server.host).toBe('127.0.0.1');
expect((buildOmlxSettings({}, d, null) as any).auth).toBeUndefined();
expect((buildOmlxSettings({}, d, null) as any).memory).toBeUndefined();
expect(omlxInstallCommand(d)).toEqual(['bash', '-c', 'echo y | brew install jundot/omlx/omlx']);
expect(omlxInstallCommand({ ...d, customKernel: true })).toEqual(['brew', 'install', 'jundot/omlx/omlx', '--with-custom-kernel']);
```

- [ ] **Step 2:** `npm test -- localai-config`. Expected: FAIL.
- [ ] **Step 3:** Implement `localai-config.ts`.
- [ ] **Step 4: Implement `localai.ts`** — `localaiModule: ModuleV2`, name `localai`, label `Local AI`, `dependencies: ['core', 'ios']`, items `omlx` and `omlx-service`.
  - `omlx`: detect with `brewFormulaInstalled('omlx')`. Install: `brew tap jundot/omlx <the project's GitHub repo URL>`; if `customKernel`, first `xcodebuild -downloadComponent MetalToolchain`; then `omlxInstallCommand`.
  - `omlx-service`: detect = `brew services list` shows `omlx` as `started`. Install: read `~/.omlx/settings.json` (missing → `{}`; unparseable → throw `"~/.omlx/settings.json is not valid JSON; fix or move it, then run again"`, and write nothing). When `listen` is `all`: read the key with `security find-generic-password -s omlx-api-key -a <user> -w`; if absent, `generateApiKey()` and store it with `security add-generic-password -U -s omlx-api-key -a <user> -w <key>`. Write the merged settings with mode `0600`. `brew services restart omlx`. Poll the local `/health` endpoint on the configured port with `curl -fsS` for up to 60 s; a timeout is a `log.warn`, not a failure. Finish with a `log.info` saying where the key is (the keychain item name), never its value.
  - Dry-run: no file is read or written and the key is not generated; print the settings that would be written with the key shown as `<redacted>`.
- [ ] **Step 5:** `npm test && npm run typecheck`. Expected: PASS (the smoke test now covers `localai`).
- [ ] **Step 6:** Commit: `feat(localai): oMLX as a background service with a keychain-held key`.

---

### Task 6: `runner` module (GitHub Actions runners)

One runner per repo, each in its own folder, each started at boot by a LaunchDaemon that runs as the `runner` user (that user never logs in, so a LaunchAgent would not start).

**Files:**
- Create: `src/modules/github-runner-config.ts`, `src/modules/github-runner.ts`, `tests/github-runner-config.test.ts`
- Modify: `src/modules/index.ts` (register after `localaiModule`)

**Interfaces — Produces** (`src/modules/github-runner-config.ts`):

```ts
export interface RunnerSettings { user: string; repos: string[]; labels: string[]; workDir: string }   // workDir absolute
export function resolveRunnerSettings(profile: ProfileConfig): RunnerSettings;
export function repoName(repo: string): string;                                   // 'JARMourato/Playrr' -> 'Playrr'
export function runnerDir(s: RunnerSettings, repo: string): string;
export function tarballName(tag: string): string;                                 // 'v2.330.0' -> 'actions-runner-osx-arm64-2.330.0.tar.gz'
export function configArgs(s: RunnerSettings, repo: string, token: string, host: string): string[];
export function daemonLabel(repo: string): string;
export function daemonPlist(s: RunnerSettings, repo: string): string;
```

Defaults: `user: 'runner'`, `repos: []`, `labels: ['self-hosted', 'macOS', 'ARM64', 'factory']`, `work_dir: '~/actions-runner'` where `~` means the runner user's home (`/Users/<user>`). Validation in `resolveRunnerSettings` (throw on failure): user matches `/^[a-z_][a-z0-9_-]{0,30}$/`; each repo matches `/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/` and contains no `..`; each label matches `/^[A-Za-z0-9_.-]+$/`.

- [ ] **Step 1: Write the failing tests**

```ts
const p = (runner: object) => ({ name: 'p', description: '', config: { runner } });
const s = resolveRunnerSettings(p({ repos: ['JARMourato/Playrr'] }));
expect(s).toEqual({ user: 'runner', repos: ['JARMourato/Playrr'],
  labels: ['self-hosted', 'macOS', 'ARM64', 'factory'], workDir: '/Users/runner/actions-runner' });
expect(() => resolveRunnerSettings(p({ repos: ['bad repo'] }))).toThrow();
expect(() => resolveRunnerSettings(p({ repos: ['a/..'] }))).toThrow();
expect(() => resolveRunnerSettings(p({ user: 'Run Ner' }))).toThrow();
expect(runnerDir(s, 'JARMourato/Playrr')).toBe('/Users/runner/actions-runner/Playrr');
expect(tarballName('v2.330.0')).toBe('actions-runner-osx-arm64-2.330.0.tar.gz');
const args = configArgs(s, 'JARMourato/Playrr', 'TOK', 'factory');
expect(args.slice(2)).toEqual(['--token', 'TOK', '--name', 'factory-Playrr',
  '--labels', 'factory', '--work', '_work', '--unattended', '--replace']);   // built-in labels are not repeated
expect(args[0]).toBe('--url'); expect(args[1].endsWith('/JARMourato/Playrr')).toBe(true);
expect(daemonLabel('JARMourato/Playrr')).toBe('com.jarmourato.actions-runner.Playrr');
const plist = daemonPlist(s, 'JARMourato/Playrr');
expect(plist).toContain('<key>UserName</key>\n\t<string>runner</string>');
expect(plist).toContain('/Users/runner/actions-runner/Playrr/run.sh');
expect(plist).toContain('<key>KeepAlive</key>'); expect(plist).toContain('<key>RunAtLoad</key>');
```

- [ ] **Step 2:** `npm test -- github-runner-config`. Expected: FAIL.
- [ ] **Step 3:** Implement `github-runner-config.ts`. `configArgs` gives the repo's github.com page as `--url`. The plist also sets `WorkingDirectory` to the runner folder, `StandardOutPath` and `StandardErrorPath` to `<runnerDir>/runner.log`, and `EnvironmentVariables.PATH` to `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`.
- [ ] **Step 4: Implement `github-runner.ts`** — `runnerModule: ModuleV2`, name `runner`, label `GitHub Runner`, `dependencies: ['core', 'ios']`, items `user`, `register`, `service`. With `repos` empty every item is a no-op with an info line.
  - `user`: detect `id -u <user>`. Install: `sudo sysadminctl -addUser <user> -fullName "CI Runner" -password <random 32 hex> -home /Users/<user>` (standard account; no `-admin`); `sudo dscl . create /Users/<user> IsHidden 1`; `sudo xcodebuild -license accept` with `continueOnError`. The random password is not stored or printed.
  - `register`: detect `sudo test -f <runnerDir>/.runner` for every repo. Install per repo that is not registered: tag from `gh api repos/actions/runner/releases/latest --jq .tag_name`; `sudo -u <user> mkdir -p <runnerDir>`; fetch the release asset named `tarballName(tag)` from the `actions/runner` release for that tag with `curl -fsSL` and unpack it with `tar xzf` as the runner user; token from `gh api -X POST repos/<repo>/actions/runners/registration-token --jq .token`; `sudo -u <user> <runnerDir>/config.sh ...configArgs(...)` with `host` from `scutil --get LocalHostName`. If the token call fails, throw `"gh could not get a runner token for <repo>; run 'gh auth refresh -s repo' as an admin of the repo"`.
  - `service`: detect `sudo launchctl print system/<daemonLabel>` for every repo. Install: write `daemonPlist` to `/Library/LaunchDaemons/<daemonLabel>.plist` (owner `root:wheel`, mode `644`) through `sudo tee`, then `sudo launchctl bootstrap system <plist path>`.
  - Dry-run: print each command with the token as `<redacted>`; make no `gh` call.
- [ ] **Step 5:** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 6:** Commit: `feat(runner): self-hosted GitHub runners under a separate user`.

---

### Task 7: The profile, reset and status, docs, and the dry runs

**Files:**
- Create: `profiles/factory.yaml`, `tests/profiles.test.ts`
- Modify: `src/reset.ts`, `README.md`, `docs/superpowers/specs/2026-12-09-factory-profile-design.md` (only if a fact changed during the build)

- [ ] **Step 1: Write the failing test** (`tests/profiles.test.ts`): for each of `factory.yaml`, `work.yaml`, `minimal.yaml`, parse the YAML and, for every module in `modules`, when the profile has an array under that module's name (skipping `mas`), assert each id is in that module's `items`. `server.yaml` is exempt from this check for its known `docker` id only; assert that exemption explicitly so a second unknown id still fails. Also assert for `factory`: `config.homeserver.source === 'repo'`, `start_services === false`, `plex_data_dir === '/Volumes/Data/Plex Media Server'`, `config.localai.listen === 'all'`, `config.runner.repos` equals `['JARMourato/Playrr', 'JARMourato/Reeder', 'JARMourato/Player']`, and `config.git` deep-equals the `config.git` of `server.yaml`.
- [ ] **Step 2:** `npm test -- profiles`. Expected: FAIL, `factory.yaml` not found.
- [ ] **Step 3: Create `profiles/factory.yaml`:**

```yaml
name: factory
description: "Media server plus software factory — Plex stack, Xcode, coding agents, oMLX, GitHub runners"

core: [jq, curl, wget, tree, bat, fd, ripgrep, htop, bun, gh, tmux]
terminal: [oh-my-zsh, powerline, theme, fonts]
languages: []
ios: [xcode, swiftlint, swiftformat, xcbeautify, asc, xcodegen, flowdeck]
cloud: [orbstack, docker-compose]
apps: [tailscale-app, google-chrome]
ai: [claude, claude-code, codex]
localai: [omlx, omlx-service]
runner: [user, register, service]
mas:
  - { id: 937984704, name: Amphetamine }
homeserver: [hostname, plex, automounter, repo, volumes, plex-symlink, decrypt-env, docker-start, backup-scripts]
macos: [dock, finder, keyboard, power, menu-bar, window-tiling, xcode, remote-access, auto-login, login-items]
macos_complex: [spotlight]
cleanup: [GarageBand.app, iMovie.app, Keynote.app, Numbers.app, Pages.app]
encryption: true

config:
  # git: copy this block unchanged from profiles/server.yaml
  homeserver:
    source: repo
    repo: JARMourato/homeserver
    plex_data_dir: /Volumes/Data/Plex Media Server
    start_services: false   # set to true after Plex data and container config are moved
  localai:
    listen: all             # reachable over Tailscale; a key is generated and kept in the keychain
    port: 8000
    custom_kernel: true     # needs full Xcode and its Metal toolchain
  runner:
    user: runner
    repos: [JARMourato/Playrr, JARMourato/Reeder, JARMourato/Player]
    labels: [self-hosted, macOS, ARM64, factory]
  ios:
    xcode_version: latest
    simulator_runtimes: [iOS]
  macos:
    login_items:
      - /Applications/Plex Media Server.app
      - /Applications/OrbStack.app
      - /Applications/Tailscale.app
    power:
      sleep_on_power: 0
      disable_power_nap: true
      restart_after_power_failure: true
      disable_disk_sleep: true
```

Then copy the `config.git` block, and the `dock`, `finder`, `keyboard`, `menu_bar` and `window_tiling` blocks under `config.macos`, unchanged from `profiles/server.yaml`.
- [ ] **Step 4:** `npm test`. Expected: PASS, all files.
- [ ] **Step 5: `reset.ts`.** Add a step `removeFactoryArtifacts(dryRun)`: for each `/Library/LaunchDaemons/com.jarmourato.actions-runner.*.plist`, `sudo launchctl bootout system <path>` then remove the plist; `brew services stop omlx` when the formula is installed; add `omlx` to the formulas the reset uninstalls. It does not delete the `runner` user, `/Users/runner`, `~/.omlx` or the homeserver clone; it prints one line naming each of those so João can remove them by hand. Add the step to the numbered list the reset prints.
- [ ] **Step 6: README.** Add a `factory` row to the profile table: "Media server plus software factory: Plex stack from the homeserver repo, Xcode, Claude Code and Codex, oMLX, GitHub runners". Add a short "After the first run on the Mac mini" list: activate FlowDeck; move Plex data and container config; set `start_services: true` and run again; switch Screen Sharing on once in System Settings if it is view-only.
- [ ] **Step 7: Verify.** Write the comparison files to the session scratchpad, shown here as `$OUT`.

Run: `npm run typecheck && npm test && npm run build` — Expected: all pass.

Run: `node dist/index.js --profile factory --dry-run` — Expected: ends with the dry-run summary; every command line is prefixed `[dry-run]` or is a read-only check; no key or token value appears; afterwards `ls ~/.omlx` fails and `ls /Library/LaunchDaemons | grep -c actions-runner` prints `0`. The hostname step asks one question; press Enter.

Run: build `origin/main` in a temporary git worktree and capture `node dist/index.js --profile server --dry-run > $OUT/server-before.txt`; capture the same from the feature branch into `$OUT/server-after.txt`; `diff` the two — Expected: no differences other than the Plex link wording and the "OrbStack or Docker" warning text.
- [ ] **Step 8:** Commit: `feat: factory profile`.

---

## Checked only on the Mac mini (not part of this plan's tests)

- Whether simulator UI tests can run under the `runner` user, which has no desktop session.
- Whether Prowlarr and Jellyfin still need `DOTNET_EnableArm64Sve=0` on the M5.
- Whether three builds at once leave Plex enough memory.
- FlowDeck licence activation (2 of 2 machines are in use today).
