import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      64,
      { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 },
      (error, key) => {
        if (error) reject(error);
        else resolve(key);
      },
    );
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt-v1:${salt.toString('hex')}:${(await derive(password, salt)).toString('hex')}`;
}

export async function verifyPassword(password: string, encoded?: string) {
  const match = encoded?.match(/^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{128})$/);
  const salt = Buffer.from(match?.[1] ?? '0'.repeat(32), 'hex');
  const expected = Buffer.from(match?.[2] ?? '0'.repeat(128), 'hex');
  const equal = timingSafeEqual(await derive(password, salt), expected);
  return Boolean(match) && equal;
}

export const createSessionToken = () => randomBytes(32).toString('base64url');

export function hashSessionToken(token: string, secret: string) {
  return createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(token)
    .digest('hex');
}
