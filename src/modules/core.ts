import type { ModuleV2 } from '../types';
import { detectFormulas, installFormula, installFormulas } from './helpers';

const items = [
  { id: 'jq', label: 'jq' },
  { id: 'curl', label: 'curl' },
  { id: 'wget', label: 'wget' },
  { id: 'tree', label: 'tree' },
  { id: 'bat', label: 'bat' },
  { id: 'fd', label: 'fd' },
  { id: 'ripgrep', label: 'ripgrep' },
  { id: 'htop', label: 'htop' },
  { id: 'bun', label: 'Bun' },
  { id: 'gh', label: 'GitHub CLI' },
  { id: 'tmux', label: 'tmux' },
];

export const coreModule: ModuleV2 = {
  name: 'core',
  label: 'Core Tools',
  description: 'jq, curl, wget, tree, bat, fd, ripgrep, htop, bun, gh',
  items,
  // tmux is opt-in so profiles that take the defaults are unchanged
  defaultItems: items.map((item) => item.id).filter((id) => id !== 'tmux'),
  async detect(selectedItems) {
    return detectFormulas(selectedItems);
  },
  async install(selectedItems, opts) {
    await installFormulas(selectedItems, opts);
  },
  async installItem(item, opts) {
    await installFormula(item, opts);
  },
};
