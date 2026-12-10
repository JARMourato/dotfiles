import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isCancel, log, text } from '@clack/prompts';
import type { ModuleV2 } from '../types';
import {
  backupStamp,
  isCloneOf,
  missingEnvFiles,
  planPlexLink,
  resolveHomeserverSettings,
  volumeRoot,
  type HomeserverSettings,
} from './homeserver-config';
import { ghSignedIn, installCasks } from './helpers';
import { commandExists, realHome, runAsUser, runCommand } from '../utils/shell';
import { getKeychainPassword } from '../utils/keychain';

const items = [
  { id: 'hostname', label: 'Set hostname' },
  { id: 'plex', label: 'Plex Media Server' },
  { id: 'automounter', label: 'AutoMounter (App Store)' },
  { id: 'repo', label: 'Clone the homeserver repo', description: 'Only used when config.homeserver.source is repo' },
  { id: 'volumes', label: 'Verify volume mounts' },
  { id: 'plex-symlink', label: 'Plex data symlink to external drive' },
  { id: 'decrypt-env', label: 'Decrypt .env from keychain' },
  { id: 'docker-start', label: 'Start Docker containers' },
  { id: 'backup-scripts', label: 'Install backup/restore scripts' },
];

const HOMESERVER_DIR = path.join(realHome(), 'Workspace', 'Git', 'homeserver');

function handleCancelled<T>(value: T): T {
  if (isCancel(value)) {
    throw new Error('Operation cancelled.');
  }
  return value;
}

const PLEX_LOCAL = path.join(realHome(), 'Library', 'Application Support', 'Plex Media Server');
const BACKUP_SCRIPTS = ['backup-api.sh', 'restore-api.sh', 'backup.sh', 'restore.sh'];

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function isSymlink(p: string): Promise<boolean> {
  try {
    return (await fs.lstat(p)).isSymbolicLink();
  } catch {
    return false;
  }
}

