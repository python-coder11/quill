import type { OAuthProvider } from '@quill/shared';
import { z } from 'zod';
import { makeMime } from './outbound.ts';
import type { OutgoingMessage } from './outbound.ts';
import { ProviderFailure } from './oauth.ts';
import type { ProviderFolder } from './provider.ts';

export const nativeCursorSchema = z.object({
  token: z.string().max(16000).nullable(),
  anchor: z.string().max(1000).optional(),
  epoch: z.uuid().optional(),
});
export type NativeCursor = z.infer<typeof nativeCursorSchema>;
export interface NativeChange {
  id: string;
  destinations: string[];
  removed: boolean;
  flags: string[];
  receivedAt: Date;
  size?: number;
}
export interface NativePage {
  changes: NativeChange[];
  cursor: NativeCursor;
  more: boolean;
}
export interface NativeProvider {
  identity(): Promise<string>;
  catalog(): Promise<{
    folders: ProviderFolder[];
    collections: string[];
    wholeMailbox: boolean;
  }>;
  changes(collection: string, cursor: NativeCursor): Promise<NativePage>;
  mime(id: string): Promise<Buffer | null>;
  archive(id: string): Promise<void>;
  send(message: OutgoingMessage): Promise<{ raw: Buffer; partial: boolean }>;
  copySent(raw: Buffer, messageId: string): Promise<void>;
}

const gmailBase = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const graphBase = 'https://graph.microsoft.com/v1.0/me/';
const maxMime = 24 * 1024 * 1024;
const gmailArchive = 'quill:archive';
const segments = (value: string) => encodeURIComponent(value);
const id = z.string().min(1).max(1024);
const optionalArray = <T extends z.ZodType>(item: T) =>
  z.array(item).default([]);

function makeRequest(
  provider: OAuthProvider,
  token: string,
  transport: typeof fetch,
) {
  const base = new URL(provider === 'gmail' ? gmailBase : graphBase);
  return async (
    path: string,
    options?: { method: string; body: string; contentType: string },
  ) => {
    const url = new URL(path, base);
    if (
      url.origin !== base.origin ||
      url.username ||
      url.password ||
      (url.pathname !== base.pathname.slice(0, -1) &&
        !url.pathname.startsWith(base.pathname))
    )
      throw new Error('Invalid provider URL');
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await transport(url, {
        method: options?.method ?? 'GET',
        body: options?.body,
        redirect: 'error',
        signal: AbortSignal.timeout(14_000),
        headers: {
          Authorization: `Bearer ${token}`,
          ...(provider === 'microsoft'
            ? { Prefer: 'IdType="ImmutableId"' }
            : {}),
          ...(options ? { 'Content-Type': options.contentType } : {}),
        },
      });
      if (result.ok) return result;
      const retryAfter = Number(result.headers.get('retry-after')) || 0;
      await result.body?.cancel().catch(() => undefined);
      if (
        !options &&
        attempt === 0 &&
        (result.status === 429 || result.status >= 500) &&
        retryAfter <= 3
      ) {
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(1, retryAfter) * 1000),
        );
        continue;
      }
      throw new ProviderFailure(result.status, retryAfter);
    }
    throw new Error('Mail provider unavailable');
  };
}

async function limitedContent(response: Response, limit: number) {
  if (!response.body) return null;
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    return null;
  }
  const source = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await source.read();
      if (done) return Buffer.concat(chunks, bytes);
      bytes += value.length;
      if (bytes > limit) {
        await source.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    source.releaseLock();
  }
}

const gmailProfile = z.object({ emailAddress: z.email(), historyId: id });
const gmailLabels = z.object({
  labels: optionalArray(
    z.object({ id, name: z.string(), type: z.string().optional() }),
  ),
});
const gmailList = z.object({
  messages: optionalArray(z.object({ id })),
  nextPageToken: id.optional(),
});
const gmailMeta = z.object({
  id,
  labelIds: optionalArray(id),
  internalDate: z.coerce.number(),
  sizeEstimate: z.number().optional(),
});
const gmailHistory = z.object({
  history: optionalArray(
    z.object({
      messages: optionalArray(z.object({ id })),
      messagesAdded: optionalArray(z.object({ message: z.object({ id }) })),
      messagesDeleted: optionalArray(z.object({ message: z.object({ id }) })),
      labelsAdded: optionalArray(z.object({ message: z.object({ id }) })),
      labelsRemoved: optionalArray(z.object({ message: z.object({ id }) })),
    }),
  ),
  historyId: id,
  nextPageToken: id.optional(),
});
const gmailRoles: Record<string, string> = {
  INBOX: 'inbox',
  SENT: 'sent',
  TRASH: 'trash',
  SPAM: 'junk',
  STARRED: 'starred',
  IMPORTANT: 'important',
};

