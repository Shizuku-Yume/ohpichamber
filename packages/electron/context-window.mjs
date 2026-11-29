const nextFrame = () => new Promise((resolve) => setImmediate(resolve));

export const createWindowRestoreChannel = () => {
  const saves = new Map();
  const waiters = new Map();

  const ownerOf = (ownerId) => {
    if (!saves.has(ownerId)) saves.set(ownerId, { version: 0, state: null });
    return saves.get(ownerId);
  };

  const takeWaiters = (ownerId) => {
    const pending = waiters.get(ownerId);
    if (pending?.length) waiters.delete(ownerId);
    return pending ?? [];
  };

  const resolveWaiters = (ownerId) => {
    for (const waiter of takeWaiters(ownerId)) waiter();
  };

  const saveForOwner = (ownerId, next) => {
    if (saves.has(ownerId)) {
      const entry = ownerOf(ownerId);
      entry.version += 1;
      entry.state = next;
    } else {
      saves.set(ownerId, { version: 0, state: next });
    }
    resolveWaiters(ownerId);
  };

  return {
    save(ownerId, next) {
      saveForOwner(ownerId, next);
    },
    saveUnlessNewer(ownerId, version, next) {
      const entry = saves.get(ownerId);
      if (entry && entry.version > version) return false;
      saveForOwner(ownerId, next);
      return true;
    },
    peek(ownerId) {
      const entry = saves.get(ownerId);
      return entry?.state ? { version: entry.version, state: entry.state } : null;
    },
    async take(ownerId, { timeoutMs = 4000 } = {}) {
      const entry = saves.get(ownerId);
      if (entry?.state) {
        saves.delete(ownerId);
        return { version: entry.version, state: entry.state };
      }
      const onWindowEvent = (event) => {
        if (event.type === 'closed') resolveWaiters(event.ownerId);
      };
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return null;
        let wake;
        const woken = new Promise((resolve) => { wake = resolve; });
        const waiterList = waiters.get(ownerId) ?? [];
        waiterList.push(wake);
        waiters.set(ownerId, waiterList);
        const outcome = await Promise.race([
          woken.then(() => 'woken'),
          new Promise((resolve) => setTimeout(() => resolve('timeout'), remaining)),
        ]);
        const listNow = waiters.get(ownerId) ?? [];
        const filtered = listNow.filter((candidate) => candidate !== wake);
        if (filtered.length) waiters.set(ownerId, filtered);
        else waiters.delete(ownerId);
        const current = saves.get(ownerId);
        if (current?.state) {
          saves.delete(ownerId);
          return { version: current.version, state: current.state };
        }
        if (outcome === 'timeout') return null;
        await nextFrame();
      }
    },
    drop(ownerId) {
      saves.delete(ownerId);
    },
  };
};
