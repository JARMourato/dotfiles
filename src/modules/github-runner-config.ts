import path from 'node:path';
import type { ProfileConfig } from '../types';

export interface RunnerSettings {
  /** The macOS account the runners run as. Never an admin. */
  user: string;
  /** owner/name, one runner each */
  repos: string[];
  labels: string[];
  /** Absolute folder that holds one sub-folder per repo */
  workDir: string;
}

const USER_PATTERN = /^[a-z_][a-z0-9_-]{0,30}$/;
/** Each part starts with a letter or digit, so it can never be read as a command option. */
const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const LABEL_PATTERN = /^[A-Za-z0-9_.-]+$/;
const TAG_PATTERN = /^v[0-9]+\.[0-9]+\.[0-9]+$/;
const RESERVED_USERS = new Set(['root', 'daemon', 'nobody', 'admin', 'wheel']);
/** GitHub adds these to every self-hosted macOS Apple Silicon runner by itself. */
const BUILT_IN_LABELS = new Set(['self-hosted', 'macos', 'arm64']);

export function resolveRunnerSettings(profile: ProfileConfig): RunnerSettings {
  const cfg = profile.config.runner ?? {};

  const user = cfg.user ?? 'runner';
  if (!USER_PATTERN.test(user) || RESERVED_USERS.has(user)) {
    throw new Error(`Invalid config.runner.user: ${user}`);
  }

  const repos = cfg.repos ?? [];
  for (const repo of repos) {
    if (typeof repo !== 'string' || !REPO_PATTERN.test(repo) || repo.includes('..')) {
      throw new Error(`Invalid config.runner.repos entry: ${String(repo)} (use owner/name)`);
    }
  }
  const names = repos.map(repoName);
  if (new Set(names).size !== names.length) {
    throw new Error('config.runner.repos has two repos with the same name; they would share a folder');
  }

  const labels = cfg.labels ?? ['self-hosted', 'macOS', 'ARM64', 'factory'];
  for (const label of labels) {
    if (typeof label !== 'string' || !LABEL_PATTERN.test(label)) {
      throw new Error(`Invalid config.runner.labels entry: ${String(label)}`);
    }
  }

  const home = `/Users/${user}`;
  const rawDir = cfg.work_dir ?? '~/actions-runner';
  const workDir = rawDir === '~' ? home : rawDir.startsWith('~/') ? path.join(home, rawDir.slice(2)) : rawDir;
  if (!path.isAbsolute(workDir) || workDir.includes('..') || /["<>&\n]/.test(workDir)) {
    throw new Error(`Invalid config.runner.work_dir: ${rawDir}`);
  }

  return { user, repos, labels, workDir };
}

/** 'JARMourato/Playrr' -> 'Playrr' */
export function repoName(repo: string): string {
  return repo.split('/')[1];
}

export function runnerDir(s: RunnerSettings, repo: string): string {
  return path.join(s.workDir, repoName(repo));
}

/** 'v2.330.0' -> 'actions-runner-osx-arm64-2.330.0.tar.gz' */
export function tarballName(tag: string): string {
  if (!TAG_PATTERN.test(tag)) throw new Error(`Unexpected actions/runner release tag: ${tag}`);
  return `actions-runner-osx-arm64-${tag.slice(1)}.tar.gz`;
}

export function tarballUrl(tag: string): string {
  return `https://github.com/actions/runner/releases/download/${tag}/${tarballName(tag)}`;
}

/** Arguments for the runner's config.sh. The token is short-lived; never log these. */
export function configArgs(s: RunnerSettings, repo: string, token: string, host: string): string[] {
  const extraLabels = s.labels.filter((label) => !BUILT_IN_LABELS.has(label.toLowerCase()));
  const safeHost = host.trim().replace(/[^A-Za-z0-9-]/g, '-') || 'mac';
  return [
    '--url', `https://github.com/${repo}`,
    '--token', token,
    '--name', `${safeHost}-${repoName(repo)}`,
    ...(extraLabels.length > 0 ? ['--labels', extraLabels.join(',')] : []),
    '--work', '_work',
    '--unattended',
    '--replace',
  ];
}

export function daemonLabel(repo: string): string {
  return `com.jarmourato.actions-runner.${repoName(repo)}`;
}

export function daemonPlistPath(repo: string): string {
  return `/Library/LaunchDaemons/${daemonLabel(repo)}.plist`;
}

/**
 * A LaunchDaemon that starts the runner at boot as the runner user.
 * (A LaunchAgent would need that user to be logged in, and it never is.)
 */
export function daemonPlist(s: RunnerSettings, repo: string): string {
  const dir = runnerDir(s, repo);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>Label</key>',
    `\t<string>${daemonLabel(repo)}</string>`,
    '\t<key>UserName</key>',
    `\t<string>${s.user}</string>`,
    '\t<key>ProgramArguments</key>',
    '\t<array>',
    `\t\t<string>${dir}/run.sh</string>`,
    '\t</array>',
    '\t<key>WorkingDirectory</key>',
    `\t<string>${dir}</string>`,
    '\t<key>RunAtLoad</key>',
    '\t<true/>',
    '\t<key>KeepAlive</key>',
    '\t<true/>',
    '\t<key>StandardOutPath</key>',
    `\t<string>${dir}/runner.log</string>`,
    '\t<key>StandardErrorPath</key>',
    `\t<string>${dir}/runner.log</string>`,
    '\t<key>EnvironmentVariables</key>',
    '\t<dict>',
    '\t\t<key>PATH</key>',
    '\t\t<string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>',
    '\t\t<key>HOME</key>',
    `\t\t<string>/Users/${s.user}</string>`,
    '\t</dict>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}
