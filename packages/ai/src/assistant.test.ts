import { describe, expect, it } from 'vitest';
import {
  bundleFor,
  deadline,
  loopCandidates,
  regretIssues,
  senderRisk,
  snoozeReady,
} from './assistant.ts';

describe('Open Loops', () => {
  const friday = new Date('2026-11-27T19:00:00Z');
  it('extracts promises and relative deadlines without counting quoted history', () => {
    expect(
      loopCandidates(
        'I’ll send the revised estimate by Monday. Could you confirm the loading space?\n> I will call you tomorrow.',
        true,
        friday,
      ),
    ).toEqual([
      {
        kind: 'promised',
        text: 'I’ll send the revised estimate by Monday.',
        due: '2026-11-30',
      },
      {
        kind: 'deadline',
        text: 'I’ll send the revised estimate by Monday.',
        due: '2026-11-30',
      },
      {
        kind: 'question',
        text: 'Could you confirm the loading space?',
        due: null,
      },
    ]);
    expect(
      loopCandidates('I can send the file if you want.', false, friday),
    ).toEqual([]);
    expect(
      deadline(
        'Payment is due by January 5.',
        new Date('2026-12-31T19:00:00Z'),
      ),
    ).toBe('2027-01-05');
    expect(deadline('February 30', friday)).toBeNull();
  });
});
describe('contextual snooze', () => {
  it('waits for its condition or the fallback time', () => {
    expect(snoozeReady('time', 30, 20, true, true)).toBe(false);
    expect(snoozeReady('desktop', 30, 20, false, true)).toBe(true);
    expect(snoozeReady('after-reply', 30, 20, true)).toBe(true);
    expect(snoozeReady('no-reply', 30, 20, false)).toBe(false);
    expect(snoozeReady('no-reply', 30, 30, false)).toBe(true);
  });
});
describe('inbox checks', () => {
  it('explains topic groupings and raises risk from multiple indicators', () => {
    expect(
      bundleFor('Deposit and lease questions', '', [], false),
    ).toMatchObject({ title: 'Apartment move', noise: false });
    expect(
      bundleFor('Your order from Morrow Supply', '', [], false),
    ).toMatchObject({ title: 'Receipts', noise: true });
    expect(
      senderRisk('Urgent', 'Confirm lunch when you have a chance.').risk,
    ).toBe('review');
    expect(
      senderRisk('Mailbox suspension', 'Verify your identity immediately.')
        .risk,
    ).toBe('high');
  });
  it('flags attachment, audience, missed question, and late-night tone and suggests an edit', () => {
    const result = regretIssues({
      text: 'This is ridiculous. I’ve attached the file.',
      to: ['a@example.test', 'b@example.test'],
      cc: [],
      bcc: [],
      mode: 'reply-all',
      sourceText: 'Where should I park the delivery van?',
      files: 0,
      hour: 1,
    });
    expect(result.map((issue) => issue.kind)).toEqual([
      'attachment',
      'recipient',
      'question',
      'tone',
      'overnight',
    ]);
    expect(result.find((issue) => issue.kind === 'tone')?.rewrite).toContain(
      'I’m concerned about this',
    );
  });
});
