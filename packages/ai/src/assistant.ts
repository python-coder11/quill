export const dayMs = 86_400_000;

export function deadline(text: string, receivedAt: Date) {
  const lower = text.toLowerCase();
  const ymd = lower.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (ymd) {
    const parsed = new Date(ymd[0]);
    if (Number.isFinite(+parsed) && parsed.toISOString().startsWith(ymd[0]))
      return ymd[0];
  }
  const months = [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ];
  const named = lower.match(
    new RegExp(`\\b(${months.join('|')}) (\\d{1,2})(?:,? (20\\d{2}))?\\b`),
  );
  const date = new Date(receivedAt);
  date.setUTCHours(0, 0, 0, 0);
  if (named) {
    const month = months.indexOf(named[1]!);
    const day = Number(named[2]);
    const year = Number(named[3] ?? date.getUTCFullYear());
    const result = new Date(Date.UTC(year, month, day));
    if (result.getUTCMonth() !== month) return null;
    if (!named[3] && +result < +date - dayMs * 180)
      result.setUTCFullYear(year + 1);
    return result.toISOString().slice(0, 10);
  }
  if (/\btomorrow\b/.test(lower)) date.setUTCDate(date.getUTCDate() + 1);
  else if (!/\btoday\b/.test(lower)) {
    const weekdays = [
      'sunday',
      'monday',
      'tuesday',
      'wednesday',
      'thursday',
      'friday',
      'saturday',
    ];
    const weekday = lower.match(
      new RegExp(
        `\\b(?:by|before|on|due|next) (?:next )?(${weekdays.join('|')})\\b`,
      ),
    );
    if (!weekday) return null;
    const distance = (weekdays.indexOf(weekday[1]!) - date.getUTCDay() + 7) % 7;
    date.setUTCDate(
      date.getUTCDate() + (distance || (/\bnext\b/.test(weekday[0]) ? 7 : 0)),
    );
  }
  return date.toISOString().slice(0, 10);
}

