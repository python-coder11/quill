'use client';

import {
  connectMailboxSchema,
  discoveryResultSchema,
  mailboxSchema,
  oauthOptionsSchema,
  oauthStartSchema,
} from '@quill/shared';
import type { Endpoint, Mailbox, OAuthProvider } from '@quill/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownToLine, MailPlus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { jsonRequest, mailRequest } from './api';

const defaultImap: Endpoint = { host: '', port: 993, security: 'tls' };
const defaultSmtp: Endpoint = { host: '', port: 587, security: 'starttls' };

function ServerFields({
  name,
  value,
  change,
}: {
  name: string;
  value: Endpoint;
  change: (endpoint: Endpoint) => void;
}) {
  return (
    <fieldset className="server-fields">
      <legend>{name}</legend>
      <label>
        Host
        <input
          value={value.host}
          onChange={(event) => change({ ...value, host: event.target.value })}
          autoCapitalize="none"
          required
        />
      </label>
      <label>
        Port
        <input
          type="number"
          min="1"
          max="65535"
          value={value.port || ''}
          onChange={(event) =>
            change({ ...value, port: Number(event.target.value) })
          }
          required
        />
      </label>
      <label>
        Security
        <select
          value={value.security}
          onChange={(event) =>
            change({
              ...value,
              security: event.target.value as Endpoint['security'],
            })
          }
        >
          <option value="tls">TLS</option>
          <option value="starttls">STARTTLS</option>
          <option value="none">None (local test only)</option>
        </select>
      </label>
    </fieldset>
  );
}

