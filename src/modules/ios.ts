import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isCancel, log, password, text } from '@clack/prompts';
import type { ModuleV2 } from '../types';
import { detectFormulas, installFormula, installFormulas } from './helpers';
import { brewFormulaInstalled, commandExists, realHome, runAsUser, runCommand } from '../utils/shell';
import { FLOWDECK_INSTALL, missingRuntimes, simulatorCommands, xcodesInstallArgs } from './ios-config';

const items = [
  { id: 'xcode', label: 'Xcode (via xcodes)', description: 'Full Xcode installation', critical: true },
  { id: 'simulators', label: 'Simulator runtimes', description: 'The platforms in config.ios.simulator_runtimes' },
  { id: 'swiftlint', label: 'swiftlint' },
  { id: 'swiftformat', label: 'swiftformat' },
  { id: 'xcbeautify', label: 'xcbeautify' },
  { id: 'asc', label: 'App Store Connect CLI', description: 'Fast CLI for App Store Connect API' },
  { id: 'xcodegen', label: 'xcodegen' },
  { id: 'flowdeck', label: 'FlowDeck CLI', description: 'Build, run and test Xcode projects from the command line' },
];

/** Items that are not plain Homebrew formulas. */
const NON_FORMULA_ITEMS = new Set(['xcode', 'simulators', 'flowdeck']);
const FLOWDECK_BIN = path.join(realHome(), '.local', 'bin', 'flowdeck');

async function flowdeckInstalled(): Promise<boolean> {
  const check = await runCommand('test', ['-x', FLOWDECK_BIN], { continueOnError: true });
  return check.ok;
}

async function installFlowdeck(opts: { dryRun?: boolean }): Promise<void> {
  if (await flowdeckInstalled()) return;
  const result = await runAsUser(FLOWDECK_INSTALL[0], FLOWDECK_INSTALL.slice(1), {
    dryRun: opts.dryRun,
    continueOnError: true,
    timeoutMs: 180_000,
  });
  if (!result.ok) {
    throw new Error(`FlowDeck install failed: ${(result.stderr || result.stdout).trim().slice(0, 300)}`);
  }
  log.warn('FlowDeck needs a licence on this Mac: run `flowdeck license activate <KEY>`. A licence covers two machines, so release one first with `flowdeck license deactivate` if both are in use.');
}

/** The configured simulator runtimes that are not installed yet. */
async function runtimesToInstall(runtimes: string[] | undefined): Promise<string[]> {
  if (!runtimes || runtimes.length === 0) return [];
  const listing = await runCommand('xcrun', ['simctl', 'list', 'runtimes'], { continueOnError: true });
  return missingRuntimes(listing.ok ? listing.stdout : '', runtimes);
}

/** Download the simulator runtimes named in config.ios.simulator_runtimes that are missing. */
async function installSimulatorRuntimes(runtimes: string[] | undefined, opts: { dryRun?: boolean }): Promise<void> {
  for (const command of simulatorCommands(await runtimesToInstall(runtimes))) {
    const result = await runCommand(command[0], command.slice(1), { dryRun: opts.dryRun, continueOnError: true, timeoutMs: 3_600_000 });
    if (!result.ok) {
      log.warn(`${command.join(' ')} failed. Check that full Xcode is the active developer folder (xcode-select -p), then run again.`);
    }
  }
}

/**
 * Ensure the `xcodes` CLI is available.
 * Try brew first; if it fails (stale bottle tags on xcodesorg/made tap won't
 * match newer macOS versions, and building from source needs full Xcode),
 * download the pre-built release binary from GitHub.
 */
async function ensureXcodes(opts: { dryRun?: boolean }): Promise<void> {
  if (await commandExists('xcodes')) return;
  if (opts.dryRun) return;

  // Install aria2 for faster Xcode downloads later
  if (!(await brewFormulaInstalled('aria2'))) {
    await runCommand('brew', ['install', 'aria2'], { continueOnError: true });
  }

  // Try brew first
  const brewResult = await runCommand('brew', ['install', 'xcodesorg/made/xcodes'], { continueOnError: true });
  if (brewResult.ok && await commandExists('xcodes')) return;

  // Brew failed — download pre-built binary from GitHub releases
  // The release zip contains a universal (x86_64 + arm64) signed binary
  console.log('⚠️  brew install failed (likely stale bottle tags), downloading xcodes binary from GitHub releases...');
  const zipPath = '/tmp/xcodes.zip';
  const dlResult = await runCommand('curl', ['-fsSL', 'https://github.com/XcodesOrg/xcodes/releases/latest/download/xcodes.zip', '-o', zipPath], { continueOnError: true });
  if (!dlResult.ok) throw new Error('Failed to download xcodes binary from GitHub');

  await runCommand('unzip', ['-o', zipPath, '-d', '/tmp'], { continueOnError: true });

  // Place in homebrew bin (no sudo needed)
  const brewBin = '/opt/homebrew/bin';
  await runCommand('mv', ['/tmp/xcodes', `${brewBin}/xcodes`]);
  await runCommand('chmod', ['+x', `${brewBin}/xcodes`]);
  await runCommand('rm', ['-f', zipPath], { continueOnError: true });

  if (!(await commandExists('xcodes'))) {
    throw new Error('Failed to install xcodes CLI');
  }
}

