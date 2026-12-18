import { describe, expect, it } from 'vitest';

import { withUnreadBaseline } from './unread-baseline.js';

describe('withUnreadBaseline', () => {
  const session = (time) => ({ id: 'ses_a', time: { created: 1, updated: 1, ...time } });

  it('serves a turn that ended before the baseline as seen', () => {
    expect(withUnreadBaseline(session({ idle: 100 }), 500).time.viewed).toBe(100);
    expect(withUnreadBaseline(session({ idle: 100, viewed: 50 }), 500).time.viewed).toBe(100);
    expect(withUnreadBaseline(session({ idle: 500 }), 500).time.viewed).toBe(500);
  });

  it('leaves later turns, seen turns and sessions without a turn as they are', () => {
    const later = session({ idle: 600, viewed: 50 });
    expect(withUnreadBaseline(later, 500)).toBe(later);
    const seen = session({ idle: 100, viewed: 100 });
    expect(withUnreadBaseline(seen, 500)).toBe(seen);
    const fresh = session({});
    expect(withUnreadBaseline(fresh, 500)).toBe(fresh);
    expect(withUnreadBaseline(null, 500)).toBeNull();
  });
});
