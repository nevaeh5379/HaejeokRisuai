import {
  illustrationSourceHash,
  type Illustration,
  type IllustrationMessage,
} from "@risuai/protocol/src/illustration.ts";

function hasRejectedTransition(
  message: IllustrationMessage,
  incoming: Illustration,
  current: Illustration,
  branchId?: string,
): boolean {
  return (
    incoming.version < current.version ||
    incoming.branchId !== branchId ||
    incoming.sourceHash !== illustrationSourceHash(message) ||
    message.data.split(current.token).length !== 2
  );
}

function collectImageIds(incoming: Illustration): Set<string> {
  return new Set([
    ...(incoming.imageIds ?? []),
    ...(incoming.imageId ? [incoming.imageId] : []),
  ]);
}

function hasStaleSameVersionUpdate(
  incoming: Illustration,
  current: Illustration,
): boolean {
  if (incoming.version !== current.version) return false;
  if ((incoming.progress ?? 0) < (current.progress ?? 0)) return true;
  const images = collectImageIds(incoming);
  return [
    ...(current.imageIds ?? []),
    ...(current.imageId ? [current.imageId] : []),
  ].some((id) => !images.has(id));
}

/** Merges one committed slot without fetching/replacing the whole chat or reverting a newer snapshot. */
export function applyIllustrationProgress(
  message: IllustrationMessage,
  incoming: Illustration,
  branchId?: string,
): boolean {
  const illustrations = message.illustrations;
  if (!illustrations) return false;
  const index = illustrations.findIndex((item) => item.id === incoming.id);
  if (index < 0) return false;
  const current = illustrations[index];
  if (hasRejectedTransition(message, incoming, current, branchId)) {
    return false;
  }
  if (hasStaleSameVersionUpdate(incoming, current)) return false;
  message.data = message.data.replace(current.token, incoming.token);
  illustrations[index] = incoming;
  return true;
}

/** Keeps a delayed full-chat hydration from undoing a slot already updated by its commit signal. */
export function preserveIllustrationProgress(
  current: IllustrationMessage[],
  incoming: IllustrationMessage[],
  branchId?: string,
): void {
  const resident = new Map(
    current
      .filter((message) => message.chatId && message.illustrations?.length)
      .map((message) => [message.chatId, message]),
  );
  for (const message of incoming) {
    const previous = resident.get(message.chatId);
    if (!previous) continue;
    const sourceHash = illustrationSourceHash(previous);
    for (const item of previous.illustrations ?? []) {
      if (
        item.executor === "server" &&
        item.progress &&
        item.sourceHash === sourceHash
      ) {
        applyIllustrationProgress(message, item, branchId);
      }
    }
  }
}