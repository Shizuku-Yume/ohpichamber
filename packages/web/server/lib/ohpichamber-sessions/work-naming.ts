import { z } from 'zod';

const textSchema = z.string().trim().catch('');
const asText = (value: unknown) => textSchema.parse(value);

const normalizeDirectory = (value: string) => asText(value).replace(/\\/g, '/').replace(/\/+$/, '');

export const linkedWorktreeOf = (directory: string, checkouts: { path: string }[]) => {
  const target = normalizeDirectory(directory);
  let match: { root: string; path: string; main: boolean } | null = null;
  for (const [index, checkout] of checkouts.entries()) {
    const root = normalizeDirectory(checkout?.path);
    if (!root || (target !== root && !target.startsWith(`${root}/`))) continue;
    if (!match || root.length > match.root.length) match = { root, path: checkout.path, main: index === 0 };
  }
  return match && !match.main ? match.path : null;
};
