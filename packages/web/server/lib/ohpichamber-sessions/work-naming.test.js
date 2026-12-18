import { describe, expect, it } from 'vitest';
import { linkedWorktreeOf } from './work-naming.js';

describe('linkedWorktreeOf', () => {
  it('uses linked topology for naming eligibility, including nested and Windows directories', () => {
    const checkouts = [{ path: '/repo' }, { path: '/repo/linked' }];
    expect(linkedWorktreeOf('/repo', checkouts)).toBeNull();
    expect(linkedWorktreeOf('/repo/src', checkouts)).toBeNull();
    expect(linkedWorktreeOf('/plain', checkouts)).toBeNull();
    expect(linkedWorktreeOf('/repo/linked/src/', checkouts)).toBe('/repo/linked');
    expect(linkedWorktreeOf('/repo/linked-other', checkouts)).toBeNull();
    expect(linkedWorktreeOf('C:\\wt\\src', [{ path: 'C:\\repo' }, { path: 'C:\\wt' }])).toBe('C:\\wt');
  });
});
