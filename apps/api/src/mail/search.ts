import { and, eq, exists, gte, lt, sql } from 'drizzle-orm';
import type { Database } from '@quill/mail-store';
import {
  attachments,
  folderMessages,
  messages,
} from '@quill/mail-store/schema';
import { MailProblem } from './problem.js';

const operatorPattern =
  /(?:^|\s)(from|to|has|before|after|is):(?:"([^"]+)"|([^\s"]+))(?=\s|$)/gi;
export function parseSearch(input: string) {
  const filters: { key: string; value: string }[] = [];
  const terms = input
    .replace(
      operatorPattern,
      (match: string, key: string, quoted?: string, unquoted?: string) => {
        const value = (quoted ?? unquoted ?? '').trim();
        key = key.toLowerCase();
        if (
          (key === 'has' && value.toLowerCase() !== 'attachment') ||
          (key === 'is' && value.toLowerCase() !== 'unread')
        )
          return match;
        if (key === 'before' || key === 'after') {
          const date = new Date(`${value}T00:00:00.000Z`);
          if (
            !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
            !Number.isFinite(date.getTime()) ||
            !date.toISOString().startsWith(value)
          ) {
            throw new MailProblem(
              400,
              'Search dates must be valid dates in YYYY-MM-DD format.',
            );
          }
        }
        filters.push({ key, value });
        return ' ';
      },
    )
    .trim();
  return { terms, filters };
}

function escapedLike(value: string) {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`;
}

export function searchConditions(db: Database, input?: string) {
  if (!input) return [];
  const { terms, filters } = parseSearch(input);
  return [
    terms
      ? sql`${messages.search} @@ websearch_to_tsquery('simple', ${terms})`
      : undefined,
    ...filters.map(({ key, value }) => {
      switch (key) {
        case 'from':
          return sql`${messages.sender} ilike ${escapedLike(value)}`;
        case 'to':
          return sql`exists (select 1 from unnest(${messages.recipients}) recipient where recipient ilike ${escapedLike(value)})`;
        case 'has':
          return exists(
            db
              .select({ id: attachments.id })
              .from(attachments)
              .where(eq(attachments.messageId, messages.id)),
          );
        case 'is':
          return and(eq(folderMessages.seen, false));
        case 'after':
          return gte(messages.receivedAt, new Date(`${value}T00:00:00.000Z`));
        case 'before':
          return lt(messages.receivedAt, new Date(`${value}T00:00:00.000Z`));
      }
    }),
  ];
}
