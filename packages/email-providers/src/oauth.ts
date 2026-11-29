import { createHash, randomBytes } from 'node:crypto';
import type { OAuthProvider } from '@quill/shared';
import { z } from 'zod';

const google = 'https://accounts.google.com/o/oauth2/v2/auth';
const microsoft = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const scopes = {
  gmail: 'https://www.googleapis.com/auth/gmail.modify',
  microsoft: 'offline_access User.Read Mail.ReadWrite Mail.Send',
};
export const oauthTokensSchema = z.object({
  accessToken: z.string().min(1).max(8192),
  refreshToken: z.string().min(1).max(8192),
  expiresAt: z.number().int().positive(),
});
export type OAuthTokens = z.infer<typeof oauthTokensSchema>;

export function oauthConfig(provider: OAuthProvider, env = process.env) {
  const clientId = (
    provider === 'gmail' ? env.GOOGLE_CLIENT_ID : env.MICROSOFT_CLIENT_ID
  )?.trim();
  const clientSecret = (
    provider === 'gmail'
      ? env.GOOGLE_CLIENT_SECRET
      : env.MICROSOFT_CLIENT_SECRET
  )?.trim();
  return clientId && clientSecret
    ? { provider, clientId, clientSecret }
    : undefined;
}
type Config = NonNullable<ReturnType<typeof oauthConfig>>;

export class ProviderFailure extends Error {
  readonly status: number;
  readonly retryAfter: number;
  constructor(status: number, retryAfter = 0) {
    super(
      status === 401 || status === 403
        ? 'Provider authorization is unavailable'
        : 'Mail provider request failed',
    );
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function newOAuthRequest(config: Config, redirectUri: string) {
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const url = new URL(
    config.provider === 'gmail' ? google : microsoft + '/authorize',
  );
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    state,
    scope: scopes[config.provider],
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    ...(config.provider === 'gmail'
      ? { access_type: 'offline', prompt: 'consent' }
      : { prompt: 'select_account', response_mode: 'query' }),
  }).toString();
  return { url: url.href, state, verifier };
}

const tokenResponse = z.object({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192).optional(),
  expires_in: z
    .number()
    .int()
    .positive()
    .max(7 * 86400),
});
async function requestTokens(
  config: Config,
  form: Record<string, string>,
  transport: typeof fetch,
) {
  const endpoint =
    config.provider === 'gmail'
      ? 'https://oauth2.googleapis.com/token'
      : microsoft + '/token';
  const response = await transport(endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      ...form,
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderFailure(response.status === 400 ? 401 : response.status);
  }
  return tokenResponse.parse(await response.json());
}
export async function redeemOAuth(
  config: Config,
  code: string,
  verifier: string,
  redirectUri: string,
  transport = fetch,
) {
  const data = await requestTokens(
    config,
    {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    },
    transport,
  );
  if (!data.refresh_token) throw new ProviderFailure(401);
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
}
export async function refreshOAuth(
  config: Config,
  refreshToken: string,
  transport = fetch,
) {
  const data = await requestTokens(
    config,
    { grant_type: 'refresh_token', refresh_token: refreshToken },
    transport,
  );
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? refreshToken,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
}