async function ensureXcodesAuth(): Promise<void> {
  if (process.env.XCODES_USERNAME && process.env.XCODES_PASSWORD) return;

  console.log('');
  console.log('🍎 Xcode download requires an Apple ID');
  const username = await text({
    message: 'Apple ID (email):',
    validate: (v) => (v.length === 0 ? 'Required' : undefined),
  });
  if (isCancel(username)) throw new Error('Xcode install cancelled');

  const pwd = await password({
    message: 'Apple ID password:',
    validate: (v) => (v.length === 0 ? 'Required' : undefined),
  });
  if (isCancel(pwd)) throw new Error('Xcode install cancelled');

  process.env.XCODES_USERNAME = String(username);
  process.env.XCODES_PASSWORD = String(pwd);
}

/** Run xcodes install synchronously with full terminal access for 2FA. */
function runXcodesInstall(dryRun?: boolean, version?: string): { ok: boolean } {
  const args = xcodesInstallArgs(version);
  if (dryRun) {
    console.log(`[dry-run] xcodes ${args.join(' ')}`);
    return { ok: true };
  }

  try {
    execFileSync('xcodes', args, {
      stdio: 'inherit',
      env: process.env,
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

async function copyXcodeTemplateMacros(opts: { dryRun?: boolean; rootDir: string }): Promise<void> {
  const source = path.join(opts.rootDir, 'Xcode', 'IDETemplateMacros.plist');
  const targetDir = path.join(realHome(), 'Library', 'Developer', 'Xcode', 'UserData');
  const target = path.join(targetDir, 'IDETemplateMacros.plist');
  const sourceExists = await runCommand('test', ['-f', source], { continueOnError: true });
  if (sourceExists.ok && !opts.dryRun) {
    await fs.mkdir(targetDir, { recursive: true });
    await fs.copyFile(source, target);
  }
}

export const iosModule: ModuleV2 = {
  name: 'ios',
  label: 'iOS Dev',
  description: 'Xcode, swiftlint, swiftformat, xcbeautify, App Store Connect CLI',
  items,
  // xcodegen, FlowDeck and simulator runtimes are opt-in so profiles that take the defaults are unchanged
  defaultItems: items.map((item) => item.id).filter((id) => id !== 'xcodegen' && id !== 'flowdeck' && id !== 'simulators'),
  dependencies: ['core'],
  async detect(selectedItems, opts) {
    const installed: string[] = [];
    const missing: string[] = [];

    // Xcode detection — check both Xcode.app and versioned names (e.g. Xcode-26.3.0.app)
    if (selectedItems.includes('xcode')) {
      const exact = await runCommand('test', ['-d', '/Applications/Xcode.app'], { continueOnError: true });
      if (exact.ok) {
        installed.push('xcode');
      } else {
        const glob = await runCommand('bash', ['-c', 'ls -d /Applications/Xcode*.app 2>/dev/null | head -1'], { continueOnError: true });
        if (glob.ok && glob.stdout.trim()) {
          installed.push('xcode');
        } else {
          missing.push('xcode');
        }
      }
    }

    if (selectedItems.includes('simulators')) {
      const pending = await runtimesToInstall(opts.profile.config.ios?.simulator_runtimes);
      if (pending.length === 0) installed.push('simulators');
      else missing.push('simulators');
    }

    if (selectedItems.includes('flowdeck')) {
      if (await flowdeckInstalled()) installed.push('flowdeck');
      else missing.push('flowdeck');
    }

    // Brew formulas
    const formulas = selectedItems.filter((item) => !NON_FORMULA_ITEMS.has(item));
    if (formulas.length > 0) {
      const result = await detectFormulas(formulas);
      installed.push(...result.installed);
      missing.push(...result.missing);
    }

    return { installed, missing, partial: installed.length > 0 && missing.length > 0 };
  },
  async install(selectedItems, opts) {
    if (selectedItems.includes('xcode')) {
      await ensureXcodes(opts);
      if (!opts.dryRun) await ensureXcodesAuth();
      const result = await runXcodesInstall(opts.dryRun, opts.profile.config.ios?.xcode_version);
      if (!result.ok) {
        console.error('  ⚠ xcodes install failed');
      }
      await copyXcodeTemplateMacros(opts);
    }

    if (selectedItems.includes('simulators')) {
      await installSimulatorRuntimes(opts.profile.config.ios?.simulator_runtimes, opts);
    }

    const formulas = selectedItems.filter((item) => !NON_FORMULA_ITEMS.has(item));
    if (formulas.length > 0) {
      await installFormulas(formulas, opts);
    }

    if (selectedItems.includes('flowdeck')) {
      await installFlowdeck(opts);
    }
  },
  async installItem(item, opts) {
    if (item === 'xcode') {
      await ensureXcodes(opts);
      if (!opts.dryRun) await ensureXcodesAuth();
      opts.pauseSpinner?.();
      const result = await runXcodesInstall(opts.dryRun, opts.profile.config.ios?.xcode_version);
      opts.resumeSpinner?.();
      if (!result.ok) {
        console.error('  ⚠ xcodes install failed');
      }
      await copyXcodeTemplateMacros(opts);
    } else if (item === 'simulators') {
      await installSimulatorRuntimes(opts.profile.config.ios?.simulator_runtimes, opts);
    } else if (item === 'flowdeck') {
      await installFlowdeck(opts);
    } else {
      await installFormula(item, opts);
    }
  },
};