async function isRealDir(p: string): Promise<boolean> {
  try {
    return (await fs.lstat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** True when the drive holding the path is mounted; the internal disk always is. */
async function volumeMounted(p: string): Promise<boolean> {
  const root = volumeRoot(p);
  return root === null ? true : isRealDir(root);
}

/** Where the compose file, .env and scripts live for the configured source. */
function stackDir(settings: HomeserverSettings, bundledDir: string): string {
  return settings.source === 'repo' ? settings.repoDir : bundledDir;
}

/** Clone the homeserver repo, or fast-forward an existing clone. Refuses anything else at that path. */
async function ensureRepoClone(settings: HomeserverSettings, dryRun: boolean): Promise<void> {
  const { repo, repoDir } = settings;

  if (!(await pathExists(repoDir)) && !(await isSymlink(repoDir))) {
    if (!dryRun && !(await ghSignedIn())) {
      log.warn(`The homeserver repo was not cloned: the GitHub CLI is not signed in. Run \`gh auth login\`, then run this profile again.`);
      return;
    }
    if (!dryRun) await fs.mkdir(path.dirname(repoDir), { recursive: true });
    const clone = await runAsUser('gh', ['repo', 'clone', repo, repoDir], { dryRun, continueOnError: true });
    if (!clone.ok) throw new Error(`Could not clone ${repo}: ${clone.stderr.trim().slice(0, 300)}`);
    return;
  }

  const origin = (await isSymlink(repoDir))
    ? { ok: false, stdout: '' }
    : await runCommand('git', ['-C', repoDir, 'remote', 'get-url', 'origin'], { continueOnError: true });
  if (!origin.ok || !isCloneOf(origin.stdout, repo)) {
    throw new Error(`${repoDir} exists and is not a clone of ${repo}. Move it away, then run again.`);
  }

  const pull = await runAsUser('git', ['-C', repoDir, 'pull', '--ff-only'], { dryRun, continueOnError: true });
  if (!pull.ok) log.warn(`Could not update ${repoDir}; using it as it is. (${pull.stderr.trim().slice(0, 200)})`);
}

/** Link the local Plex data folder to plexDataDir. A real local folder is renamed aside, never deleted. */
async function linkPlexData(settings: HomeserverSettings, dryRun: boolean): Promise<void> {
  const action = planPlexLink(
    {
      localIsSymlink: await isSymlink(PLEX_LOCAL),
      localIsDir: await isRealDir(PLEX_LOCAL),
      volumeMounted: await volumeMounted(settings.plexDataDir),
    },
    PLEX_LOCAL,
    settings.plexDataDir,
    backupStamp(new Date()),
  );

  if (action.kind === 'already-linked') return;
  if (action.kind === 'volume-missing') {
    log.warn(`${action.volume} is not mounted — Plex data was not linked. Connect the drive, then run again.`);
    return;
  }
  if (dryRun) {
    if (action.kind === 'rename-then-link') log.info(`[dry-run] would rename ${PLEX_LOCAL} to ${action.backupPath}`);
    log.info(`[dry-run] would link ${PLEX_LOCAL} -> ${settings.plexDataDir}`);
    return;
  }

  // Stop Plex if running
  await runCommand('osascript', ['-e', 'quit app "Plex Media Server"'], { continueOnError: true });
  await new Promise((r) => setTimeout(r, 2000));

  if (action.kind === 'rename-then-link') {
    await fs.rename(PLEX_LOCAL, action.backupPath);
    log.info(`Kept the existing Plex data as ${action.backupPath}`);
  }
  await fs.mkdir(path.dirname(PLEX_LOCAL), { recursive: true });
  await fs.mkdir(settings.plexDataDir, { recursive: true });
  await fs.symlink(settings.plexDataDir, PLEX_LOCAL);
}

/** Start the stack from a clone of the homeserver repo. */
async function startRepoStack(settings: HomeserverSettings, dryRun: boolean): Promise<void> {
  const composePath = path.join(settings.repoDir, 'docker-compose.yml');
  const dockerRunning = await runCommand('docker', ['info'], { continueOnError: true });
  if (!dockerRunning.ok) {
    log.warn(`OrbStack or Docker is not running — start it, then run: docker compose -f ${composePath} up -d`);
    return;
  }

  let composeText: string;
  try {
    composeText = await fs.readFile(composePath, 'utf8');
  } catch {
    log.warn(`${composePath} not found — the containers were not started.`);
    return;
  }

  const missing: string[] = [];
  for (const file of missingEnvFiles(composeText, settings.repoDir, () => false)) {
    if (!(await pathExists(file))) missing.push(file);
  }
  if (!(await pathExists(path.join(settings.repoDir, '.env')))) missing.unshift(path.join(settings.repoDir, '.env'));
  if (missing.length > 0) {
    log.warn(`The containers were not started. These files are missing (they are not in git; copy them from the old server):\n${missing.map((f) => `  ${f}`).join('\n')}`);
    return;
  }

  const containersDir = path.join(realHome(), 'HomeServer', 'DockerContainers');
  if (!dryRun) await fs.mkdir(containersDir, { recursive: true });

  const volumes = await runCommand('bash', ['smb-volume.sh'], { dryRun, cwd: settings.repoDir, continueOnError: true });
  if (!volumes.ok) {
    log.warn(`smb-volume.sh failed, so the containers were not started: ${volumes.stderr.trim().slice(0, 300)}`);
    return;
  }

  await runCommand('docker', ['compose', '-f', composePath, 'up', '-d'], { dryRun, cwd: settings.repoDir, continueOnError: true });
}

export const homeserverModule: ModuleV2 = {
  name: 'homeserver',
  label: 'Homeserver',
  description: 'Media server stack: Plex, Sonarr, Radarr, qBittorrent, and more',
  items,
  // `repo` is opt-in so profiles that take the defaults are unchanged
  defaultItems: items.map((item) => item.id).filter((id) => id !== 'repo'),
  dependencies: ['core', 'cloud'],
  async detect(selectedItems, opts) {
    const installed: string[] = [];
    const missing: string[] = [];
    const settings = resolveHomeserverSettings(opts.profile, realHome());
    const bundledDir = path.join(process.cwd(), 'services', 'homeserver');
    const dir = stackDir(settings, bundledDir);

    if (selectedItems.includes('repo')) {
      const cloned = settings.source === 'bundled' || await pathExists(path.join(settings.repoDir, '.git'));
      if (cloned) installed.push('repo');
      else missing.push('repo');
    }

    if (selectedItems.includes('plex')) {
      const exists = await runCommand('test', ['-d', '/Applications/Plex Media Server.app'], { continueOnError: true });
      if (exists.ok) installed.push('plex');
      else missing.push('plex');
    }

    if (selectedItems.includes('automounter')) {
      const exists = await runCommand('test', ['-d', '/Applications/AutoMounter.app'], { continueOnError: true });
      if (exists.ok) installed.push('automounter');
      else missing.push('automounter');
    }

    if (selectedItems.includes('volumes')) {
      let ok: boolean;
      if (settings.source === 'repo') {
        ok = await volumeMounted(settings.plexDataDir);
      } else {
        const vol4tb = await runCommand('test', ['-d', '/Volumes/4TB'], { continueOnError: true });
        const volMedia = await runCommand('test', ['-d', '/Volumes/Media'], { continueOnError: true });
        ok = vol4tb.ok && volMedia.ok;
      }
      if (ok) installed.push('volumes');
      else missing.push('volumes');
    }

    if (selectedItems.includes('plex-symlink')) {
      if (await isSymlink(PLEX_LOCAL)) installed.push('plex-symlink');
      else missing.push('plex-symlink');
    }

    if (selectedItems.includes('decrypt-env')) {
      const envExists = await runCommand('test', ['-f', path.join(dir, '.env')], { continueOnError: true });
      if (envExists.ok) installed.push('decrypt-env');
      else missing.push('decrypt-env');
    }

    if (selectedItems.includes('docker-start')) {
      const dockerRunning = await runCommand('docker', ['info'], { continueOnError: true });
      if (dockerRunning.ok) {
        const containers = await runCommand('docker', ['compose', '-f', path.join(dir, 'docker-compose.yml'), 'ps', '-q'], { continueOnError: true });
        if (containers.ok && containers.stdout.trim().length > 0) installed.push('docker-start');
        else missing.push('docker-start');
      } else {
        missing.push('docker-start');
      }
    }

    // hostname and backup-scripts are always "actionable"
    if (selectedItems.includes('hostname')) missing.push('hostname');
    if (selectedItems.includes('backup-scripts')) missing.push('backup-scripts');

    return { installed, missing, partial: installed.length > 0 && missing.length > 0 };
  },
  async install(selectedItems, opts) {
    const settings = resolveHomeserverSettings(opts.profile, realHome());
    const servicesDir = stackDir(settings, path.join(opts.rootDir, 'services', 'homeserver'));
    const fromRepo = settings.source === 'repo';

    // Set hostname
    if (selectedItems.includes('hostname')) {
      const currentName = await runCommand('scutil', ['--get', 'ComputerName'], { continueOnError: true });
      const newHostname = handleCancelled(
        await text({
          message: `Set hostname (current: ${currentName.stdout.trim()})`,
          placeholder: 'Press Enter to keep current',
        }),
      );

      if (newHostname && String(newHostname).trim()) {
        const name = String(newHostname).trim();
        await runCommand('sudo', ['scutil', '--set', 'ComputerName', name], { dryRun: opts.dryRun, continueOnError: true });
        await runCommand('sudo', ['scutil', '--set', 'LocalHostName', name], { dryRun: opts.dryRun, continueOnError: true });
        await runCommand('sudo', ['scutil', '--set', 'HostName', name], { dryRun: opts.dryRun, continueOnError: true });
      }
    }

    // Install Plex Media Server
    if (selectedItems.includes('plex')) {
      await installCasks(['plex-media-server'], opts);
    }

    // Install AutoMounter from App Store
    if (selectedItems.includes('automounter')) {
      const hasMas = await commandExists('mas');
      if (!hasMas) {
        await runCommand('brew', ['install', 'mas'], { dryRun: opts.dryRun, continueOnError: true });
      }
      await runCommand('mas', ['install', '1160435653'], { dryRun: opts.dryRun, continueOnError: true });
    }

    // Clone or update the homeserver repo
    if (selectedItems.includes('repo') && fromRepo) {
      await ensureRepoClone(settings, opts.dryRun);
    }

    // Verify volumes
    if (selectedItems.includes('volumes') && fromRepo) {
      const root = volumeRoot(settings.plexDataDir);
      if (root && !(await volumeMounted(settings.plexDataDir))) {
        log.warn(`${root} not found — ensure the drive for Plex data is connected`);
      }
    }
    if (selectedItems.includes('volumes') && !fromRepo) {
      const vol4tb = await runCommand('test', ['-d', '/Volumes/4TB'], { continueOnError: true });
      const volMedia = await runCommand('test', ['-d', '/Volumes/Media'], { continueOnError: true });
      if (!vol4tb.ok) {
        const { log } = await import('@clack/prompts');
        log.warn('/Volumes/4TB not found — ensure external drive is connected');
      }
      if (!volMedia.ok) {
        const { log } = await import('@clack/prompts');
        log.warn('/Volumes/Media not found — ensure external drive is connected');
      }
    }

    // Plex data symlink
    if (selectedItems.includes('plex-symlink')) {
      if (fromRepo && !settings.startServices) {
        log.info('Plex data not linked yet: config.homeserver.start_services is false.');
      } else {
        await linkPlexData(settings, opts.dryRun);
      }
    }

    // Decrypt .env
    if (selectedItems.includes('decrypt-env')) {
      const envPath = path.join(servicesDir, '.env');
      const encPath = path.join(servicesDir, '.env.enc');
      const envExists = await runCommand('test', ['-f', envPath], { continueOnError: true });

      if (!envExists.ok) {
        const encExists = await runCommand('test', ['-f', encPath], { continueOnError: true });
        if (encExists.ok) {
          const password = opts.encryptionPassword ?? await getKeychainPassword();
          if (password) {
            await runCommand('openssl', ['enc', '-aes-256-cbc', '-d', '-salt', '-pbkdf2', '-pass', `pass:${password}`, '-in', encPath, '-out', envPath], {
              dryRun: opts.dryRun,
              continueOnError: true,
            });
          }
        }
      }
    }

    // Start Docker containers
    if (selectedItems.includes('docker-start') && fromRepo) {
      if (!settings.startServices) {
        log.info('Containers not started: config.homeserver.start_services is false. Set it to true after the data is moved, then run again.');
      } else {
        await startRepoStack(settings, opts.dryRun);
      }
    }
    if (selectedItems.includes('docker-start') && !fromRepo) {
      const dockerRunning = await runCommand('docker', ['info'], { continueOnError: true });
      if (dockerRunning.ok) {
        const composePath = path.join(servicesDir, 'docker-compose.yml');
        await runCommand('docker', ['compose', '-f', composePath, 'up', '-d'], {
          dryRun: opts.dryRun,
          continueOnError: true,
        });
      } else {
        const { log } = await import('@clack/prompts');
        log.warn('OrbStack or Docker is not running — start it first, then run: docker compose -f services/homeserver/docker-compose.yml up -d');
      }
    }

    // Install backup/restore scripts — make them executable
    if (selectedItems.includes('backup-scripts') && !opts.dryRun) {
      for (const script of BACKUP_SCRIPTS) {
        const scriptPath = path.join(servicesDir, script);
        const exists = await runCommand('test', ['-f', scriptPath], { continueOnError: true });
        if (exists.ok) {
          await runCommand('chmod', ['+x', scriptPath], { continueOnError: true });
        }
      }

      // Create convenience symlink at ~/Workspace/Git/homeserver (bundled copy only; a repo clone already lives there)
      const symTarget = path.join(servicesDir);
      const symlinkExists = await runCommand('test', ['-e', HOMESERVER_DIR], { continueOnError: true });
      if (!fromRepo && !symlinkExists.ok) {
        await fs.mkdir(path.dirname(HOMESERVER_DIR), { recursive: true });
        await fs.symlink(symTarget, HOMESERVER_DIR);
      }
    }
  },
};
