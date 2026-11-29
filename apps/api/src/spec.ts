type Response = {
  description: string;
  content?: Record<string, { schema: unknown }>;
};
type Operation = {
  operationId?: string;
  security?: unknown[];
  responses?: Record<string, Response>;
};
const inactivePaths = new Set(['/health', '/auth/signup', '/auth/login']);

export function publicSpec<T>(document: T) {
  const { paths } = document as {
    paths?: Record<string, Record<string, Operation>>;
  };
  for (const [registeredPath, methods] of Object.entries(paths ?? {})) {
    const path =
      registeredPath.length > 1
        ? registeredPath.replace(/\/$/, '')
        : registeredPath;
    if (paths && path !== registeredPath) {
      paths[path] = { ...paths[path], ...methods };
      delete paths[registeredPath];
    }
    for (const [method, operation] of Object.entries(methods)) {
      operation.operationId =
        method +
        '_' +
        path
          .split('/')
          .filter(Boolean)
          .map((part) => part.replace(/[{}]/g, '').replaceAll('-', '_'))
          .join('_');
      if (inactivePaths.has(path)) operation.security = [];
      if (path === '/mail/events') {
        operation.responses ??= {};
        operation.responses['200'] = {
          description:
            'Server-sent mailboxes events with mailbox overview JSON. Keepalive comments are sent periodically.',
          content: { 'text/event-stream': { schema: { type: 'string' } } },
        };
      } else if (
        method === 'get' &&
        (path.startsWith('/mail/attachments/') ||
          /\/drafts\/\{draftId\}\/files\//.test(path))
      ) {
        operation.responses ??= {};
        operation.responses['200'] = {
          description:
            'Attachment bytes. Inline images may have an image media type.',
          content: {
            'application/octet-stream': {
              schema: { type: 'string', format: 'binary' },
            },
          },
        };
      }
    }
  }
  return document;
}
