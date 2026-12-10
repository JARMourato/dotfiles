// Tests added for the whole-branch review findings (2026-12-10).
import { describe, expect, it } from 'vitest';
import { resolveRunnerSettings } from '../src/modules/github-runner-config';
import { resolveHomeserverSettings } from '../src/modules/homeserver-config';
import { missingRuntimes, xcodesInstallArgs } from '../src/modules/ios-config';
import { buildOmlxSettings, resolveLocalAiSettings, settingsApplied, storeApiKey } from '../src/modules/localai-config';
import { autoLoginArgs } from '../src/modules/macos-server';

const home = '/Users/x';
const prof = (config: object) => ({ name: 'p', description: '', config }) as never;

describe('oMLX key storage', () => {
  const key = 'a1b2c3d4'.repeat(4);

  it('never repeats the key when the keychain refuses it', async () => {
    const failing = async (_cmd: string, args: string[]) => ({
      ok: false, stdout: '', stderr: `Command failed with exit code 1: security ${args.join(' ')}`,
    });
    let message = '';
    try {
      await storeApiKey(failing, 'x', key);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain(key);
    expect(message).toMatch(/keychain/i);
  });

  it('stores under the fixed service name for the given user', async () => {
    const calls: string[][] = [];
    await storeApiKey(async (cmd, args) => { calls.push([cmd, ...args]); return { ok: true, stdout: '', stderr: '' }; }, 'x', key);
    expect(calls).toEqual([['security', 'add-generic-password', '-U', '-s', 'omlx-api-key', '-a', 'x', '-w', key]]);
  });
});

describe('oMLX settings drift', () => {
  const s = resolveLocalAiSettings(prof({ localai: { listen: 'all' } }), home);

  it('is applied when the file already holds what we would write', () => {
    expect(settingsApplied(buildOmlxSettings({ other: 1 }, s, 'k'.repeat(32)), s)).toBe(true);
  });

  it('is not applied when address, port, model folder, key or memory differ', () => {
    const good = buildOmlxSettings({}, s, 'k'.repeat(32)) as any;
    expect(settingsApplied({}, s)).toBe(false);
    expect(settingsApplied({ ...good, server: { host: '127.0.0.1', port: 8000 } }, s)).toBe(false);
    expect(settingsApplied({ ...good, server: { host: '0.0.0.0', port: 9 } }, s)).toBe(false);
    expect(settingsApplied({ ...good, model: { model_dirs: ['/elsewhere'] } }, s)).toBe(false);
    expect(settingsApplied({ ...good, auth: {} }, s)).toBe(false);
    expect(settingsApplied(good, { ...s, memoryGuardGb: 40 })).toBe(false);
  });
});

describe('Xcode selection and simulator runtimes', () => {
  it('selects the Xcode it installs, so xcodebuild works afterwards', () => {
    expect(xcodesInstallArgs('latest')).toEqual(['install', '--latest', '--select', '--experimental-unxip']);
    expect(xcodesInstallArgs('27.2')).toEqual(['install', '27.2', '--select', '--experimental-unxip']);
  });

  it('finds which wanted runtimes are not installed yet', () => {
    const listing = '== Runtimes ==\niOS 27.2 (27.2 - 24B8117) - com.apple.CoreSimulator.SimRuntime.iOS-27-2\ntvOS 27.2 (27.2 - 24K150) - com.apple.CoreSimulator.SimRuntime.tvOS-27-2\n';
    expect(missingRuntimes(listing, ['iOS', 'tvOS'])).toEqual([]);
    expect(missingRuntimes(listing, ['iOS', 'watchOS'])).toEqual(['watchOS']);
    expect(missingRuntimes('', ['iOS'])).toEqual(['iOS']);
    expect(missingRuntimes(listing, undefined)).toEqual([]);
  });
});

describe('auto-login command', () => {
  it('asks macOS to prompt for the password', () => {
    expect(autoLoginArgs('joao')).toEqual(['sysadminctl', '-autologin', 'set', '-userName', 'joao', '-password', '-']);
  });
});

describe('names that could be read as options or relative paths', () => {
  it('rejects a repo starting with a dash', () => {
    expect(() => resolveRunnerSettings(prof({ runner: { repos: ['-x/y'] } }))).toThrow();
    expect(() => resolveRunnerSettings(prof({ runner: { repos: ['x/-y'] } }))).toThrow();
    expect(() => resolveHomeserverSettings(prof({ homeserver: { repo: '-x/y' } }), home)).toThrow();
  });

  it('requires absolute homeserver paths', () => {
    expect(() => resolveHomeserverSettings(prof({ homeserver: { repo_dir: 'relative/dir' } }), home)).toThrow();
    expect(() => resolveHomeserverSettings(prof({ homeserver: { plex_data_dir: 'Plex' } }), home)).toThrow();
  });
});
