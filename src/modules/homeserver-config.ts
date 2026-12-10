import path from 'node:path';
import { parse } from 'yaml';
import type { ProfileConfig } from '../types';

export interface HomeserverSettings {
  /** bundled = the compose copy in this repo; repo = a clone of the homeserver repo */
  source: 'bundled' | 'repo';
  repo: string;
  repoDir: string;
  plexDataDir: string;
  /** false = set everything up but do not link Plex data or start the containers */
  startServices: boolean;
}

/** Each part starts with a letter or digit, so it can never be read as a command option. */
const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function expandHome(value: string, home: string): string {
  if (value === '~') return home;
  if (value.startsWith('~/')) return path.join(home, value.slice(2));
  return value;
}

export function resolveHomeserverSettings(profile: ProfileConfig, home: string): HomeserverSettings {
  const cfg = profile.config.homeserver ?? {};

  const source = cfg.source ?? 'bundled';
  if (source !== 'bundled' && source !== 'repo') {
    throw new Error(`Invalid config.homeserver.source: ${String(source)} (use bundled or repo)`);
  }

  const repo = cfg.repo ?? 'JARMourato/homeserver';
  if (!REPO_PATTERN.test(repo) || repo.includes('..')) {
    throw new Error(`Invalid config.homeserver.repo: ${repo} (use owner/name)`);
  }

  const repoDir = expandHome(cfg.repo_dir ?? '~/Workspace/Git/homeserver', home);
  const plexDataDir = expandHome(cfg.plex_data_dir ?? '/Volumes/4TB/Plex Media Server', home);
  if (!path.isAbsolute(repoDir)) throw new Error(`config.homeserver.repo_dir must be an absolute path or start with ~: ${repoDir}`);
  if (!path.isAbsolute(plexDataDir)) throw new Error(`config.homeserver.plex_data_dir must be an absolute path or start with ~: ${plexDataDir}`);

  return { source, repo, repoDir, plexDataDir, startServices: cfg.start_services ?? true };
}

/** '/Volumes/Data/Plex Media Server' -> '/Volumes/Data'. A path outside /Volumes is on the internal disk: null. */
export function volumeRoot(p: string): string | null {
  const parts = path.normalize(p).split(path.sep);
  if (parts[1] !== 'Volumes' || !parts[2]) return null;
  return path.join(path.sep, 'Volumes', parts[2]);
}

export type PlexLinkAction =
  | { kind: 'already-linked' }
  | { kind: 'volume-missing'; volume: string }
  | { kind: 'link' }
  | { kind: 'rename-then-link'; backupPath: string };

/**
 * Decide what the Plex data step does. It never deletes: a real local folder
 * is renamed aside, with a time stamp so two runs cannot collide.
 */
export function planPlexLink(
  s: { localIsSymlink: boolean; localIsDir: boolean; volumeMounted: boolean },
  plexLocal: string,
  plexDataDir: string,
  stamp: string,
): PlexLinkAction {
  if (s.localIsSymlink) return { kind: 'already-linked' };
  if (!s.volumeMounted) {
    return { kind: 'volume-missing', volume: volumeRoot(plexDataDir) ?? plexDataDir };
  }
  if (s.localIsDir) return { kind: 'rename-then-link', backupPath: `${plexLocal}.local-${stamp}` };
  return { kind: 'link' };
}

/** True when a git remote URL points at the given owner/name repo. */
export function isCloneOf(originUrl: string, repo: string): boolean {
  const url = originUrl.trim().replace(/\.git$/, '').replace(/\/$/, '');
  return url.endsWith(`/${repo}`) && /[/:]$/.test(url.slice(0, url.length - repo.length))
    || url.endsWith(`:${repo}`);
}

/** Every required env_file in the compose text that is not on disk; relative entries resolve against repoDir. */
export function missingEnvFiles(composeText: string, repoDir: string, exists: (p: string) => boolean): string[] {
  const doc = parse(composeText) as { services?: Record<string, { env_file?: unknown }> } | null;
  const missing: string[] = [];

  for (const service of Object.values(doc?.services ?? {})) {
    const raw = service?.env_file;
    if (raw === undefined || raw === null) continue;
    for (const entry of Array.isArray(raw) ? raw : [raw]) {
      let file: string | undefined;
      if (typeof entry === 'string') {
        file = entry;
      } else if (entry && typeof entry === 'object') {
        const long = entry as { path?: unknown; required?: unknown };
        if (long.required === false) continue;
        if (typeof long.path === 'string') file = long.path;
      }
      if (!file) continue;
      const resolved = path.isAbsolute(file) ? file : path.join(repoDir, file);
      if (!exists(resolved) && !missing.includes(resolved)) missing.push(resolved);
    }
  }

  return missing;
}

/** 'YYYY-MM-DD-HHmmss' in local time, for backup folder names. */
export function backupStamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}
