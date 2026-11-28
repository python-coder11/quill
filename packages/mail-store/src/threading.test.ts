import { describe, expect, it } from 'vitest';
import { matchingThread, normalizeSubject } from './threading.ts';

const candidate = {
  id: 'thread-id',
  subject: 'Apartment inspection',
  participants: ['maya@example.test'],
};

describe('subject fallback', () => {
  it('normalizes nested prefixes and whitespace', () => {
    expect(normalizeSubject('  Fwd: RE[2]:   Apartment   inspection ')).toBe(
      'apartment inspection',
    );
  });

  it('matches reply-like messages with a common correspondent', () => {
    expect(
      matchingThread(
        {
          subject: 'Re: Apartment inspection',
          participants: candidate.participants,
          hasParent: false,
        },
        [candidate],
      ),
    ).toBe(candidate.id);
  });

  it('leaves unrelated conversations and explicit references to other messages alone', () => {
    expect(
      matchingThread(
        {
          subject: candidate.subject,
          participants: candidate.participants,
          hasParent: false,
        },
        [candidate],
      ),
    ).toBeUndefined();
    expect(
      matchingThread(
        {
          subject: 'Re: ' + candidate.subject,
          participants: ['other@example.test'],
          hasParent: false,
        },
        [candidate],
      ),
    ).toBeUndefined();
    expect(
      matchingThread(
        {
          subject: 'Re: ' + candidate.subject,
          participants: candidate.participants,
          hasParent: true,
        },
        [candidate],
      ),
    ).toBeUndefined();
  });
});
