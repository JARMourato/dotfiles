import { describe, expect, it } from 'vitest';
import { FLOWDECK_INSTALL, simulatorCommands, xcodesInstallArgs } from '../src/modules/ios-config';

describe('xcodesInstallArgs', () => {
  it('installs the latest Xcode when no version is set', () => {
    expect(xcodesInstallArgs(undefined)).toEqual(['install', '--latest', '--select', '--experimental-unxip']);
    expect(xcodesInstallArgs('latest')).toEqual(['install', '--latest', '--select', '--experimental-unxip']);
  });

  it('installs a pinned version', () => {
    expect(xcodesInstallArgs('27.2')).toEqual(['install', '27.2', '--select', '--experimental-unxip']);
  });

  it('rejects a version that could be read as an option', () => {
    expect(() => xcodesInstallArgs('--help')).toThrow();
  });
});

describe('simulatorCommands', () => {
  it('downloads nothing when no runtime is set', () => {
    expect(simulatorCommands(undefined)).toEqual([]);
  });

  it('downloads each named platform', () => {
    expect(simulatorCommands(['iOS'])).toEqual([['xcodebuild', '-downloadPlatform', 'iOS']]);
  });

  it('rejects an unknown platform', () => {
    expect(() => simulatorCommands(['iOS; rm'])).toThrow();
  });
});

describe('FLOWDECK_INSTALL', () => {
  it('pipes the official install script to sh', () => {
    expect(FLOWDECK_INSTALL.slice(0, 2)).toEqual(['bash', '-c']);
    expect(FLOWDECK_INSTALL[2]).toContain('flowdeck.studio/install.sh');
  });
});
