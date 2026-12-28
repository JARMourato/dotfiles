import { describe, expect, it } from 'vitest';
import {
  configArgs,
  daemonLabel,
  daemonPlist,
  repoName,
  resolveRunnerSettings,
  runnerDir,
  tarballName,
  tarballUrl,
} from '../src/modules/github-runner-config';

const p = (runner: object) => ({ name: 'p', description: '', config: { runner } }) as never;
const s = resolveRunnerSettings(p({ repos: ['JARMourato/Playrr'] }));

describe('resolveRunnerSettings', () => {
  it('fills in the defaults', () => {
    expect(s).toEqual({
      user: 'runner',
      repos: ['JARMourato/Playrr'],
      labels: ['self-hosted', 'macOS', 'ARM64', 'factory'],
      workDir: '/Users/runner/actions-runner',
    });
    expect(resolveRunnerSettings({ name: 'p', description: '', config: {} }).repos).toEqual([]);
  });

  it('puts the work folder under the chosen user', () => {
    expect(resolveRunnerSettings(p({ user: 'ci', work_dir: '~/r' })).workDir).toBe('/Users/ci/r');
  });

  it('rejects names that could escape a path or a plist', () => {
    expect(() => resolveRunnerSettings(p({ repos: ['bad repo'] }))).toThrow();
    expect(() => resolveRunnerSettings(p({ repos: ['a/..'] }))).toThrow();
    expect(() => resolveRunnerSettings(p({ repos: ['a/b/c'] }))).toThrow();
    expect(() => resolveRunnerSettings(p({ repos: ['a/<b>'] }))).toThrow();
    expect(() => resolveRunnerSettings(p({ user: 'Run Ner' }))).toThrow();
    expect(() => resolveRunnerSettings(p({ user: 'root' }))).toThrow();
    expect(() => resolveRunnerSettings(p({ labels: ['ok', 'not ok'] }))).toThrow();
    expect(() => resolveRunnerSettings(p({ work_dir: 'relative' }))).toThrow();
  });

  it('rejects two repos that would share a folder', () => {
    expect(() => resolveRunnerSettings(p({ repos: ['a/App', 'b/App'] }))).toThrow();
  });
});

describe('paths and names', () => {
  it('derives one folder and one service per repo', () => {
    expect(repoName('JARMourato/Playrr')).toBe('Playrr');
    expect(runnerDir(s, 'JARMourato/Playrr')).toBe('/Users/runner/actions-runner/Playrr');
    expect(daemonLabel('JARMourato/Playrr')).toBe('com.jarmourato.actions-runner.Playrr');
  });

  it('names the release download for Apple Silicon', () => {
    expect(tarballName('v2.330.0')).toBe('actions-runner-osx-arm64-2.330.0.tar.gz');
    expect(tarballUrl('v2.330.0').endsWith('/actions/runner/releases/download/v2.330.0/actions-runner-osx-arm64-2.330.0.tar.gz')).toBe(true);
    expect(() => tarballName('latest; rm')).toThrow();
  });
});

describe('configArgs', () => {
  it('registers unattended with only the extra labels', () => {
    const args = configArgs(s, 'JARMourato/Playrr', 'TOK', 'factory');
    expect(args[0]).toBe('--url');
    expect(args[1].endsWith('/JARMourato/Playrr')).toBe(true);
    expect(args.slice(2)).toEqual([
      '--token', 'TOK', '--name', 'factory-Playrr', '--labels', 'factory', '--work', '_work', '--unattended', '--replace',
    ]);
  });

  it('leaves --labels out when only the built-in ones are set', () => {
    const plain = resolveRunnerSettings(p({ repos: ['a/b'], labels: ['self-hosted', 'macOS', 'ARM64'] }));
    expect(configArgs(plain, 'a/b', 'TOK', 'h')).not.toContain('--labels');
  });
});

describe('daemonPlist', () => {
  const plist = daemonPlist(s, 'JARMourato/Playrr');

  it('runs run.sh as the runner user at boot and keeps it alive', () => {
    expect(plist).toContain('<key>UserName</key>\n\t<string>runner</string>');
    expect(plist).toContain('<string>/Users/runner/actions-runner/Playrr/run.sh</string>');
    expect(plist).toContain('<key>KeepAlive</key>\n\t<true/>');
    expect(plist).toContain('<key>RunAtLoad</key>\n\t<true/>');
    expect(plist).toContain('<key>Label</key>\n\t<string>com.jarmourato.actions-runner.Playrr</string>');
    expect(plist).toContain('<key>WorkingDirectory</key>\n\t<string>/Users/runner/actions-runner/Playrr</string>');
    expect(plist).toContain('/opt/homebrew/bin');
  });

  it('is a well-formed property list', () => {
    expect(plist.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(plist.trimEnd().endsWith('</plist>')).toBe(true);
  });
});
