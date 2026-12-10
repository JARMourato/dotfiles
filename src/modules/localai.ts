import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { log } from '@clack/prompts';
import type { InstallOptions, ModuleV2 } from '../types';
import { brewFormulaInstalled, realHome, realUser, runAsUser, runCommand } from '../utils/shell';
import {
  OMLX_KEYCHAIN_SERVICE,
  OMLX_TAP,
  OMLX_TAP_URL,
  buildOmlxSettings,
  generateApiKey,
  omlxInstallCommand,
  parseOmlxSettings,
  redactSettings,
  resolveLocalAiSettings,
  settingsApplied,
  storeApiKey,
  type LocalAiSettings,
} from './localai-config';

const items = [
  { id: 'omlx', label: 'oMLX', description: 'Local model server for Apple Silicon' },
  { id: 'omlx-service', label: 'oMLX background service', description: 'Write its settings and start it at login' },
];

const SETTINGS_PATH = path.join(realHome(), '.omlx', 'settings.json');

function currentUser(): string {
  return realUser() ?? os.userInfo().username;
}

async function serviceStarted(): Promise<boolean> {
  const list = await runAsUser('brew', ['services', 'list'], { continueOnError: true });
  return list.ok && list.stdout.split('\n').some((line) => /^omlx\s+started\b/.test(line.trim()));
}

async function installOmlx(settings: LocalAiSettings, opts: InstallOptions): Promise<void> {
  if (await brewFormulaInstalled('omlx')) return;

  await runAsUser('brew', ['tap', OMLX_TAP, OMLX_TAP_URL], { dryRun: opts.dryRun, continueOnError: true });

  if (settings.customKernel) {
    // The native kernels need full Xcode with its Metal toolchain.
    const metal = await runCommand('xcodebuild', ['-downloadComponent', 'MetalToolchain'], { dryRun: opts.dryRun, continueOnError: true });
    if (!metal.ok) log.warn('Could not download the Metal toolchain; the oMLX kernel build may fail.');
  }

  const command = omlxInstallCommand(settings);
  const result = await runAsUser(command[0], command.slice(1), { dryRun: opts.dryRun, continueOnError: true, timeoutMs: 1_800_000 });
  if (!result.ok) {
    throw new Error(`oMLX install failed: ${(result.stderr || result.stdout).trim().slice(-300)}`);
  }
}

/** `security`, run as the real user so the key lands in their keychain even under sudo. Never throws. */
const security = (cmd: string, args: string[]) => runAsUser(cmd, args, { continueOnError: true });

/** The key lives in the login keychain; it is created on first use. Its value is never logged. */
async function apiKeyFor(settings: LocalAiSettings): Promise<string | null> {
  if (settings.listen !== 'all') return null;
  const existing = await security('security', ['find-generic-password', '-s', OMLX_KEYCHAIN_SERVICE, '-a', currentUser(), '-w']);
  if (existing.ok && existing.stdout.trim()) return existing.stdout.trim();
  const key = generateApiKey();
  await storeApiKey(security, currentUser(), key);
  return key;
}

/** Read the settings file; a missing file is null. */
async function readSettingsText(): Promise<string | null> {
  try {
    return await fs.readFile(SETTINGS_PATH, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return null;
  }
}

/** When the tool runs under sudo, hand files in the user's home back to the user. */
async function giveToUser(target: string): Promise<void> {
  const sudoUser = process.env.SUDO_USER;
  if (sudoUser && process.getuid?.() === 0) {
    await runCommand('chown', ['-R', sudoUser, target], { continueOnError: true });
  }
}

async function waitForHealth(port: number): Promise<boolean> {
  for (let i = 0; i < 30; i++) {
    const probe = await runCommand('curl', ['-fsS', '-m', '2', `http://127.0.0.1:${port}/health`], { continueOnError: true });
    if (probe.ok) return true;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

async function startService(settings: LocalAiSettings, opts: InstallOptions): Promise<void> {
  if (opts.dryRun) {
    // Nothing is read, written or generated in a dry run.
    const preview = buildOmlxSettings({}, settings, settings.listen === 'all' ? 'dry-run' : null);
    log.info(`[dry-run] would merge into ${SETTINGS_PATH}:\n${JSON.stringify(redactSettings(preview), null, 2)}`);
    log.info('[dry-run] brew services restart omlx');
    return;
  }

  const existing = parseOmlxSettings(await readSettingsText());

  const merged = buildOmlxSettings(existing, settings, await apiKeyFor(settings));
  await fs.mkdir(path.dirname(SETTINGS_PATH), { recursive: true });
  await fs.mkdir(settings.modelDir, { recursive: true }).catch(() => {
    log.warn(`Could not create the model folder ${settings.modelDir}`);
  });
  await fs.writeFile(SETTINGS_PATH, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
  await fs.chmod(SETTINGS_PATH, 0o600);
  await giveToUser(path.dirname(SETTINGS_PATH));
  await giveToUser(settings.modelDir);

  const restart = await runAsUser('brew', ['services', 'restart', 'omlx'], { continueOnError: true });
  if (!restart.ok) {
    throw new Error(`Could not start the oMLX service: ${restart.stderr.trim().slice(0, 300)}`);
  }

  if (await waitForHealth(settings.port)) {
    log.success(`oMLX is answering on port ${settings.port}`);
  } else {
    log.warn(`oMLX did not answer on port ${settings.port} within a minute. Check: brew services list, and ~/.omlx/logs/server.log`);
  }

  if (settings.listen === 'all') {
    log.info(`oMLX needs a key from other machines. Read it with: security find-generic-password -s ${OMLX_KEYCHAIN_SERVICE} -w`);
  }
}

export const localaiModule: ModuleV2 = {
  name: 'localai',
  label: 'Local AI',
  description: 'oMLX model server as a background service',
  items,
  defaultItems: items.map((item) => item.id),
  dependencies: ['core', 'ios'],
  async detect(selectedItems, opts) {
    const installed: string[] = [];
    const missing: string[] = [];

    if (selectedItems.includes('omlx')) {
      if (await brewFormulaInstalled('omlx')) installed.push('omlx');
      else missing.push('omlx');
    }
    if (selectedItems.includes('omlx-service')) {
      // Running is not enough: a changed address, port, folder or memory limit must be written and the service restarted.
      let applied = false;
      try {
        applied = settingsApplied(parseOmlxSettings(await readSettingsText()), resolveLocalAiSettings(opts.profile, realHome()));
      } catch {
        applied = false; // unreadable settings: the install step reports it properly
      }
      if (applied && await serviceStarted()) installed.push('omlx-service');
      else missing.push('omlx-service');
    }

    return { installed, missing, partial: installed.length > 0 && missing.length > 0 };
  },
  async install(selectedItems, opts) {
    for (const item of items.map((i) => i.id).filter((id) => selectedItems.includes(id))) {
      await localaiModule.installItem!(item, opts);
    }
  },
  async installItem(item, opts) {
    const settings = resolveLocalAiSettings(opts.profile, realHome());
    if (item === 'omlx') await installOmlx(settings, opts);
    if (item === 'omlx-service') await startService(settings, opts);
  },
};
