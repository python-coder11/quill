# Quill for iPhone

Use **React Native with Expo** for the first TestFlight build. Both apps can share
the generated TypeScript HTTP client and transport types, while the iPhone app
gets a native stack, swipe actions, and system accessibility. Keep UI components
native and use the same API as the web app.

| Option              | Benefits                                                                                                                                                | Costs                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Expo + React Native | Shares the generated client, schema types, optimistic mutation patterns, and test tooling. EAS supports signed device builds and TestFlight.            | APNs experiments need a development build. MIME rendering, background refresh, and system mail integrations may need custom modules. |
| SwiftUI             | Direct access to WebKit, UserNotifications, Keychain, background tasks, and platform accessibility. Apple’s OpenAPI Generator can consume the contract. | A second language and build pipeline, with extra maintenance for query caching, validation, and UI behavior.                         |

## Existing contract

- The live OpenAPI 3.1 document is available at `/api/openapi.json`. The checked-in snapshot is [openapi.json](openapi.json). Regenerate the JSON and `@quill/api-client` with `pnpm api:generate`.
- `createQuillClient('https://example.com/api')` supplies typed JSON endpoints. It accepts a custom fetch implementation for a native cookie jar and cancellation. Use a streaming HTTP reader for `/mail/events` and a file API for binary attachments.
- Authentication currently uses Quill's HTTP-only session cookie. Start with a dedicated native authentication transport and Keychain-backed session storage. Keep provider refresh tokens on the server. Use a Safari-backed authorization session and return to the app through a verified universal link.
- `PUT /mail/devices` registers an APNs device token and returns its Quill ID. `DELETE /mail/devices/{id}` removes the registration. The server encrypts tokens and binds each device to its signed-in owner. Unregister on sign-out and re-register after token or environment changes. Phase 5 stores registrations. APNs delivery requires the sender below.

## Build sequence

1. Choose a universal-link domain and build a one-time, expiring handoff for native sign-in and mailbox consent. Test logout on both platforms.
2. Ship account switching, a virtualized inbox, conversation detail, search, and archive. Use opaque thread IDs for deep links and an owner-scoped cache wiped on logout. Keep credentials in Keychain and protect cached mail with iOS data protection.
3. Add draft autosave, reply, undo send, and downloads. Use an isolated WebView for sanitized email, keep remote images off by default, and intercept outbound navigation.
4. Add an APNs sender in the worker. Use coalesced mailbox-change hints with opaque identifiers and generic lock-screen text. Retire invalid tokens and refetch after notifications. Use foreground streaming and background refresh to recover missed hints.
5. Ship to TestFlight after testing VoiceOver, Dynamic Type, offline reads, swipe alternatives, sign-out, and large mailbox syncs.
