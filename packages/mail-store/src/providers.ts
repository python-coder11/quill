import {
  imapProvider,
  nativeProvider,
  oauthConfig,
  oauthTokensSchema,
  openCredentials,
  openSecret,
  refreshOAuth,
  sealSecret,
} from '@quill/email-providers';
import type { EmailProvider, NativeProvider } from '@quill/email-providers';
import { oauthProviderSchema } from '@quill/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from './client.ts';
import { mailboxAccounts } from './schema.ts';

export type ProviderAccount = Pick<
  typeof mailboxAccounts.$inferSelect,
  'id' | 'provider' | 'encryptedCredentials'
>;
export async function connectedProvider(
  db: Database,
  account: ProviderAccount,
  key: Buffer,
  allowLocal: boolean,
): Promise<EmailProvider | NativeProvider> {
  if (!account.encryptedCredentials) throw new Error('Reconnect this mailbox');
  if (account.provider === 'imap')
    return imapProvider(
      openCredentials(account.encryptedCredentials, key, account.id),
      allowLocal,
    );
  const provider = oauthProviderSchema.parse(account.provider);
  const config = oauthConfig(provider);
  if (!config) throw new Error('Mailbox provider is not configured');
  const aad = `oauth:${provider}:${account.id}`;
  let tokens = oauthTokensSchema.parse(
    openSecret(account.encryptedCredentials, key, aad),
  );
  if (tokens.expiresAt <= Date.now() + 60_000) {
    tokens = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${account.id}, 710))`,
      );
      const [latest] = await tx
        .select({ credentials: mailboxAccounts.encryptedCredentials })
        .from(mailboxAccounts)
        .where(
          and(
            eq(mailboxAccounts.id, account.id),
            eq(mailboxAccounts.provider, provider),
          ),
        )
        .for('update');
      if (!latest?.credentials) throw new Error('Reconnect this mailbox');
      const current = oauthTokensSchema.parse(
        openSecret(latest.credentials, key, aad),
      );
      if (current.expiresAt > Date.now() + 60_000) return current;
      const refreshed = await refreshOAuth(config, current.refreshToken);
      await tx
        .update(mailboxAccounts)
        .set({ encryptedCredentials: sealSecret(refreshed, key, aad) })
        .where(eq(mailboxAccounts.id, account.id));
      return refreshed;
    });
  }
  return nativeProvider(provider, tokens.accessToken);
}
