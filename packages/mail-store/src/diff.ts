import type { RemoteMessageState } from '@quill/email-providers';

export type KnownState = { uid: number; flags: string[] };
export type ChangedState = { uid: number; flags: string[] };

export function diffUids(
  existing: KnownState[],
  remoteUids: number[],
  validityChanged: boolean,
) {
  const prior = new Set(validityChanged ? [] : existing.map(({ uid }) => uid));
  const current = new Set(remoteUids);
  return {
    added: remoteUids.filter((uid) => !prior.has(uid)),
    removed: existing
      .filter(({ uid }) => validityChanged || !current.has(uid))
      .map(({ uid }) => uid),
  };
}

export function diffFlags(
  existing: Map<number, KnownState>,
  remote: RemoteMessageState[],
) {
  return remote.flatMap(({ uid, flags }) => {
    const previous = existing.get(uid)?.flags;
    if (!previous) return [];
    const next = new Set(flags);
    return previous.length !== next.size ||
      previous.some((flag) => !next.has(flag))
      ? [{ uid, flags }]
      : [];
  });
}

export function* batches<T>(items: T[], size: number) {
  for (let index = 0; index < items.length; index += size) {
    yield items.slice(index, index + size);
  }
}

export const seen = (flags: string[]) =>
  flags.some((flag) => flag.toLowerCase() === '\\seen');
