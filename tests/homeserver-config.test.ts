import { describe, expect, it } from 'vitest';
import {
  backupStamp,
  isCloneOf,
  missingEnvFiles,
  planPlexLink,
  resolveHomeserverSettings,
  volumeRoot,
} from '../src/modules/homeserver-config';

const home = '/Users/x';
const L = '/Users/x/Library/Application Support/Plex Media Server';
const D = '/Volumes/Data/Plex Media Server';

describe('resolveHomeserverSettings', () => {
  it('keeps the server profile behaviour when nothing is configured', () => {
    expect(resolveHomeserverSettings({ name: 's', description: '', config: {} }, home)).toEqual({
      source: 'bundled',
      repo: 'JARMourato/homeserver',
      repoDir: '/Users/x/Workspace/Git/homeserver',
      plexDataDir: '/Volumes/4TB/Plex Media Server',
      startServices: true,
    });
  });

  it('reads the factory values', () => {
    const f = resolveHomeserverSettings({
      name: 'f',
      description: '',
      config: { homeserver: { source: 'repo', plex_data_dir: D, start_services: false } },
    }, home);
    expect(f.source).toBe('repo');
    expect(f.startServices).toBe(false);
    expect(f.plexDataDir).toBe(D);
  });

  it('expands a leading ~', () => {
    const f = resolveHomeserverSettings({
      name: 'f',
      description: '',
      config: { homeserver: { repo_dir: '~/hs', plex_data_dir: '~/Plex' } },
    }, home);
    expect(f.repoDir).toBe('/Users/x/hs');
    expect(f.plexDataDir).toBe('/Users/x/Plex');
  });

  it('rejects an unknown source and a malformed repo name', () => {
    const bad = (homeserver: object) => () =>
      resolveHomeserverSettings({ name: 'f', description: '', config: { homeserver } } as never, home);
    expect(bad({ source: 'elsewhere' })).toThrow();
    expect(bad({ repo: 'not a repo' })).toThrow();
  });
});

describe('volumeRoot', () => {
  it('names the drive a path sits on', () => {
    expect(volumeRoot(D)).toBe('/Volumes/Data');
    expect(volumeRoot('/Volumes/Data')).toBe('/Volumes/Data');
  });

  it('returns null for the internal disk', () => {
    expect(volumeRoot('/Users/x/Plex')).toBeNull();
  });
});

describe('planPlexLink', () => {
  it('does nothing when the link exists', () => {
    expect(planPlexLink({ localIsSymlink: true, localIsDir: false, volumeMounted: true }, L, D, 't')).toEqual({ kind: 'already-linked' });
  });

  it('does not touch anything when the drive is missing', () => {
    expect(planPlexLink({ localIsSymlink: false, localIsDir: true, volumeMounted: false }, L, D, 't')).toEqual({ kind: 'volume-missing', volume: '/Volumes/Data' });
  });

  it('links when there is no local folder', () => {
    expect(planPlexLink({ localIsSymlink: false, localIsDir: false, volumeMounted: true }, L, D, 't')).toEqual({ kind: 'link' });
  });

  it('renames a real local folder instead of deleting it', () => {
    expect(planPlexLink({ localIsSymlink: false, localIsDir: true, volumeMounted: true }, L, D, '2026-12-10-101500')).toEqual({
      kind: 'rename-then-link',
      backupPath: `${L}.local-2026-12-10-101500`,
    });
  });
});

describe('missingEnvFiles', () => {
  const compose = 'services:\n  a:\n    env_file:\n      - ./brokarr.env\n  b:\n    env_file: /abs/x.env\n  c:\n    image: x\n';

  it('lists env files that are not on disk', () => {
    expect(missingEnvFiles(compose, '/r', (p) => p === '/abs/x.env')).toEqual(['/r/brokarr.env']);
  });

  it('reads the long form with a path key and skips optional files', () => {
    const long = 'services:\n  a:\n    env_file:\n      - path: ./a.env\n      - path: ./b.env\n        required: false\n';
    expect(missingEnvFiles(long, '/r', () => false)).toEqual(['/r/a.env']);
  });

  it('returns nothing when all exist or none are named', () => {
    expect(missingEnvFiles(compose, '/r', () => true)).toEqual([]);
    expect(missingEnvFiles('services:\n  c:\n    image: x\n', '/r', () => false)).toEqual([]);
  });
});

describe('isCloneOf', () => {
  it('accepts https and ssh remotes of the repo', () => {
    expect(isCloneOf('https://github.com/JARMourato/homeserver.git', 'JARMourato/homeserver')).toBe(true);
    expect(isCloneOf('https://github.com/JARMourato/homeserver', 'JARMourato/homeserver')).toBe(true);
    expect(isCloneOf('git@github.com:JARMourato/homeserver.git\n', 'JARMourato/homeserver')).toBe(true);
  });

  it('rejects another repo', () => {
    expect(isCloneOf('https://github.com/JARMourato/dotfiles.git', 'JARMourato/homeserver')).toBe(false);
    expect(isCloneOf('https://github.com/Other/xJARMourato/homeserver', 'JARMourato/homeserver')).toBe(false);
    expect(isCloneOf('', 'JARMourato/homeserver')).toBe(false);
  });
});

describe('backupStamp', () => {
  it('formats local time as YYYY-MM-DD-HHmmss', () => {
    expect(backupStamp(new Date(2026, 11, 10, 9, 5, 7))).toBe('2026-12-10-090507');
  });
});
