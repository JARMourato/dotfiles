/**
 * Pure builders for the server-style macOS items. Every command here is an
 * argv that the caller runs with sudo.
 */

function isTrue(value: unknown): boolean {
  return value === true || value === 'true';
}

/** Extra pmset commands for a machine that must come back by itself. */
export function serverPowerCommands(power: Record<string, unknown>): string[][] {
  const commands: string[][] = [];
  if (isTrue(power.restart_after_power_failure)) commands.push(['pmset', '-a', 'autorestart', '1']);
  if (isTrue(power.disable_disk_sleep)) commands.push(['pmset', '-a', 'disksleep', '0']);
  return commands;
}

/** Turn on SSH (Remote Login) and Screen Sharing. */
export const REMOTE_ACCESS_COMMANDS: string[][] = [
  ['systemsetup', '-setremotelogin', 'on'],
  ['launchctl', 'enable', 'system/com.apple.screensharing'],
  ['launchctl', 'bootstrap', 'system', '/System/Library/LaunchDaemons/com.apple.screensharing.plist'],
];

/** Turn on automatic login. `-password -` makes macOS ask for the password itself. */
export function autoLoginArgs(user: string): string[] {
  if (!/^[a-z_][a-z0-9_.-]*$/i.test(user)) throw new Error(`Invalid user name: ${user}`);
  return ['sysadminctl', '-autologin', 'set', '-userName', user, '-password', '-'];
}

/** Reads `fdesetup status`. Anything that does not clearly say Off counts as On. */
export function fileVaultIsOn(fdesetupStatusOutput: string): boolean {
  return !/FileVault is Off/i.test(fdesetupStatusOutput);
}

/** AppleScript that adds an app as a hidden login item unless one with that path exists. */
export function loginItemScript(appPath: string): string {
  if (!appPath.startsWith('/') || /["\\\n\r]/.test(appPath)) {
    throw new Error(`Invalid login item path: ${appPath}`);
  }
  return [
    'tell application "System Events"',
    `  if not (exists (every login item whose path is "${appPath}")) then`,
    `    make login item at end with properties {path:"${appPath}", hidden:true}`,
    '  end if',
    'end tell',
  ].join('\n');
}
