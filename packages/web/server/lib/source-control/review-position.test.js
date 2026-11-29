import { describe, expect, it } from 'vitest';
import { pairedDiffLine, reviewCommentPosition, reviewDraftEntries } from './review-position.js';

const fail = (message) => { throw new Error(message); };

describe('reviewCommentPosition', () => {
  it('keeps lines of one side, or a whole file without lines', () => {
    expect(reviewCommentPosition({ path: 'a', side: 'new', line: 3 }, fail)).toEqual({ path: 'a', side: 'new', line: 3 });
    expect(reviewCommentPosition({ path: 'a', side: 'old', startLine: 1, line: 3 }, fail)).toEqual({ path: 'a', side: 'old', startLine: 1, line: 3 });
    expect(reviewCommentPosition({ path: 'a' }, fail)).toEqual({ path: 'a' });
  });

  it.each([
    [{ path: '', side: 'new', line: 1 }],
    [{ path: 'a', side: 'both', line: 1 }],
    [{ path: 'a', side: 'new', line: 0 }],
    [{ path: 'a', side: 'new', startLine: 4, line: 3 }],
    [{ path: 'a', side: 'new' }],
    [{ path: 'a', startLine: 2 }],
  ])('refuses %j', (body) => {
    expect(() => reviewCommentPosition(body, fail)).toThrow();
  });
});

describe('pairedDiffLine', () => {
  const patch = '@@ -10,3 +10,3 @@ fn\n ctx\n-old\n+new\n ctx2\n\\ No newline at end of file\n@@ -40 +40,2 @@\n end\n+tail\n';

  it('names both sides of an unchanged line and one side of a changed one', () => {
    expect(pairedDiffLine(patch, 'new', 10)).toEqual({ oldLine: 10, newLine: 10 });
    expect(pairedDiffLine(patch, 'old', 12)).toEqual({ oldLine: 12, newLine: 12 });
    expect(pairedDiffLine(patch, 'new', 11)).toEqual({ oldLine: null, newLine: 11 });
    expect(pairedDiffLine(patch, 'old', 11)).toEqual({ oldLine: 11, newLine: null });
    expect(pairedDiffLine(patch, 'new', 41)).toEqual({ oldLine: null, newLine: 41 });
  });

  it('answers null for a line outside the hunks', () => {
    expect(pairedDiffLine(patch, 'new', 20)).toBeNull();
    expect(pairedDiffLine('', 'new', 1)).toBeNull();
  });
});

describe('reviewDraftEntries file comments', () => {
  const entriesWith = (fileComments) => reviewDraftEntries({
    fileComments,
    commentText: (body) => String(body ?? ''),
    fail,
  });
  const context = { target: { number: 2, headSha: 'a'.repeat(40) } };

  it('lets a whole-file comment through for a host that declares file comments', () => {
    const entries = entriesWith(true);
    const comment = entries['/pr/review/comment'].normalize({ path: 'a', body: 'Note' }, context);
    expect(comment.position).toEqual({ path: 'a' });
  });

  it('refuses a whole-file comment for a host that comments on lines only', () => {
    const entries = entriesWith(false);
    expect(() => entries['/pr/review/comment'].normalize({ path: 'a', body: 'Note' }, context)).toThrow('This host comments on lines only, not on a whole file');
    expect(entries['/pr/review/comment'].normalize({ path: 'a', side: 'new', line: 3, body: 'Note' }, context).position).toEqual({ path: 'a', side: 'new', line: 3 });
  });

  it('defaults to file comments for a host that names no preference', () => {
    const entries = reviewDraftEntries({ commentText: (body) => String(body ?? ''), fail });
    expect(entries['/pr/review/comment'].normalize({ path: 'a', body: 'Note' }, context).position).toEqual({ path: 'a' });
  });
});