function gmail(token: string, transport: typeof fetch): NativeProvider {
  const request = makeRequest('gmail', token, transport);
  const profile = async () =>
    gmailProfile.parse(await (await request('profile')).json());
  const json = (body: unknown) => ({
    method: 'POST',
    body: JSON.stringify(body),
    contentType: 'application/json',
  });
  const get = async (messageId: string): Promise<NativeChange> => {
    try {
      const details = gmailMeta.parse(
        await (
          await request(
            `messages/${segments(messageId)}?format=metadata&fields=id,labelIds,internalDate,sizeEstimate`,
          )
        ).json(),
      );
      const labels = details.labelIds;
      const archived = !labels.some((label) =>
        ['INBOX', 'TRASH', 'SPAM', 'DRAFT', 'SENT'].includes(label),
      );
      return {
        id: messageId,
        destinations: labels.includes('DRAFT')
          ? []
          : [...labels, ...(archived ? [gmailArchive] : [])],
        removed: false,
        flags: labels.includes('UNREAD') ? [] : ['\\Seen'],
        receivedAt: new Date(details.internalDate),
        size: details.sizeEstimate,
      };
    } catch (error) {
      if (error instanceof ProviderFailure && error.status === 404)
        return {
          id: messageId,
          destinations: [],
          removed: true,
          flags: [],
          receivedAt: new Date(0),
        };
      throw error;
    }
  };
  return {
    async identity() {
      return (await profile()).emailAddress.toLowerCase();
    },
    async catalog() {
      const { labels } = gmailLabels.parse(
        await (await request('labels')).json(),
      );
      const folders = labels
        .filter(
          (label) =>
            label.type === 'user' || Object.hasOwn(gmailRoles, label.id),
        )
        .map((label) => ({
          key: label.id,
          name:
            label.type === 'user'
              ? label.name
              : label.id[0]!.toUpperCase() + label.id.slice(1).toLowerCase(),
          role: gmailRoles[label.id] ?? null,
        }));
      return {
        folders: [
          ...folders,
          { key: gmailArchive, name: 'Archive', role: 'archive' },
        ],
        collections: ['gmail'],
        wholeMailbox: true,
      };
    },
    async changes(_collection, cursor) {
      let ids: string[];
      let token: string | null;
      let anchor: string | undefined;
      let more: boolean;
      if (cursor.epoch) {
        anchor = cursor.anchor ?? (await profile()).historyId;
        const uri = new URLSearchParams({
          maxResults: '35',
          includeSpamTrash: 'true',
        });
        if (cursor.token) uri.set('pageToken', cursor.token);
        const page = gmailList.parse(
          await (await request('messages?' + uri)).json(),
        );
        ids = page.messages.map((item) => item.id);
        more = Boolean(page.nextPageToken);
        token = page.nextPageToken ?? anchor;
      } else {
        if (!cursor.token)
          throw new Error('Initial Gmail synchronization needs an epoch');
        const uri = new URLSearchParams({
          startHistoryId: cursor.anchor ?? cursor.token,
          maxResults: '30',
        });
        if (cursor.anchor) uri.set('pageToken', cursor.token);
        const page = gmailHistory.parse(
          await (await request('history?' + uri)).json(),
        );
        ids = page.history.flatMap((item) =>
          [
            ...item.messages,
            ...[
              ...item.messagesAdded,
              ...item.messagesDeleted,
              ...item.labelsAdded,
              ...item.labelsRemoved,
            ].map((event) => event.message),
          ].map((message) => message.id),
        );
        more = Boolean(page.nextPageToken);
        token = page.nextPageToken ?? page.historyId;
        anchor = more ? uri.get('startHistoryId')! : undefined;
      }
      const changes: NativeChange[] = [];
      const unique = [...new Set(ids)];
      for (let index = 0; index < unique.length; index += 6)
        changes.push(
          ...(await Promise.all(unique.slice(index, index + 6).map(get))),
        );
      return {
        changes,
        more,
        cursor: {
          token,
          anchor: more ? anchor : undefined,
          epoch: more ? cursor.epoch : undefined,
        },
      };
    },
    async mime(messageId) {
      const response = await request(
        `messages/${segments(messageId)}?format=raw&fields=raw`,
      );
      const data = await limitedContent(response, Math.ceil(maxMime * 1.38));
      return data
        ? Buffer.from(
            z.object({ raw: z.string() }).parse(JSON.parse(data.toString()))
              .raw,
            'base64url',
          )
        : null;
    },
    async archive(messageId) {
      await (
        await request(
          `messages/${segments(messageId)}/modify`,
          json({ removeLabelIds: ['INBOX'] }),
        )
      ).body?.cancel();
    },
    async send(message) {
      const raw = await makeMime(message, true);
      await (
        await request('messages/send', json({ raw: raw.toString('base64url') }))
      ).body?.cancel();
      return { raw: Buffer.alloc(0), partial: false };
    },
    async copySent() {
      /* Provider saves an accepted send in Sent. */
    },
  };
}

const graphFolder = z.object({
  id,
  displayName: z.string(),
  childFolderCount: z.number().default(0),
});
const next = z.string().url().max(16000);
const graphFolders = z.object({
  value: z.array(graphFolder),
  '@odata.nextLink': next.optional(),
});
const graphItem = z.object({
  id,
  isRead: z.boolean().optional(),
  receivedDateTime: z.string().optional(),
  '@removed': z.object({ reason: z.string().optional() }).optional(),
});
const graphChanges = z.object({
  value: z.array(graphItem),
  '@odata.nextLink': next.optional(),
  '@odata.deltaLink': next.optional(),
});

