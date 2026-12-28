import { describe, expect, it } from 'vitest';
import {
  OMLX_KEYCHAIN_SERVICE,
  buildOmlxSettings,
  generateApiKey,
  omlxInstallCommand,
  parseOmlxSettings,
  redactSettings,
  resolveLocalAiSettings,
} from '../src/modules/localai-config';

const home = '/Users/x';
const profile = (localai?: object) => ({ name: 'p', description: '', config: localai ? { localai } : {} }) as never;
const d = resolveLocalAiSettings(profile(), home);
const all = { ...d, listen: 'all' as const };
const key = 'k'.repeat(32);

describe('resolveLocalAiSettings', () => {
  it('defaults to this Mac only', () => {
    expect(d).toEqual({ modelDir: '/Users/x/.omlx/models', listen: 'localhost', port: 8000, customKernel: false });
  });

  it('reads configured values and expands ~', () => {
    expect(resolveLocalAiSettings(profile({ model_dir: '~/m', listen: 'all', port: 9000, custom_kernel: true, memory_guard_gb: 40 }), home)).toEqual({
      modelDir: '/Users/x/m', listen: 'all', port: 9000, customKernel: true, memoryGuardGb: 40,
    });
  });

  it('rejects an unknown listen value and a bad port', () => {
    expect(() => resolveLocalAiSettings(profile({ listen: 'tailscale' }), home)).toThrow();
    expect(() => resolveLocalAiSettings(profile({ port: 70000 }), home)).toThrow();
    expect(() => resolveLocalAiSettings(profile({ port: '8000; x' }), home)).toThrow();
  });
});

describe('generateApiKey', () => {
  it('makes a fresh 32-character hex key each time', () => {
    expect(generateApiKey()).toMatch(/^[0-9a-f]{32}$/);
    expect(generateApiKey()).not.toBe(generateApiKey());
  });
});

describe('buildOmlxSettings', () => {
  it('never opens the server to the network without a key', () => {
    expect(() => buildOmlxSettings({}, all, null)).toThrow();
    expect(() => buildOmlxSettings({}, all, '')).toThrow();
  });

  it('keeps settings it does not manage', () => {
    const out = buildOmlxSettings({ ui: { theme: 'dark' }, server: { log_level: 'info' } }, all, key) as any;
    expect(out.ui.theme).toBe('dark');
    expect(out.server.log_level).toBe('info');
  });

  it('sets address, port, model folder and key for network use', () => {
    const out = buildOmlxSettings({}, all, key) as any;
    expect(out.server.host).toBe('0.0.0.0');
    expect(out.server.port).toBe(8000);
    expect(out.model.model_dirs).toEqual(['/Users/x/.omlx/models']);
    expect(out.auth.api_key).toBe(key);
  });

  it('stays on localhost with no key by default', () => {
    const out = buildOmlxSettings({}, d, null) as any;
    expect(out.server.host).toBe('127.0.0.1');
    expect(out.auth).toBeUndefined();
    expect(out.memory).toBeUndefined();
  });

  it('keeps an existing key when going back to localhost', () => {
    const out = buildOmlxSettings({ auth: { api_key: 'old-key' } }, d, null) as any;
    expect(out.auth.api_key).toBe('old-key');
  });

  it('sets the memory ceiling only when asked', () => {
    const out = buildOmlxSettings({}, { ...d, memoryGuardGb: 40 }, null) as any;
    expect(out.memory.memory_guard_custom_ceiling_gb).toBe(40);
  });

  it('does not change the object it was given', () => {
    const existing = { server: { host: '127.0.0.1' } };
    buildOmlxSettings(existing, all, key);
    expect(existing).toEqual({ server: { host: '127.0.0.1' } });
  });
});

describe('parseOmlxSettings', () => {
  it('reads an object and treats a missing file as empty', () => {
    expect(parseOmlxSettings('{"a":1}')).toEqual({ a: 1 });
    expect(parseOmlxSettings(null)).toEqual({});
  });

  it('refuses text that is not a JSON object', () => {
    expect(() => parseOmlxSettings('{not json')).toThrow(/not valid JSON/);
    expect(() => parseOmlxSettings('[1,2]')).toThrow(/not valid JSON/);
  });
});

describe('redactSettings', () => {
  it('hides the key', () => {
    const shown = JSON.stringify(redactSettings(buildOmlxSettings({}, all, key)));
    expect(shown).not.toContain(key);
    expect(shown).toContain('<redacted>');
  });
});

describe('omlxInstallCommand', () => {
  it('answers the formula prompt when not building kernels', () => {
    expect(omlxInstallCommand(d)).toEqual(['bash', '-c', 'echo y | brew install jundot/omlx/omlx']);
  });

  it('builds the native kernels when asked', () => {
    expect(omlxInstallCommand({ ...d, customKernel: true })).toEqual(['brew', 'install', 'jundot/omlx/omlx', '--with-custom-kernel']);
  });
});

describe('keychain item', () => {
  it('has a fixed service name', () => {
    expect(OMLX_KEYCHAIN_SERVICE).toBe('omlx-api-key');
  });
});
