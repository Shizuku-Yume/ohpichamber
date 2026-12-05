import { z } from 'zod';
import type * as nodeFsPromises from 'node:fs/promises';
import type * as nodeOs from 'node:os';
import type * as nodePath from 'node:path';
import { createSshPassphraseStore } from './ssh-passphrases.js';
import { createManagedSshCredentialStore } from './ssh-credential-storage.js';
import { createManagedSshInventory } from './credentials.js';

const fileCodeSchema = z.object({ code: z.string() });
const passphraseEntrySchema = z.object({
  id: z.string(),
  integrationID: z.string(),
  value: z.object({
    type: z.string(),
    key: z.string().optional(),
  }),
});
type SshPassphraseSource = Parameters<typeof createSshPassphraseStore>[0];
type PassphraseEntry = Parameters<SshPassphraseSource['create']>[0];
type ListedPassphraseEntry = z.infer<typeof passphraseEntrySchema>;

const passphraseFileSource = ({ filePath, fsImpl }: {
  filePath: string;
  fsImpl: typeof nodeFsPromises;
}): SshPassphraseSource => ({
  list: async (): Promise<ListedPassphraseEntry[]> => {
    try {
      const raw = await fsImpl.readFile(filePath, 'utf8');
      const parsed = z.array(passphraseEntrySchema).safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : [];
    } catch (err) {
      if (fileCodeSchema.safeParse(err).data?.code === 'ENOENT') return [];
      throw err;
    }
  },
  create: async (entry: PassphraseEntry) => {
    let list: ListedPassphraseEntry[] = [];
    try {
      const raw = await fsImpl.readFile(filePath, 'utf8');
      const parsed = z.array(passphraseEntrySchema).safeParse(JSON.parse(raw));
      if (parsed.success) list = parsed.data;
    } catch (err) {
      if (fileCodeSchema.safeParse(err).data?.code !== 'ENOENT') throw err;
    }
    const idx = list.findIndex((e) => e.id === entry.id);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fsImpl.writeFile(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
    await fsImpl.rename(tmp, filePath);
  },
  remove: async (id: string) => {
    let list: ListedPassphraseEntry[] = [];
    try {
      const raw = await fsImpl.readFile(filePath, 'utf8');
      const parsed = z.array(passphraseEntrySchema).safeParse(JSON.parse(raw));
      if (parsed.success) list = parsed.data;
    } catch (err) {
      if (fileCodeSchema.safeParse(err).data?.code !== 'ENOENT') throw err;
    }
    list = list.filter((e) => e.id !== id);
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fsImpl.writeFile(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
    await fsImpl.rename(tmp, filePath);
  },
});

export const createManagedSshRuntime = ({ dataDir, fsImpl, osImpl, pathImpl }: {
  dataDir: string;
  fsImpl: typeof nodeFsPromises;
  osImpl: typeof nodeOs;
  pathImpl: typeof nodePath;
}) => {
  const store = createManagedSshCredentialStore({
    filePath: pathImpl.join(dataDir, 'git-ssh-credentials.json'),
    fsImpl,
  });
  const passphrases = createSshPassphraseStore(passphraseFileSource({
    filePath: pathImpl.join(dataDir, 'git-ssh-passphrases.json'),
    fsImpl,
  }));
  const inventory = createManagedSshInventory({
    passphrases,
    store,
    snapshotRoot: pathImpl.join(dataDir, 'git-ssh-operation-keys'),
    discoveryRoot: pathImpl.join(osImpl.homedir(), '.ssh'),
    managedKeyRoot: pathImpl.join(dataDir, 'git-ssh-private-keys'),
    fsImpl,
  });
  return { store, passphrases, inventory };
};