function graph(token: string, transport: typeof fetch): NativeProvider {
  const request = makeRequest('microsoft', token, transport);
  const json = (body: unknown) => ({
    method: 'POST',
    body: JSON.stringify(body),
    contentType: 'application/json',
  });
  const roles = {
    inbox: 'inbox',
    sentitems: 'sent',
    archive: 'archive',
    deleteditems: 'trash',
    junkemail: 'junk',
    drafts: 'drafts',
  };
  return {
    async identity() {
      const profile = z
        .object({
          mail: z.email().nullish(),
          userPrincipalName: z.email().optional(),
        })
        .parse(
          await (
            await request('/v1.0/me?%24select=mail,userPrincipalName')
          ).json(),
        );
      const address = profile.mail ?? profile.userPrincipalName;
      if (!address)
        throw new Error('Provider account does not expose a mailbox address');
      return address.toLowerCase();
    },
    async catalog() {
      const standard = await Promise.all(
        Object.entries(roles).map(async ([key, role]) => {
          try {
            return {
              ...graphFolder.parse(
                await (
                  await request(
                    `mailFolders/${key}?%24select=id,displayName,childFolderCount`,
                  )
                ).json(),
              ),
              role,
            };
          } catch (error) {
            if (
              error instanceof ProviderFailure &&
              error.status === 404 &&
              key !== 'inbox'
            )
              return null;
            throw error;
          }
        }),
      );
      const known = new Map(
        standard.flatMap((item) =>
          item ? [[item.id, item.role] as const] : [],
        ),
      );
      const found = new Map<string, ProviderFolder>();
      const paths = [
        'mailFolders?%24top=80&%24select=id,displayName,childFolderCount',
      ];
      for (let calls = 0; paths.length; calls++) {
        if (calls > 300)
          throw new Error('Mailbox folder enumeration exceeded the limit');
        const page = graphFolders.parse(
          await (await request(paths.shift()!)).json(),
        );
        for (const folder of page.value) {
          if (found.has(folder.id)) continue;
          const role = known.get(folder.id) ?? null;
          found.set(folder.id, {
            key: folder.id,
            name: folder.displayName,
            role,
          });
          if (folder.childFolderCount > 0)
            paths.push(
              `mailFolders/${segments(folder.id)}/childFolders?%24top=80&%24select=id,displayName,childFolderCount`,
            );
        }
        if (page['@odata.nextLink']) paths.push(page['@odata.nextLink']);
      }
      for (const item of standard)
        if (item && !found.has(item.id))
          found.set(item.id, {
            key: item.id,
            name: item.displayName,
            role: item.role,
          });
      const folders = [...found.values()].filter(
        (folder) => folder.role !== 'drafts',
      );
      return {
        folders,
        collections: folders.map((folder) => folder.key),
        wholeMailbox: false,
      };
    },
    async changes(collection, cursor) {
      const path =
        cursor.token ??
        `mailFolders/${segments(collection)}/messages/delta?%24select=id,isRead,receivedDateTime&%24top=40`;
      const response = graphChanges.parse(await (await request(path)).json());
      const token = response['@odata.nextLink'] ?? response['@odata.deltaLink'];
      if (!token)
        throw new Error('Provider did not supply a synchronization checkpoint');
      const more = Boolean(response['@odata.nextLink']);
      return {
        more,
        cursor: { token, epoch: more ? cursor.epoch : undefined },
        changes: response.value.map((item) => ({
          id: item.id,
          destinations: item['@removed'] ? [] : [collection],
          removed: Boolean(item['@removed']),
          flags: item.isRead === false ? [] : ['\\Seen'],
          receivedAt: new Date(item.receivedDateTime ?? 0),
        })),
      };
    },
    async mime(messageId) {
      return limitedContent(
        await request(`messages/${segments(messageId)}/$value`),
        maxMime,
      );
    },
    async archive(messageId) {
      await (
        await request(
          `messages/${segments(messageId)}/move`,
          json({ destinationId: 'archive' }),
        )
      ).body?.cancel();
    },
    async send(message) {
      const raw = await makeMime(message, true);
      const encoded = raw.toString('base64');
      // The MIME endpoint is limited to a single request; large-file upload is a separate Graph workflow.
      if (encoded.length >= 4 * 1024 * 1024) throw new ProviderFailure(413);
      await (
        await request('sendMail', {
          method: 'POST',
          contentType: 'text/plain',
          body: encoded,
        })
      ).body?.cancel();
      return { raw: Buffer.alloc(0), partial: false };
    },
    async copySent() {
      /* Provider saves an accepted send in Sent. */
    },
  };
}
export function nativeProvider(
  provider: OAuthProvider,
  accessToken: string,
  transport = fetch,
): NativeProvider {
  return provider === 'gmail'
    ? gmail(accessToken, transport)
    : graph(accessToken, transport);
}
