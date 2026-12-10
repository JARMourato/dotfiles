import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { log } from '@clack/prompts';
import type { InstallOptions, ModuleV2 } from '../types';
import { runAsUser, runCommand } from '../utils/shell';
import { ghSignedIn } from './helpers';
import {
  configArgs,
  daemonLabel,
  daemonPlist,
  daemonPlistPath,
  resolveRunnerSettings,
  runnerDir,
  tarballUrl,
  type RunnerSettings,
} from './github-runner-config';

const items = [
  { id: 'user', label: 'Runner user', description: 'A separate standard account the runners run as' },
  { id: 'register', label: 'Register runners', description: 'One self-hosted runner per repo' },
  { id: 'service', label: 'Start runners at boot' },
];

/** Run a command as the runner user. */
function asRunner(s: RunnerSettings, args: string[], opts: { dryRun?: boolean }) {
  return runCommand('sudo', ['-u', s.user, '-H', ...args], { dryRun: opts.dryRun, continueOnError: true });
}

async function userExists(user: string): Promise<boolean> {
  return (await runCommand('id', ['-u', user], { continueOnError: true })).ok;
}

async function isRegistered(s: RunnerSettings, repo: string): Promise<boolean> {
  return (await runCommand('sudo', ['-n', 'test', '-f', path.join(runnerDir(s, repo), '.runner')], { continueOnError: true })).ok;
}

async function serviceLoaded(repo: string): Promise<boolean> {
  return (await runCommand('launchctl', ['print', `system/${daemonLabel(repo)}`], { continueOnError: true })).ok;
}

async function createUser(s: RunnerSettings, opts: InstallOptions): Promise<void> {
  if (!(await userExists(s.user))) {
    // The account never logs in, so its password is random and thrown away.
    const password = opts.dryRun ? '<redacted>' : randomBytes(16).toString('hex');
    if (opts.dryRun) {
      log.info(`[dry-run] sudo sysadminctl -addUser ${s.user} -fullName "CI Runner" -password <redacted> -home /Users/${s.user}`);
    } else {
      const add = await runCommand('sudo', ['sysadminctl', '-addUser', s.user, '-fullName', 'CI Runner', '-password', password, '-home', `/Users/${s.user}`], { continueOnError: true });
      if (!add.ok || !(await userExists(s.user))) {
        throw new Error(`Could not create the ${s.user} account`);
      }
    }
    await runCommand('sudo', ['createhomedir', '-c', '-u', s.user], { dryRun: opts.dryRun, continueOnError: true });
    // Keep it off the login window
    await runCommand('sudo', ['dscl', '.', 'create', `/Users/${s.user}`, 'IsHidden', '1'], { dryRun: opts.dryRun, continueOnError: true });
  }
  await runCommand('sudo', ['xcodebuild', '-license', 'accept'], { dryRun: opts.dryRun, continueOnError: true });
}

async function registerRunner(s: RunnerSettings, repo: string, tag: string, host: string, opts: InstallOptions): Promise<void> {
  const dir = runnerDir(s, repo);
  const archive = path.join(dir, 'actions-runner.tar.gz');

  if (opts.dryRun) {
    log.info(`[dry-run] download ${tarballUrl(tag)} into ${dir} as ${s.user}`);
    log.info(`[dry-run] ${dir}/config.sh ${configArgs(s, repo, '<redacted>', host).join(' ')}`);
    return;
  }

  const steps: string[][] = [
    ['mkdir', '-p', dir],
    ['curl', '-fsSL', '-o', archive, tarballUrl(tag)],
    ['tar', 'xzf', archive, '-C', dir],
    ['rm', '-f', archive],
  ];
  for (const step of steps) {
    const result = await asRunner(s, step, opts);
    if (!result.ok) throw new Error(`Runner setup for ${repo} failed at "${step[0]}": ${result.stderr.trim().slice(0, 200)}`);
  }

  const token = await runAsUser('gh', ['api', '-X', 'POST', `repos/${repo}/actions/runners/registration-token`, '--jq', '.token'], { continueOnError: true });
  if (!token.ok || !token.stdout.trim()) {
    throw new Error(`gh could not get a runner token for ${repo}; run 'gh auth refresh -s repo' as an admin of the repo`);
  }

  // config.sh must run from its own folder. The token is not echoed anywhere.
  const config = await asRunner(
    s,
    ['bash', '-c', 'cd "$1" && shift && ./config.sh "$@"', 'config', dir, ...configArgs(s, repo, token.stdout.trim(), host)],
    opts,
  );
  if (!config.ok) {
    throw new Error(`Registering the runner for ${repo} failed. See ${dir}/_diag for details.`);
  }
}

