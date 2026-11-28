import type { MailboxConnection } from '@quill/shared';
import { ImapFlow } from 'imapflow';
import type { FetchMessageObject } from 'imapflow';
import { makeMime, smtpTransport } from './outbound.ts';
import { resolveEndpoint } from './endpoints.ts';
import type {
  EmailProvider,
  MailboxReader,
  MessageSource,
  RemoteMessageState,
} from './provider.ts';

const maximumSourceBytes = 8 * 1024 * 1024;

function mapSource(message: FetchMessageObject): MessageSource {
  const envelope = message.envelope;
  const from = envelope?.from?.[0];
  const address = from?.address ?? '';
  const sender = from?.name ? `${from.name} <${address}>` : address;
  const receivedAt = new Date(message.internalDate ?? envelope?.date ?? 0);
  return {
    uid: message.uid,
    source: message.source ?? null,
    receivedAt: Number.isFinite(receivedAt.getTime())
      ? receivedAt
      : new Date(0),
    fallback: {
      sender,
      subject: envelope?.subject ?? '',
      messageId: envelope?.messageId,
      recipients: [...(envelope?.to ?? []), ...(envelope?.cc ?? [])].flatMap(
        (person) => (person.address ? [person.address] : []),
      ),
    },
  };
}

class ImapReader implements MailboxReader {
  private readonly client: ImapFlow;

  constructor(client: ImapFlow) {
    this.client = client;
  }

  async listFolders() {
    const list = await this.client.list();
    return list
      .filter(
        (folder) =>
          !folder.flags.has('\\Noselect') && !folder.flags.has('\\NonExistent'),
      )
      .map((folder) => ({
        key: folder.path,
        name: folder.path === 'INBOX' ? 'Inbox' : folder.path,
        role:
          folder.path.toUpperCase() === 'INBOX'
            ? 'inbox'
            : (folder.specialUse?.replace(/^\\/, '').toLowerCase() ?? null),
      }));
  }

  async openFolder(key: string) {
    const mailbox = await this.client.mailboxOpen(key, { readOnly: true });
    return {
      uidValidity: mailbox.uidValidity,
      highestModSeq: mailbox.highestModseq ?? null,
    };
  }

  async listUids() {
    if (this.client.mailbox && this.client.mailbox.exists === 0) return [];
    const uids = await this.client.search({ all: true }, { uid: true });
    if (!uids) throw new Error('Could not enumerate messages');
    return uids;
  }

  async fetchState(uids: number[]) {
    const data = await this.client.fetchAll(
      uids,
      { uid: true, flags: true, size: true },
      { uid: true },
    );
    return data.map((item) => ({
      uid: item.uid,
      size: item.size ?? Infinity,
      flags: [...(item.flags ?? [])].sort(),
    }));
  }

  async fetchSources(batch: RemoteMessageState[]) {
    const small = batch
      .filter((item) => item.size <= maximumSourceBytes)
      .map((item) => item.uid);
    const large = batch
      .filter((item) => item.size > maximumSourceBytes)
      .map((item) => item.uid);
    const messages: MessageSource[] = [];
    if (small.length) {
      const data = await this.client.fetchAll(
        small,
        { uid: true, source: true, envelope: true, internalDate: true },
        { uid: true },
      );
      messages.push(...data.map(mapSource));
    }
    if (large.length) {
      const data = await this.client.fetchAll(
        large,
        { uid: true, envelope: true, internalDate: true },
        { uid: true },
      );
      messages.push(...data.map(mapSource));
    }
    return messages;
  }

  async moveToArchive(key: string, validity: bigint, uids: number[]) {
    const list = await this.listFolders();
    const archive =
      list.find((folder) => folder.role === 'archive') ??
      list.find((folder) => folder.key.toLowerCase() === 'archive');
    if (!archive) {
      try {
        await this.client.mailboxCreate('Archive');
      } catch (error) {
        if (
          !(await this.listFolders()).some(
            (folder) => folder.key.toLowerCase() === 'archive',
          )
        )
          throw error;
      }
    }
    const mailbox = await this.client.mailboxOpen(key);
    if (mailbox.uidValidity !== validity)
      throw new Error('Folder sync needs to refresh');
    const result = await this.client.messageMove(
      uids,
      archive?.key ?? 'Archive',
      { uid: true },
    );
    if (!result) throw new Error('Archiving failed');
  }

