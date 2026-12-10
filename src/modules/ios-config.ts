const SIMULATOR_PLATFORMS = new Set(['iOS', 'watchOS', 'tvOS', 'visionOS']);

/** Arguments for `xcodes` that install the configured Xcode version. */
export function xcodesInstallArgs(version: string | undefined): string[] {
  const wanted = (version ?? 'latest').trim();
  if (wanted === '' || wanted === 'latest') return ['install', '--latest', '--experimental-unxip'];
  if (!/^[0-9][0-9A-Za-z. ]*$/.test(wanted)) {
    throw new Error(`Invalid config.ios.xcode_version: ${wanted}`);
  }
  return ['install', wanted, '--experimental-unxip'];
}

/** One `xcodebuild -downloadPlatform` command per configured simulator runtime. */
export function simulatorCommands(runtimes: string[] | undefined): string[][] {
  return (runtimes ?? []).map((platform) => {
    if (!SIMULATOR_PLATFORMS.has(platform)) {
      throw new Error(`Unknown simulator runtime: ${platform} (use iOS, watchOS, tvOS or visionOS)`);
    }
    return ['xcodebuild', '-downloadPlatform', platform];
  });
}

/** FlowDeck's official installer: no prompts, no sudo, installs under ~/.local. */
export const FLOWDECK_INSTALL: string[] = ['bash', '-c', 'curl -sSL https://flowdeck.studio/install.sh | sh'];
