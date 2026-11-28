import { describe, expect, it } from 'vitest';
import {
  createSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from './crypto.js';

describe('Quill authentication', () => {
  it('salts each password hash and accepts only the original password', async () => {
    const password = 'a long example passphrase';
    const first = await hashPassword(password);
    const second = await hashPassword(password);
    expect(first).not.toBe(second);
    expect(first).not.toContain(password);
    await expect(verifyPassword(password, first)).resolves.toBe(true);
    await expect(verifyPassword('incorrect password', first)).resolves.toBe(
      false,
    );
  });

  it('rejects missing and invalid stored hashes', async () => {
    await expect(verifyPassword('a long example passphrase')).resolves.toBe(
      false,
    );
    await expect(
      verifyPassword('a long example passphrase', 'invalid'),
    ).resolves.toBe(false);
  });

  it('creates opaque tokens and stores a keyed digest', () => {
    const token = createSessionToken();
    const secret = 'ab'.repeat(32);
    const hash = hashSessionToken(token, secret);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createSessionToken()).not.toBe(token);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hashSessionToken(token, secret)).toBe(hash);
    expect(hashSessionToken(token, 'cd'.repeat(32))).not.toBe(hash);
  });
});
