import { errorSchema } from '@quill/shared';

type Decoder<T> = { parse(value: unknown): T };

export async function mailRequest<T>(
  path: string,
  schema: Decoder<T>,
  options?: RequestInit,
) {
  const result = await fetch(`/api/mail${path}`, {
    cache: 'no-store',
    ...options,
  });
  const payload: unknown = await result.json().catch(() => null);
  if (!result.ok) {
    const error = errorSchema.safeParse(payload);
    throw new Error(
      error.success
        ? error.data.message
        : 'Quill could not complete the request.',
    );
  }
  return schema.parse(payload);
}

export function jsonRequest(method: string, data: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  };
}