  async appendSent(raw: Buffer, messageId: string) {
    const list = await this.listFolders();
    const sent =
      list.find((folder) => folder.role === 'sent') ??
      list.find((folder) => folder.key.toLowerCase() === 'sent');
    const key = sent?.key ?? 'Sent';
    if (!sent) {
      try {
        await this.client.mailboxCreate(key);
      } catch (error) {
        if (!(await this.listFolders()).some((folder) => folder.key === key))
          throw error;
      }
    }
    await this.openFolder(key);
    const matches = await this.client.search(
      { header: { 'message-id': messageId } },
      { uid: true },
    );
    if (!matches || !matches.length) {
      const result = await this.client.append(key, raw, ['\\Seen']);
      if (!result) throw new Error('Could not copy message to Sent');
    }
  }

  async watchInbox(onChange: () => void) {
    if (!this.client.capabilities.has('IDLE')) return;
    await this.openFolder('INBOX');
    const events = ['exists', 'expunge', 'flags'] as const;
    this.client.on('exists', onChange);
    this.client.on('expunge', onChange);
    this.client.on('flags', onChange);
    // Reconcile mail that arrived between the initial scan and this subscription.
    onChange();
    try {
      while (this.client.usable) {
        if (!(await this.client.idle())) break;
      }
    } finally {
      for (const event of events) this.client.off(event, onChange);
    }
  }

  close() {
    this.client.close();
  }
}

export function imapProvider(
  connection: MailboxConnection,
  allowLocal: boolean,
): EmailProvider {
  const auth = { user: connection.username, pass: connection.password };

  async function openReader() {
    const imap = await resolveEndpoint(connection.imap, 'imap', allowLocal);
    const client = new ImapFlow({
      host: imap.address,
      servername: imap.servername,
      port: imap.port,
      secure: imap.security === 'tls',
      doSTARTTLS: imap.security === 'starttls',
      tls: { rejectUnauthorized: true },
      auth,
      logger: false,
      disableAutoIdle: true,
      maxIdleTime: 4 * 60 * 1000,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 5 * 60 * 1000,
      maxLineLength: 12 * 1024 * 1024,
      maxLiteralSize: maximumSourceBytes + 1024,
      maxResponseSize: 16 * 1024 * 1024,
    });
    client.on('error', () => {
      // Command promises report connection failures without logging provider responses.
    });
    const connectTimer = setTimeout(() => client.close(), 15_000);
    try {
      await client.connect();
    } catch (error) {
      client.close();
      throw error;
    } finally {
      clearTimeout(connectTimer);
    }
    return new ImapReader(client);
  }

  return {
    openReader,
    async send(message) {
      const raw = await makeMime(message);
      const transport = await smtpTransport(connection, allowLocal);
      try {
        const sent = await transport.sendMail({
          envelope: {
            from: message.from,
            to: [...new Set([...message.to, ...message.cc, ...message.bcc])],
          },
          raw,
        });
        return {
          raw,
          partial: Array.isArray(sent.rejected) && sent.rejected.length > 0,
        };
      } finally {
        transport.close();
      }
    },
    async copySent(raw, messageId) {
      // Gmail's SMTP service saves its own Sent copy.
      if (connection.smtp.host === 'smtp.gmail.com') return;
      const reader = await openReader();
      try {
        await reader.appendSent(raw, messageId);
      } finally {
        reader.close();
      }
    },
    async verify() {
      const reader = await openReader();
      reader.close();
      const transport = await smtpTransport(connection, allowLocal);
      try {
        await transport.verify();
      } finally {
        transport.close();
      }
    },
  };
}
