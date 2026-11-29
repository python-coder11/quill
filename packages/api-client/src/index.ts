import createClient from 'openapi-fetch';
import type { paths } from './generated.ts';

export type { paths, components, operations } from './generated.ts';

export function createQuillClient(baseUrl: string, transport?: typeof fetch) {
  return createClient<paths>({
    baseUrl: baseUrl.replace(/\/$/, ''),
    credentials: 'include',
    fetch: transport,
  });
}
