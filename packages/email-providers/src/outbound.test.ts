import { describe, expect, it } from 'vitest';
import { makeMime } from './outbound.ts';
import { extractAttachment, parseMessage } from './provider.ts';

describe('outbound MIME', () => {
  it('preserves multipart bodies and attachment content without exposing blind copies', async () => {
    const data = Buffer.from('Test attachment');
    const raw = await makeMime({
      from: 'sender@example.test',
      to: ['receiver@example.test'],
      cc: ['copy@example.test'],
      bcc: ['private@example.test'],
      subject: 'A message',
      text: 'Plain text',
      html: '<p><strong>Formatted</strong></p>',
      messageId: '<message@example.test>',
      inReplyTo: 'parent@example.test',
      references: ['parent@example.test'],
      attachments: [
        { filename: 'example.txt', mediaType: 'text/plain', content: data },
      ],
    });
    const parsed = await parseMessage(
      { uid: 1, source: raw, receivedAt: new Date() },
      'fixture',
    );
    expect(raw.toString()).not.toContain('private@example.test');
    expect(parsed).toMatchObject({
      messageId: 'message@example.test',
      inReplyTo: 'parent@example.test',
      sanitizedHtml: '<p><strong>Formatted</strong></p>',
      attachments: [{ filename: 'example.txt' }],
    });
    await expect(extractAttachment(raw, '0')).resolves.toEqual(data);
  });
});
