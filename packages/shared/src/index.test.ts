import { describe, expect, it } from 'vitest';
import { credentialsSchema } from './index.js';

describe('credentialsSchema', () => {
  it('normalizes email and preserves the password exactly', () => {
    const password = ' Padded Password ';
    expect(
      credentialsSchema.parse({ email: '  User@Example.com ', password }),
    ).toEqual({
      email: 'user@example.com',
      password,
    });
  });

  it('rejects invalid email and passwords outside the supported range', () => {
    expect(
      credentialsSchema.safeParse({
        email: 'invalid',
        password: 'a'.repeat(12),
      }).success,
    ).toBe(false);
    expect(
      credentialsSchema.safeParse({
        email: 'user@example.com',
        password: 'a'.repeat(11),
      }).success,
    ).toBe(false);
    expect(
      credentialsSchema.safeParse({
        email: 'user@example.com',
        password: 'a'.repeat(129),
      }).success,
    ).toBe(false);
  });
});
