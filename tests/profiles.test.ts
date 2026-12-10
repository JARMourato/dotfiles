import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { modules } from '../src/modules/index';

const load = (name: string) =>
  parse(readFileSync(path.join(__dirname, '..', 'profiles', `${name}.yaml`), 'utf8')) as Record<string, any>;

/** Ids a profile lists that its module does not have. The loader drops these silently. */
function unknownIds(profile: Record<string, any>): string[] {
  const unknown: string[] = [];
  for (const mod of modules) {
    if (mod.name === 'mas' || mod.name === 'encryption') continue;
    const listed = profile[mod.name];
    if (!Array.isArray(listed)) continue;
    const known = new Set(mod.items.map((i) => i.id));
    for (const id of listed) if (!known.has(String(id))) unknown.push(`${mod.name}:${id}`);
  }
  return unknown;
}

describe('built-in profiles', () => {
  it.each(['factory', 'minimal'])('%s lists only items that exist', (name) => {
    expect(unknownIds(load(name))).toEqual([]);
  });

  // `cloud: docker` predates the rename to docker-desktop and is dropped by the loader.
  // Pinned here so a second stale id in either profile still fails.
  it.each(['server', 'work'])('%s has exactly its one known stale id', (name) => {
    expect(unknownIds(load(name))).toEqual(['cloud:docker']);
  });
});

describe('factory profile', () => {
  const factory = load('factory');

  it('takes the media stack from the homeserver repo and keeps it off at first', () => {
    expect(factory.config.homeserver.source).toBe('repo');
    expect(factory.config.homeserver.start_services).toBe(false);
    expect(factory.config.homeserver.plex_data_dir).toBe('/Volumes/Data/Plex Media Server');
    expect(factory.homeserver).toContain('repo');
  });

  it('serves local models to the network with a key', () => {
    expect(factory.config.localai.listen).toBe('all');
    expect(factory.localai).toEqual(['omlx', 'omlx-service']);
  });

  it('runs one runner for each of the three app repos', () => {
    expect(factory.config.runner.repos).toEqual(['JARMourato/Playrr', 'JARMourato/Reeder', 'JARMourato/Player']);
    expect(factory.config.runner.user).toBe('runner');
  });

  it('installs what João chose and leaves out what he dropped', () => {
    expect(factory.ios).toEqual(expect.arrayContaining(['xcode', 'xcodegen', 'flowdeck']));
    expect(factory.apps).toEqual(['tailscale-app', 'google-chrome']);
    expect(factory.ai).toEqual(expect.arrayContaining(['claude', 'claude-code', 'codex']));
    expect(factory.languages).toEqual([]);
    expect(factory.cloud).not.toContain('docker-desktop');
    expect(factory.core).toContain('tmux');
  });

  it('behaves like a server', () => {
    expect(factory.macos).toEqual(expect.arrayContaining(['power', 'remote-access', 'auto-login', 'login-items']));
    expect(factory.config.macos.power.restart_after_power_failure).toBe(true);
    expect(factory.config.macos.power.sleep_on_power).toBe(0);
  });

  it('uses the same git identity as the server profile', () => {
    expect(factory.config.git).toEqual(load('server').config.git);
  });
});
