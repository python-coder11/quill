import type { Endpoint } from '@quill/shared';

function settings(
  providerName: string,
  imapHost: string,
  smtpHost: string,
  smtpPort: 465 | 587,
  appPasswordRecommended: boolean,
) {
  const imap: Endpoint = { host: imapHost, port: 993, security: 'tls' };
  const smtp: Endpoint = {
    host: smtpHost,
    port: smtpPort,
    security: smtpPort === 465 ? 'tls' : 'starttls',
  };
  return { providerName, appPasswordRecommended, imap, smtp };
}

const gmail = settings('Gmail', 'imap.gmail.com', 'smtp.gmail.com', 465, true);
const outlook = settings(
  'Outlook',
  'outlook.office365.com',
  'smtp-mail.outlook.com',
  587,
  false,
);
const icloud = settings(
  'iCloud',
  'imap.mail.me.com',
  'smtp.mail.me.com',
  587,
  true,
);
const yahoo = settings(
  'Yahoo Mail',
  'imap.mail.yahoo.com',
  'smtp.mail.yahoo.com',
  465,
  true,
);
const fastmail = settings(
  'Fastmail',
  'imap.fastmail.com',
  'smtp.fastmail.com',
  465,
  true,
);
const commonDomains = new Map([
  ['gmail.com', gmail],
  ['googlemail.com', gmail],
  ['outlook.com', outlook],
  ['hotmail.com', outlook],
  ['live.com', outlook],
  ['msn.com', outlook],
  ['icloud.com', icloud],
  ['me.com', icloud],
  ['mac.com', icloud],
  ['yahoo.com', yahoo],
  ['ymail.com', yahoo],
  ['rocketmail.com', yahoo],
  ['fastmail.com', fastmail],
  ['fastmail.fm', fastmail],
]);

export function discoverSettings(email: string) {
  return (
    commonDomains.get(email.slice(email.lastIndexOf('@') + 1).toLowerCase()) ??
    null
  );
}
