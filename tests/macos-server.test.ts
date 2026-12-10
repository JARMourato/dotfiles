import { describe, expect, it } from 'vitest';
import {
  REMOTE_ACCESS_COMMANDS,
  fileVaultIsOn,
  loginItemScript,
  serverPowerCommands,
} from '../src/modules/macos-server';

describe('serverPowerCommands', () => {
  it('adds nothing when the keys are absent', () => {
    expect(serverPowerCommands({})).toEqual([]);
    expect(serverPowerCommands({ restart_after_power_failure: false })).toEqual([]);
  });

  it('restarts after a power cut and keeps disks awake', () => {
    expect(serverPowerCommands({ restart_after_power_failure: true, disable_disk_sleep: true })).toEqual([
      ['pmset', '-a', 'autorestart', '1'],
      ['pmset', '-a', 'disksleep', '0'],
    ]);
  });
});

describe('REMOTE_ACCESS_COMMANDS', () => {
  it('turns on SSH and Screen Sharing', () => {
    expect(REMOTE_ACCESS_COMMANDS).toEqual([
      ['systemsetup', '-setremotelogin', 'on'],
      ['launchctl', 'enable', 'system/com.apple.screensharing'],
      ['launchctl', 'bootstrap', 'system', '/System/Library/LaunchDaemons/com.apple.screensharing.plist'],
    ]);
  });
});

describe('fileVaultIsOn', () => {
  it('reads fdesetup status output', () => {
    expect(fileVaultIsOn('FileVault is On.')).toBe(true);
    expect(fileVaultIsOn('FileVault is Off.')).toBe(false);
    expect(fileVaultIsOn('FileVault is Off.\nDeferred enablement appears to be active for user x.')).toBe(false);
  });

  it('treats unreadable output as on, so auto-login is refused', () => {
    expect(fileVaultIsOn('')).toBe(true);
  });
});

describe('loginItemScript', () => {
  it('adds the app as a hidden login item unless it is there', () => {
    const script = loginItemScript('/Applications/OrbStack.app');
    expect(script).toContain('"/Applications/OrbStack.app"');
    expect(script).toContain('login item');
    expect(script).toContain('hidden:true');
  });

  it('rejects a path that could break out of the script', () => {
    expect(() => loginItemScript('/Applications/Bad".app')).toThrow();
    expect(() => loginItemScript('/Applications/Bad\\.app')).toThrow();
    expect(() => loginItemScript('relative.app')).toThrow();
  });
});
