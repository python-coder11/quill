import { describe, expect, it } from 'vitest';
import { parseSearch } from './search.js';

describe('mail search', () => {
  it('keeps quoted phrases and extracts consecutive filters', () => {
    expect(
      parseSearch(
        'from:"Maya Chen" to:agent@example.test has:attachment "move in" is:unread after:2026-11-12',
      ),
    ).toEqual({
      terms: '"move in"',
      filters: [
        { key: 'from', value: 'Maya Chen' },
        { key: 'to', value: 'agent@example.test' },
        { key: 'has', value: 'attachment' },
        { key: 'is', value: 'unread' },
        { key: 'after', value: '2026-11-12' },
      ],
    });
  });

  it('rejects dates that would otherwise roll over into the next month', () => {
    expect(() => parseSearch('before:2026-02-30')).toThrow('YYYY-MM-DD');
    expect(parseSearch('before:2028-02-29').filters).toHaveLength(1);
  });

  it('treats unsupported operators as ordinary search text', () => {
    expect(parseSearch('in:archive is:read')).toEqual({
      terms: 'in:archive is:read',
      filters: [],
    });
  });
});
