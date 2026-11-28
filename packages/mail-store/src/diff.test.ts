import { describe, expect, it } from 'vitest';
import { diffFlags, diffUids, seen } from './diff.ts';

describe('mailbox diffing', () => {
  const prior = [
    { uid: 1, flags: ['\\Answered', '\\Seen'] },
    { uid: 2, flags: [] },
  ];

  it('separates new and expunged UIDs even when the server has gaps', () => {
    expect(diffUids(prior, [1, 4, 7], false)).toEqual({
      added: [4, 7],
      removed: [2],
    });
    expect(diffUids(prior, [1, 2], false)).toEqual({ added: [], removed: [] });
  });

  it('reimports even overlapping UIDs when UIDVALIDITY changes', () => {
    expect(diffUids(prior, [1, 4], true)).toEqual({
      added: [1, 4],
      removed: [1, 2],
    });
  });

  it('detects actual flag changes and recognizes the case-insensitive Seen flag', () => {
    expect(
      diffFlags(new Map(prior.map((row) => [row.uid, row])), [
        { uid: 1, size: 1024, flags: ['\\Seen', '\\Answered'] },
        { uid: 2, size: 1024, flags: ['\\SEEN'] },
        { uid: 3, size: 1024, flags: ['\\Deleted'] },
      ]),
    ).toEqual([{ uid: 2, flags: ['\\SEEN'] }]);
    expect(seen(['\\SEEN'])).toBe(true);
  });
});
