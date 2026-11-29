import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createWindowRestoreChannel } from './context-window.mjs';

describe('window restore channel', () => {
  it('hands a saved state to the taker and deletes it', async () => {
    const channel = createWindowRestoreChannel();
    channel.save('owner', { tab: 'git' });
    const taken = await channel.take('owner');
    assert.deepEqual(taken, { version: 0, state: { tab: 'git' } });
    assert.equal(await channel.take('owner', { timeoutMs: 30 }), null);
  });

  it('wakes a waiting taker when the save lands', async () => {
    const channel = createWindowRestoreChannel();
    const pending = channel.take('owner');
    channel.save('owner', { tab: 'files' });
    const taken = await pending;
    assert.deepEqual(taken, { version: 0, state: { tab: 'files' } });
  });

  it('times a waiter out when nothing gets saved', async () => {
    const channel = createWindowRestoreChannel();
    assert.equal(await channel.take('owner', { timeoutMs: 20 }), null);
  });

  it('saveUnlessNewer keeps the newer save and wins ties', async () => {
    const channel = createWindowRestoreChannel();
    channel.save('owner', { first: true });
    channel.save('owner', { second: true });
    assert.equal(channel.saveUnlessNewer('owner', 0, { stale: true }), false);
    assert.equal(channel.saveUnlessNewer('owner', 1, { fresh: true }), true);
    assert.equal(channel.peek('owner')?.state?.fresh, true);
  });

  it('version counts every save', async () => {
    const channel = createWindowRestoreChannel();
    channel.save('owner', { a: 1 });
    channel.save('owner', { a: 2 });
    channel.save('owner', { a: 3 });
    assert.equal(channel.peek('owner')?.version, 2);
  });
});