export function ConnectDialog({
  close,
  connected,
}: {
  close: () => void;
  connected: (mailbox: Mailbox) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [imap, setImap] = useState(defaultImap);
  const [smtp, setSmtp] = useState(defaultSmtp);
  const [loading, setLoading] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const discoveryRequest = useRef(0);
  const oauth = useQuery({
    queryKey: ['oauth-options'],
    queryFn: ({ signal }) =>
      mailRequest('/oauth/options', oauthOptionsSchema, { signal }),
    staleTime: 60_000,
  });

  async function startOAuth(provider: OAuthProvider) {
    setLoading(true);
    setError('');
    try {
      const response = await mailRequest(
        `/oauth/${provider}/start`,
        oauthStartSchema,
        { method: 'POST' },
      );
      const url = new URL(response.url);
      const host =
        provider === 'gmail'
          ? 'accounts.google.com'
          : 'login.microsoftonline.com';
      if (url.hostname !== host)
        throw new Error('Mailbox authorization could not start.');
      window.location.assign(url.href);
    } catch (problem) {
      setError(
        problem instanceof Error
          ? problem.message
          : 'Mailbox authorization could not start.',
      );
      setLoading(false);
    }
  }

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  async function discover() {
    const address = connectMailboxSchema.shape.email.safeParse(email);
    if (!address.success) {
      setError('Enter a valid mailbox email address.');
      return;
    }
    const attempt = ++discoveryRequest.current;
    setDiscovering(true);
    setError('');
    setNotice('');
    try {
      const result = await mailRequest(
        `/discover?email=${encodeURIComponent(address.data)}`,
        discoveryResultSchema,
      );
      if (discoveryRequest.current !== attempt) return;
      if (!result) {
        setNotice('Enter the IMAP and SMTP settings from your mail provider.');
        return;
      }
      setImap(result.imap);
      setSmtp(result.smtp);
      setUsername((current) => current || address.data);
      setNotice(
        result.appPasswordRecommended
          ? `${result.providerName} settings found. Use an app password if your provider requires one.`
          : `${result.providerName} settings found. Your provider must allow password-based IMAP and SMTP.`,
      );
    } catch {
      if (discoveryRequest.current === attempt)
        setError(
          'Settings lookup failed. You can enter the server details manually.',
        );
    } finally {
      if (discoveryRequest.current === attempt) setDiscovering(false);
    }
  }

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const parsed = connectMailboxSchema.safeParse({
      email,
      username: username || email.trim(),
      password: data.get('password'),
      smtpUsername: String(data.get('smtp-username') ?? '').trim() || undefined,
      smtpPassword: String(data.get('smtp-password') ?? '') || undefined,
      imap,
      smtp,
    });
    if (!parsed.success) {
      setError('Check the mailbox address, credentials, and server settings.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const mailbox = await mailRequest(
        '/accounts/connect',
        mailboxSchema,
        jsonRequest('POST', parsed.data),
      );
      connected(mailbox);
    } catch (problem) {
      setError(
        problem instanceof Error
          ? problem.message
          : 'The mailbox could not be connected.',
      );
      setLoading(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="mail-dialog"
      aria-labelledby="connect-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!loading) close();
      }}
    >
      <header className="dialog-header">
        <span className="dialog-icon">
          <MailPlus size={21} />
        </span>
        <div>
          <h2 id="connect-title">Connect a mailbox</h2>
          <p>Choose a provider or use IMAP and SMTP.</p>
        </div>
        <button
          className="icon-button"
          type="button"
          aria-label="Close"
          disabled={loading}
          onClick={close}
        >
          <X size={19} />
        </button>
      </header>
      {(oauth.data?.gmail || oauth.data?.microsoft) && (
        <div className="connect-providers">
          {oauth.data.gmail && (
            <button
              type="button"
              className="secondary-button"
              disabled={loading}
              onClick={() => void startOAuth('gmail')}
            >
              Continue with Gmail
            </button>
          )}
          {oauth.data.microsoft && (
            <button
              type="button"
              className="secondary-button"
              disabled={loading}
              onClick={() => void startOAuth('microsoft')}
            >
              Continue with Outlook
            </button>
          )}
        </div>
      )}
      <form className="dialog-form" onSubmit={(event) => void connect(event)}>
        <fieldset className="connection-fields" disabled={loading}>
          <div className="discovery-field">
            <label htmlFor="mailbox-email">Mailbox email</label>
            <div className="lookup-row">
              <input
                type="email"
                id="mailbox-email"
                name="mailbox-email"
                autoComplete="off"
                value={email}
                placeholder="you@example.com"
                onChange={(event) => {
                  discoveryRequest.current++;
                  setDiscovering(false);
                  setEmail(event.target.value);
                  setNotice('');
                }}
                required
              />
              <button
                className="secondary-button"
                type="button"
                onClick={() => void discover()}
                disabled={discovering}
              >
                <ArrowDownToLine size={15} />{' '}
                {discovering ? 'Looking up…' : 'Find settings'}
              </button>
            </div>
          </div>
          {notice && (
            <p className="form-hint" role="status">
              {notice}
            </p>
          )}
          <div className="identity-fields">
            <label>
              Username
              <input
                name="mailbox-username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="Defaults to mailbox email"
                autoComplete="off"
              />
            </label>
            <label>
              Password or app password
              <input
                name="password"
                type="password"
                autoComplete="off"
                required
              />
            </label>
          </div>
          <ServerFields name="IMAP" value={imap} change={setImap} />
          <ServerFields name="SMTP" value={smtp} change={setSmtp} />
          <details className="smtp-credentials">
            <summary>Separate SMTP credentials</summary>
            <div className="identity-fields">
              <label>
                SMTP username
                <input name="smtp-username" autoComplete="off" />
              </label>
              <label>
                SMTP password
                <input
                  name="smtp-password"
                  type="password"
                  autoComplete="off"
                />
              </label>
            </div>
          </details>
        </fieldset>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-actions">
          <button
            className="secondary-button"
            type="button"
            disabled={loading}
            onClick={close}
          >
            Cancel
          </button>
          <button
            className="action-button"
            type="submit"
            disabled={loading || discovering}
          >
            {loading ? 'Verifying connection…' : 'Connect mailbox'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
