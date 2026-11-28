export function normalizeSubject(subject: string) {
  return subject
    .toLowerCase()
    .replace(/^(?:\s*(?:re|fw|fwd)\s*(?:\[\d+\])?:\s*)+/i, '')
    .trim()
    .replace(/\s+/g, ' ');
}

export function isReplySubject(subject: string) {
  return /^\s*(?:re|fw|fwd)\s*(?:\[\d+\])?:/i.test(subject);
}

export function matchingThread(
  message: { subject: string; participants: string[]; hasParent: boolean },
  candidates: { id: string; subject: string; participants: string[] }[],
) {
  if (message.hasParent) return undefined;
  const subject = normalizeSubject(message.subject);
  if (!subject) return undefined;
  return candidates.find(
    (candidate) =>
      subject === normalizeSubject(candidate.subject) &&
      (isReplySubject(message.subject) || isReplySubject(candidate.subject)) &&
      candidate.participants.some((participant) =>
        message.participants.includes(participant),
      ),
  )?.id;
}
