import { describe, expect, it } from 'vitest';
import { modules } from '../src/modules/index';

describe('module registry', () => {
  it('has unique module names', () => {
    const names = modules.map((m) => m.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('only lists default items that exist', () => {
    for (const mod of modules) {
      const ids = new Set(mod.items.map((i) => i.id));
      for (const id of mod.defaultItems) {
        expect(ids.has(id), `${mod.name}: ${id}`).toBe(true);
      }
    }
  });

  it('has unique item ids inside each module', () => {
    for (const mod of modules) {
      const ids = mod.items.map((i) => i.id);
      expect(new Set(ids).size, mod.name).toBe(ids.length);
    }
  });
});
