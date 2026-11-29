import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { connectMailboxSchema } from '@quill/shared';
import type { MailboxConnection } from '@quill/shared';

export function mailboxKey(value: string | undefined) {
  if (!value || !/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error(
      'ENCRYPTION_KEY must contain exactly 32 bytes in hexadecimal',
    );
  }
  return Buffer.from(value, 'hex');
}

export function sealSecret(
  credentials: unknown,
  key: Buffer,
  mailboxId: string,
) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(mailboxId));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(credentials)),
    cipher.final(),
  ]);
  return ['v1', nonce, cipher.getAuthTag(), ciphertext]
    .map((value) =>
      typeof value === 'string' ? value : value.toString('base64url'),
    )
    .join('.');
}

export function openSecret(stored: string, key: Buffer, mailboxId: string) {
  const [version, nonce, tag, data, extra] = stored.split('.');
  if (version !== 'v1' || !nonce || !tag || !data || extra !== undefined) {
    throw new Error('Unsupported credential envelope');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(nonce, 'base64url'),
    { authTagLength: 16 },
  );
  decipher.setAAD(Buffer.from(mailboxId));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  const decoded = Buffer.concat([
    decipher.update(Buffer.from(data, 'base64url')),
    decipher.final(),
  ]);
  return JSON.parse(decoded.toString('utf8')) as unknown;
}

export function sealCredentials(
  credentials: MailboxConnection,
  key: Buffer,
  mailboxId: string,
) {
  return sealSecret(credentials, key, mailboxId);
}
export function openCredentials(
  stored: string,
  key: Buffer,
  mailboxId: string,
) {
  return connectMailboxSchema.parse(openSecret(stored, key, mailboxId));
}
