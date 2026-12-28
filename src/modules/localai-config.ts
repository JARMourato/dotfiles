import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { ProfileConfig } from '../types';

export interface LocalAiSettings {
  modelDir: string;
  /** localhost = this Mac only; all = every network address, which needs a key */
  listen: 'localhost' | 'all';
  port: number;
  customKernel: boolean;
  memoryGuardGb?: number;
}

export const OMLX_KEYCHAIN_SERVICE = 'omlx-api-key';
export const OMLX_TAP = 'jundot/omlx';
export const OMLX_TAP_URL = 'https://github.com/jundot/omlx';
export const OMLX_FORMULA = 'jundot/omlx/omlx';

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function resolveLocalAiSettings(profile: ProfileConfig, home: string): LocalAiSettings {
  const cfg = profile.config.localai ?? {};

  const listen = cfg.listen ?? 'localhost';
  if (listen !== 'localhost' && listen !== 'all') {
    throw new Error(`Invalid config.localai.listen: ${String(listen)} (use localhost or all)`);
  }

  const port = cfg.port ?? 8000;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid config.localai.port: ${String(port)}`);
  }

  const rawDir = cfg.model_dir ?? '~/.omlx/models';
  const modelDir = rawDir === '~' ? home : rawDir.startsWith('~/') ? path.join(home, rawDir.slice(2)) : rawDir;

  const settings: LocalAiSettings = { modelDir, listen, port, customKernel: cfg.custom_kernel === true };
  if (cfg.memory_guard_gb !== undefined && cfg.memory_guard_gb !== null) {
    if (typeof cfg.memory_guard_gb !== 'number' || cfg.memory_guard_gb <= 0) {
      throw new Error(`Invalid config.localai.memory_guard_gb: ${String(cfg.memory_guard_gb)}`);
    }
    settings.memoryGuardGb = cfg.memory_guard_gb;
  }
  return settings;
}

/** 32 lowercase hex characters. */
export function generateApiKey(): string {
  return randomBytes(16).toString('hex');
}

/** Parse ~/.omlx/settings.json. A missing file (null) is an empty object; anything unreadable throws. */
export function parseOmlxSettings(text: string | null): Json {
  if (text === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!isObject(parsed)) {
    throw new Error('~/.omlx/settings.json is not valid JSON; fix or move it, then run again');
  }
  return parsed;
}

function section(root: Json, key: string): Json {
  const current = root[key];
  const copy = isObject(current) ? { ...current } : {};
  root[key] = copy;
  return copy;
}

/**
 * Merge our settings into oMLX's settings file, keeping every key we do not manage.
 * The brew service runs `omlx serve` with no flags, so this file is all it reads.
 * A network-facing server without a key would crash-loop, so that is refused here.
 */
export function buildOmlxSettings(existing: Json, s: LocalAiSettings, apiKey: string | null): Json {
  if (s.listen === 'all' && !apiKey) {
    throw new Error('oMLX cannot listen on the network without an API key');
  }

  const out: Json = { ...existing };

  const server = section(out, 'server');
  server.host = s.listen === 'all' ? '0.0.0.0' : '127.0.0.1';
  server.port = s.port;

  section(out, 'model').model_dirs = [s.modelDir];

  if (s.listen === 'all') {
    section(out, 'auth').api_key = apiKey;
  }

  if (s.memoryGuardGb !== undefined) {
    section(out, 'memory').memory_guard_custom_ceiling_gb = s.memoryGuardGb;
  }

  return out;
}

export type Exec = (cmd: string, args: string[]) => Promise<{ ok: boolean; stdout: string; stderr: string }>;

/**
 * Store the key in the login keychain. The command's own error text repeats
 * its arguments, key included, so a failure is reported with a fixed message.
 */
export async function storeApiKey(exec: Exec, user: string, key: string): Promise<void> {
  const result = await exec('security', ['add-generic-password', '-U', '-s', OMLX_KEYCHAIN_SERVICE, '-a', user, '-w', key]);
  if (!result.ok) {
    throw new Error('Could not store the oMLX key in the login keychain. Unlock it (security unlock-keychain) and run again.');
  }
}

/** True when the settings file already holds everything buildOmlxSettings would set. */
export function settingsApplied(existing: Json, s: LocalAiSettings): boolean {
  const server = isObject(existing.server) ? existing.server : {};
  const model = isObject(existing.model) ? existing.model : {};
  const auth = isObject(existing.auth) ? existing.auth : {};
  const memory = isObject(existing.memory) ? existing.memory : {};

  if (server.host !== (s.listen === 'all' ? '0.0.0.0' : '127.0.0.1')) return false;
  if (server.port !== s.port) return false;
  const dirs = model.model_dirs;
  if (!Array.isArray(dirs) || dirs.length !== 1 || dirs[0] !== s.modelDir) return false;
  if (s.listen === 'all' && !(typeof auth.api_key === 'string' && auth.api_key.length > 0)) return false;
  if (s.memoryGuardGb !== undefined && memory.memory_guard_custom_ceiling_gb !== s.memoryGuardGb) return false;
  return true;
}

/** A copy that is safe to print. */
export function redactSettings(settings: Json): Json {
  const out: Json = { ...settings };
  if (isObject(out.auth) && 'api_key' in out.auth) {
    out.auth = { ...out.auth, api_key: '<redacted>' };
  }
  return out;
}

/** The formula asks a y/N question unless the native kernels are requested. */
export function omlxInstallCommand(s: LocalAiSettings): string[] {
  if (s.customKernel) return ['brew', 'install', OMLX_FORMULA, '--with-custom-kernel'];
  return ['bash', '-c', `echo y | brew install ${OMLX_FORMULA}`];
}
