# Security review

## Checked for Phase 5

- Quill sessions use an HTTP-only cookie, Secure in production, with server-side expiration and revocation on logout. State-changing browser requests check their origin.
- Gmail and Outlook use OAuth with PKCE, single-use state bound to the signed-in Quill session, a ten-minute authorization window, and exact callback URLs. Provider requests use fixed HTTPS origins, reject redirects, and bound MIME downloads.
- The API and worker share the credential encryption key. Provider and push tokens use AES-256-GCM with associated data bound to the mailbox or device. The worker serializes refreshes for the same mailbox.
- Mailbox reads and mutations are scoped to the signed-in owner. Device registration is owner-scoped and idempotent. Tests exercise cross-account isolation.
- HTML mail is sanitized, remote images are blocked by default, and the outer app restricts framing and referrers.
- A Redis-backed rate limiter covers the API and sets lower limits for expensive routes. Streams have a per-account concurrency cap. Application logs omit provider response bodies, tokens, and email content.
- The send worker uses a durable claim. Gmail and Graph save their own Sent copies. Ambiguous submissions require the user to check Sent.
- Private AI is opt-in. See the README for the data sent to OpenAI.

## Production review before public mailbox onboarding

- Review reverse proxy logging and retention for OAuth callback query parameters. They contain short-lived authorization codes, so redact query strings where possible.
- Confirm Google consent-screen status and restricted-scope verification. Confirm Microsoft publisher and tenant consent policies.
- Exercise consent, refresh token rotation, revocation, mail moves, attachments, and Bcc on real test accounts with both providers.
- Test restoration from encrypted backups and rehearse provider revocation and key rotation.
- Test throttling and long backfills against representative large accounts. Review dependencies and Railway settings before widening access.
- Review APNs permissions, notification payloads, and device revocation before enabling a push sender.

For a security issue, use GitHub's private vulnerability reporting when enabled. Keep credentials and mailbox contents out of public issues.
