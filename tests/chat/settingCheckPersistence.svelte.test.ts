import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, test } from "vitest";
import SettingRenderer from "src/lib/Setting/SettingRenderer.svelte";
import IllustrationSlot from "src/lib/ChatScreens/IllustrationSlot.svelte";
import type { SettingItem } from "src/ts/setting/types";
import { createSettingDomain } from "src/api/rpc/recordDomains";
import { SettingBatchReader } from "src/api/rpc/settingBatchReader";
import type { RpcDomainContext } from "src/api/rpc/domainContext";
import {
  clearActiveSelection,
  selectCharacter,
} from "src/ts/storage/sql/activeSelection.svelte";
import {
  getSqlStorage,
  resetSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import { openInMemorySqlStorage } from "../storage/helpers/sqliteStorage.ts";

afterEach(async () => {
  clearActiveSelection();
  await resetSqlStorage();
  document.body.innerHTML = "";
});

async function waitMs(ms = 30): Promise<void> {
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, ms));
  flushSync();
}

test("SettingCheck keeps checkbox checked during delayed SQL persistence and saves true", async () => {
  const { storage, close } = await openInMemorySqlStorage();
  await storage.setting.set("useChatIllustrations", false);

  let releaseWrite: (() => void) | undefined;
  const originalSet = storage.setting.set.bind(storage.setting);
  const delayedStorage = {
    ...storage,
    setting: {
      ...storage.setting,
      set: async (...args: Parameters<typeof originalSet>) => {
        await new Promise<void>((resolve) => {
          releaseWrite = resolve;
        });
        await originalSet(...args);
      },
    },
  };
  setSqlStorageForTesting(delayedStorage);

  const items: SettingItem[] = [
    {
      id: "adv.chatIllustrations",
      type: "check",
      labelKey: "useChatIllustrations",
      bindKey: "useChatIllustrations",
    },
  ];
  const target = document.createElement("div");
  document.body.appendChild(target);
  const component = mount(SettingRenderer, { target, props: { items } });

  try {
    await waitMs(40);
    const input = target.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(input?.checked).toBe(false);

    input?.click();
    await waitMs(20);
    // Must stay checked while the SQL write is still in flight.
    expect(input?.checked).toBe(true);

    releaseWrite?.();
    await waitMs(60);

    const sql = await getSqlStorage();
    expect(await sql.setting.get("useChatIllustrations")).toBe(true);
    expect(input?.checked).toBe(true);

    // Reopen SettingRenderer (unmount -> mount) and verify checkbox stays checked.
    await unmount(component);
    const reopened = mount(SettingRenderer, { target, props: { items } });
    try {
      await waitMs(60);
      const reopenedInput = target.querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      );
      expect(reopenedInput?.checked).toBe(true);
    } finally {
      await unmount(reopened);
    }
  } finally {
    await close();
  }
});

test("RPC setting.set invalidates cache again after write so concurrent reads cannot leave stale false", async () => {
  const { storage, close } = await openInMemorySqlStorage();
  await storage.setting.set("useChatIllustrations", false);

  let releaseRpc: (() => void) | undefined;
  const reader = new SettingBatchReader(async (keys) => {
    const known: Array<"useChatIllustrations"> = keys.includes(
      "useChatIllustrations",
    )
      ? ["useChatIllustrations"]
      : [];
    const values = await storage.setting.getMany(known);
    return values.useChatIllustrations === undefined
      ? {}
      : { useChatIllustrations: values.useChatIllustrations };
  });

  const ctx: RpcDomainContext = {
    rpc: () => Promise.reject(new Error("unused")),
    rpcVoid: async (_domain, method, args) => {
      if (method === "set") {
        await new Promise<void>((resolve) => {
          releaseRpc = resolve;
        });
        await storage.setting.set("useChatIllustrations", args[1] === true);
      }
    },
    rpcRaw: () => Promise.reject(new Error("unused")),
    forgetSetting: (key) => reader.forget(key),
    readSettingsBatched: (keys) => reader.readBatched(keys),
  };

  try {
    const domain = createSettingDomain(ctx);
    expect(await domain.get("useChatIllustrations")).toBe(false);

    const writePromise = domain.set("useChatIllustrations", true);
    // Concurrent read while RPC write is in flight caches pre-write `false`.
    expect(await domain.get("useChatIllustrations")).toBe(false);

    releaseRpc?.();
    await writePromise;

    expect(await domain.get("useChatIllustrations")).toBe(true);
  } finally {
    await close();
  }
});

async function seedFailedIllustrationSlot(
  storage: Awaited<ReturnType<typeof openInMemorySqlStorage>>["storage"],
  chatId: string,
): Promise<void> {
  await storage.setting.set("useChatIllustrations", true);
  await storage.commit({
    baseRevision: storage.getRevision(),
    root: { upserts: [], deletes: [] },
    characters: [
      {
        id: "char-1",
        position: 0,
        data: { type: "character", name: "Lady", firstMessage: "Hi" },
      },
    ],
    chats: [
      {
        id: chatId,
        characterId: "char-1",
        position: 0,
        data: { name: "Chat", note: "" },
      },
    ],
    chatManifests: [{ characterId: "char-1", ids: [chatId] }],
    messages: [
      {
        id: "msg-1",
        chatId,
        position: 0,
        data: {
          role: "char",
          data: "Scene {{illustration::slot-1}}",
          illustrations: [
            {
              id: "slot-1",
              token: "{{illustration::slot-1}}",
              status: "failed",
              version: 1,
              sourceHash: "h",
              executor: "server",
              runId: "run-1",
              errorDetails: { stage: "prepare", code: "http", status: 404 },
            },
          ],
          time: 1000,
        },
      },
    ],
    messageManifests: [{ chatId, ids: ["msg-1"] }],
  });
}

test("IllustrationSlot enables retry and rewrite buttons on failed slots when useChatIllustrations is enabled", async () => {
  const { storage, close } = await openInMemorySqlStorage();
  const chatId = "22222222-2222-4222-8222-222222222222";
  await seedFailedIllustrationSlot(storage, chatId);
  setSqlStorageForTesting(storage);
  selectCharacter("char-1", chatId);

  const target = document.createElement("div");
  document.body.appendChild(target);
  const component = mount(IllustrationSlot, {
    target,
    props: {
      target: {
        characterId: "char-1",
        chatId,
        messageId: "msg-1",
        illustrationId: "slot-1",
      },
    },
  });

  try {
    await waitMs(60);
    const buttons = [...target.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    for (const button of buttons) {
      expect(button.disabled).toBe(false);
    }
  } finally {
    await unmount(component);
    await close();
  }
});