async function installService(s: RunnerSettings, repo: string, opts: InstallOptions): Promise<void> {
  const target = daemonPlistPath(repo);
  if (opts.dryRun) {
    log.info(`[dry-run] write ${target} and load it`);
    return;
  }

  const tmp = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'runner-plist-')), path.basename(target));
  await fs.writeFile(tmp, daemonPlist(s, repo), 'utf8');
  const install = await runCommand('sudo', ['install', '-o', 'root', '-g', 'wheel', '-m', '644', tmp, target], { continueOnError: true });
  await fs.rm(path.dirname(tmp), { recursive: true, force: true });
  if (!install.ok) throw new Error(`Could not write ${target}`);

  const load = await runCommand('sudo', ['launchctl', 'bootstrap', 'system', target], { continueOnError: true });
  if (!load.ok && !(await serviceLoaded(repo))) {
    throw new Error(`Could not start the runner service for ${repo}: ${load.stderr.trim().slice(0, 200)}`);
  }
}

export const runnerModule: ModuleV2 = {
  name: 'runner',
  label: 'GitHub Runner',
  description: 'Self-hosted GitHub Actions runners under a separate user',
  items,
  defaultItems: items.map((item) => item.id),
  dependencies: ['core', 'ios'],
  async detect(selectedItems, opts) {
    const s = resolveRunnerSettings(opts.profile);
    const installed: string[] = [];
    const missing: string[] = [];
    const push = (id: string, ok: boolean) => (ok ? installed : missing).push(id);

    const hasUser = await userExists(s.user);
    if (selectedItems.includes('user')) push('user', hasUser);

    if (selectedItems.includes('register')) {
      let all = hasUser && s.repos.length > 0;
      for (const repo of s.repos) all = all && await isRegistered(s, repo);
      push('register', all);
    }

    if (selectedItems.includes('service')) {
      let all = s.repos.length > 0;
      for (const repo of s.repos) all = all && await serviceLoaded(repo);
      push('service', all);
    }

    return { installed, missing, partial: installed.length > 0 && missing.length > 0 };
  },
  async install(selectedItems, opts) {
    const s = resolveRunnerSettings(opts.profile);
    if (s.repos.length === 0) {
      log.info('No repos in config.runner.repos — no runners set up.');
      return;
    }

    if (selectedItems.includes('user')) {
      await createUser(s, opts);
    }

    const signedIn = opts.dryRun || await ghSignedIn();
    if (selectedItems.includes('register') && !signedIn) {
      log.warn('Runners were not registered: the GitHub CLI is not signed in. Run `gh auth login` as an admin of the repos, then run this profile again.');
    }

    if (selectedItems.includes('register') && signedIn) {
      let tag = 'v0.0.0';
      let host = 'mac';
      if (!opts.dryRun) {
        const latest = await runAsUser('gh', ['api', 'repos/actions/runner/releases/latest', '--jq', '.tag_name'], { continueOnError: true });
        if (!latest.ok || !latest.stdout.trim()) throw new Error('Could not look up the latest actions/runner release with gh');
        tag = latest.stdout.trim();
        host = (await runCommand('scutil', ['--get', 'LocalHostName'], { continueOnError: true })).stdout || 'mac';
      }
      for (const repo of s.repos) {
        if (!opts.dryRun && await isRegistered(s, repo)) continue;
        await registerRunner(s, repo, tag, host, opts);
      }
    }

    if (selectedItems.includes('service')) {
      for (const repo of s.repos) {
        if (!opts.dryRun && await serviceLoaded(repo)) continue;
        if (!opts.dryRun && !(await isRegistered(s, repo))) {
          log.warn(`No service for ${repo} yet: its runner is not registered.`);
          continue;
        }
        await installService(s, repo, opts);
      }
    }
  },
};
