'use client';

import { accountSchema, credentialsSchema } from '@quill/shared';
import type { Account } from '@quill/shared';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { MailboxApp } from '../mail/inbox';

type Mode = 'signup' | 'login';

const statusMessages: Record<number, string> = {
  400: 'Enter a valid email and a password of 12 to 128 characters.',
  401: 'Email or password is incorrect.',
  409: 'An account already exists with this email. You can sign in instead.',
  429: 'Too many attempts. Try again in a minute.',
};

async function readAccount(response: Response) {
  return accountSchema.parse(await response.json());
}

export default function Home() {
  const [mode, setMode] = useState<Mode>('signup');
  const [account, setAccount] = useState<Account | null>(null);
  const [checking, setChecking] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);
  const signingUp = mode === 'signup';

  useEffect(() => {
    const controller = new AbortController();
    async function checkSession() {
      try {
        const response = await fetch('/api/auth/session', {
          signal: controller.signal,
          cache: 'no-store',
        });
        if (response.ok) {
          const active = await readAccount(response);
          if (!controller.signal.aborted) setAccount(active);
        } else if (response.status !== 401) {
          throw new Error('Session request failed');
        }
      } catch {
        if (!controller.signal.aborted)
          setError('Quill could not check your session. Try signing in.');
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    }

    void checkSession();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (moveFocus.current) {
      heading.current?.focus();
      moveFocus.current = false;
    }
  }, [account, mode]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const credentials = credentialsSchema.safeParse({
      email: form.get('email'),
      password: form.get('password'),
    });
    if (!credentials.success) {
      setError(statusMessages[400] ?? '');
      return;
    }
    setError('');
    setWorking(true);
    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials.data),
      });
      if (!response.ok) {
        setError(
          statusMessages[response.status] ??
            'Quill could not complete the request. Try again.',
        );
        return;
      }
      const active = await readAccount(response);
      setAccount(active);
    } catch {
      setError('Quill could not complete the request. Try again.');
    } finally {
      setWorking(false);
    }
  }

  async function signOut() {
    setError('');
    setWorking(true);
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error('Sign-out failed');
      moveFocus.current = true;
      setAccount(null);
      setMode('login');
    } catch {
      setError('Quill could not sign you out. Try again.');
    } finally {
      setWorking(false);
    }
  }

  if (account)
    return (
      <>
        <MailboxApp
          account={account}
          signOut={() => void signOut()}
          signingOut={working}
        />
        {error && (
          <p className="workspace-error" role="alert">
            {error}
          </p>
        )}
      </>
    );

  return (
    <main className="account-layout">
      <aside className="brand-panel">
        <div className="wordmark">
          <span className="brand-mark" aria-hidden="true" />
          Quill
        </div>
        <div className="brand-grid" aria-hidden="true">
          <div className="brand-orbit orbit-one" />
          <div className="brand-orbit orbit-two" />
          <div className="brand-orbit orbit-three" />
          <div className="brand-orbit orbit-four" />
          <div className="brand-glyph">
            <i />
            <i />
            <i />
          </div>
        </div>
      </aside>
      <section className="account-panel" aria-labelledby="account-heading">
        <div className="account-card">
          {checking ? (
            <h1 id="account-heading" role="status">
              Opening Quill…
            </h1>
          ) : (
            <>
              <h1 id="account-heading" ref={heading} tabIndex={-1}>
                {signingUp ? 'Create your account' : 'Welcome back'}
              </h1>
              <form onSubmit={(event) => void submit(event)}>
                <label htmlFor="email">Email address</label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  placeholder="you@example.com"
                  required
                />
                <label htmlFor="password">Password</label>
                <input
                  key={mode}
                  id="password"
                  name="password"
                  type="password"
                  autoComplete={signingUp ? 'new-password' : 'current-password'}
                  minLength={12}
                  maxLength={128}
                  aria-describedby={signingUp ? 'password-hint' : undefined}
                  required
                />
                {signingUp && (
                  <p className="hint" id="password-hint">
                    Use 12 or more characters.
                  </p>
                )}
                <button className="primary" type="submit" disabled={working}>
                  {working
                    ? 'Please wait…'
                    : signingUp
                      ? 'Create account'
                      : 'Sign in'}
                </button>
              </form>
              <p className="switch-mode">
                {signingUp ? 'Already have an account?' : 'New to Quill?'}{' '}
                <button
                  type="button"
                  disabled={working}
                  onClick={() => {
                    setError('');
                    moveFocus.current = true;
                    setMode(signingUp ? 'login' : 'signup');
                  }}
                >
                  {signingUp ? 'Sign in' : 'Create an account'}
                </button>
              </p>
            </>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