export function loopCandidates(body: string, own: boolean, receivedAt: Date) {
  const first =
    body.split(/\n\s*(?:>|On .+ wrote:|-----Original Message-----)/i)[0] ?? '';
  const lines = first.match(/[^.!?\n]+[.!?]?(?=\s|$)/g) ?? [];
  const results = new Map<
    'promised' | 'waiting' | 'question' | 'deadline',
    { text: string; due: string | null }
  >();
  for (const line of lines.slice(0, 25)) {
    const text = line.trim().slice(0, 300);
    if (text.length < 12) continue;
    const due = deadline(text, receivedAt);
    if (
      /\b(?:i|we)(?:['’]ll| will| promise to| am going to)\b/i.test(text) &&
      !/\b(?:might|if you (?:want|like))\b/i.test(text)
    ) {
      const kind = own ? 'promised' : 'waiting';
      if (!results.has(kind)) results.set(kind, { text, due });
    } else if (
      /\?$/.test(text) &&
      /\b(?:could|can|would|will|when|where|how|what|who|do|does|is|are|did)\b/i.test(
        text,
      )
    ) {
      if (!results.has('question')) results.set('question', { text, due });
    }
    if (
      due &&
      /\b(?:due|deadline|by|before|walkthrough|scheduled|appointment|meeting|confirm)\b/i.test(
        text,
      ) &&
      !results.has('deadline')
    ) {
      results.set('deadline', { text, due });
    }
  }
  return [...results].map(([kind, value]) => ({ kind, ...value }));
}

export function bundleFor(
  subject: string,
  preview: string,
  folders: string[],
  listed: boolean,
) {
  const text = subject + ' ' + preview;
  if (
    /apartment|walkthrough|\blease\b|mover|meter readings|elevator booking/i.test(
      text,
    )
  )
    return {
      title: 'Apartment move',
      noise: false,
      reason: 'Move, lease, or building logistics in this conversation.',
    };
  if (/studio launch|launch brief|rollout|press list/i.test(text))
    return {
      title: 'Studio launch',
      noise: false,
      reason: 'Launch, rollout, or press coordination in this conversation.',
    };
  if (/\btax (?:return|invoice|statement|year|filing)\b/i.test(text))
    return {
      title: 'Taxes',
      noise: false,
      reason: 'Tax documents or filing language in this conversation.',
    };
  const named = subject.match(/^([^/|:]{4,42})\s+[/|]\s+\S/);
  if (named)
    return {
      title: named[1]!.trim(),
      noise: false,
      reason: 'The subject uses a shared project prefix.',
    };
  if (
    folders.includes('receipts') ||
    /\breceipt\b|your order |payment record/i.test(text)
  )
    return {
      title: 'Receipts',
      noise: true,
      reason: 'An order confirmation, payment record, or Receipts folder.',
    };
  if (
    folders.includes('newsletters') ||
    listed ||
    /\bnewsletter\b|\bissue \d+\b|in this edition/i.test(text)
  )
    return {
      title: 'Newsletters',
      noise: true,
      reason:
        'Subscription metadata, newsletter wording, or Newsletters folder.',
    };
  if (/\b(?:promotion|sale ends|discount code)\b/i.test(text))
    return {
      title: 'Promotions',
      noise: true,
      reason: 'Offer or discount language in this conversation.',
    };
  if (/\b(?:automated|notification|no-reply|weekly digest)\b/i.test(text))
    return {
      title: 'Notifications',
      noise: true,
      reason: 'Automated update or digest wording.',
    };
  return null;
}

export function senderRisk(subject: string, preview: string) {
  const joined = subject + ' ' + preview;
  const identity =
    /verif(?:y|ication)|password|sign in|identity|login|payment|gift card/i.test(
      joined,
    );
  const urgency =
    /urgent|suspend|immediately|expires?|final warning|locked/i.test(joined);
  return identity && urgency
    ? {
        risk: 'high' as const,
        reason:
          'Urgency combined with a request involving identity, sign-in, or payment.',
      }
    : {
        risk: 'review' as const,
        reason: 'No prior correspondence or allow decision for this sender.',
      };
}

export function snoozeReady(
  condition: string,
  wakeAt: number,
  now: number,
  hasReply: boolean,
  desktop = false,
) {
  if (condition === 'desktop') return desktop || now >= wakeAt;
  if (condition === 'after-reply' || condition === 'no-reply')
    return hasReply || now >= wakeAt;
  return now >= wakeAt;
}

export interface GuardInput {
  text: string;
  to: string[];
  cc: string[];
  bcc: string[];
  mode: string;
  files: number;
  sourceText?: string;
  expected?: string[];
  hour?: number;
}

export function regretIssues(input: GuardInput) {
  const issues: {
    kind: 'attachment' | 'recipient' | 'question' | 'tone' | 'overnight';
    text: string;
    rewrite?: string;
  }[] = [];
  const text =
    input.text.split(
      /\n(?:-- |-----Original Message-----|Forwarded message|>)/i,
    )[0] ?? '';
  if (
    !input.files &&
    /\b(?:i(?:'|’)ve attached|i (?:have )?attached|please find attached|see (?:the )?attach(?:ed|ment)|attached (?:is|are|you.ll find))\b/i.test(
      text,
    )
  )
    issues.push({
      kind: 'attachment',
      text: 'Your message mentions an attachment, and this draft has no attached files.',
    });
  const recipients = [...input.to, ...input.cc, ...input.bcc];
  const changedRecipient =
    input.mode === 'reply' &&
    input.expected?.length &&
    recipients.some((address) => !input.expected?.includes(address));
  if (
    (input.mode === 'reply-all' && recipients.length > 1) ||
    changedRecipient ||
    input.bcc.length
  )
    issues.push({
      kind: 'recipient',
      text: input.bcc.length
        ? 'This draft includes hidden Bcc recipients. Check the address list.'
        : 'Check that everyone listed should receive this reply.',
    });
  const question = input.sourceText
    ?.match(/[^.!?\n]{12,200}\?/g)
    ?.at(-1)
    ?.trim();
  if ((input.mode === 'reply' || input.mode === 'reply-all') && question) {
    const terms =
      question
        .toLowerCase()
        .match(/\b[a-z]{5,}\b/g)
        ?.filter(
          (word) =>
            !/^(could|would|should|please|there|which|about|think)$/.test(word),
        ) ?? [];
    const answer =
      /\b(?:yes|no|sure|absolutely|unfortunately|works for me)\b/i.test(text);
    if (
      terms.length &&
      !answer &&
      !terms.some((word) => text.toLowerCase().includes(word))
    )
      issues.push({
        kind: 'question',
        text: `Check whether your reply addresses this question: “${question}”`,
      });
  }
  const heated =
    /\b(?:this is ridiculous|you always|you never|unacceptable|incompetent|your fault|i.m furious|what the hell)\b/i;
  if (heated.test(text)) {
    const rewrite = input.text
      .replace(
        /this is ridiculous|this is unacceptable|i[’']m furious/gi,
        'I’m concerned about this',
      )
      .replace(/\byou always\b/gi, 'It often seems that you')
      .replace(/\byou never\b/gi, 'I have not seen you')
      .replace(/\byour fault\b/gi, 'something we can address')
      .replace(/\bincompetent\b/gi, 'having difficulty with this');
    issues.push({
      kind: 'tone',
      text: 'Some wording may land more sharply than you intend.',
      ...(rewrite !== input.text && rewrite.length <= 6000 ? { rewrite } : {}),
    });
    if (input.hour !== undefined && input.hour < 6)
      issues.push({
        kind: 'overnight',
        text: 'It’s late and this draft may read sharply. Consider scheduling it for 9 AM.',
      });
  }
  return issues;
}
