import { onBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import type { Component } from "svelte";

type ComponentModule = { default: Component };

export function createCachedLoader<T>(
  loader: () => Promise<T>,
): () => Promise<T> {
  let pending: Promise<T> | undefined;

  return () => {
    if (!pending) {
      pending = loader().catch(
        onBoundaryError((error) => {
          pending = undefined;
          throw error;
        }),
      );
    }

    return pending;
  };
}

export const loadCharConfig = createCachedLoader<ComponentModule>(
  () => import("./CharConfig.svelte"),
);

export const loadSideChatList = createCachedLoader<ComponentModule>(
  () => import("./SideChatListForCurrent.svelte"),
);

export async function preloadChatSidebarPanel(): Promise<void> {
  await loadSideChatList().catch(() => undefined);
}

export async function preloadCharacterSidebarPanel(): Promise<void> {
  await loadCharConfig().catch(() => undefined);
}
