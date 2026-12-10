import { expect, test } from "./fixtures";

async function waitForAppReady(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.waitForFunction(
    () =>
      !document.body.innerText.includes("Initialising Database") &&
      !!navigator.serviceWorker.controller,
    undefined,
    { timeout: 120_000 },
  );

  const skipButton = page.getByRole("button", {
    name: /Skip & Explore|직접 설정할래요/i,
  });
  await skipButton.waitFor({ state: "visible", timeout: 30_000 });
  await skipButton.click();

  await page.waitForFunction(
    () =>
      !document.body.innerText.includes("Initialising Database") &&
      !document.body.innerText.includes("Welcome to Haejeok RisuAI"),
    undefined,
    { timeout: 30_000 },
  );

  await expect(page.getByText("Loading...")).toHaveCount(0, {
    timeout: 30_000,
  });
  // The module store hydrates asynchronously from SQLite; installing modules
  // before hydration completes races init() overwriting the in-memory module
  // list with the database snapshot.
  await page.waitForFunction(async () => {
    const path = "/src/ts/stores/domain/moduleStore.svelte.ts";
    const { moduleStore } = await import(/* @vite-ignore */ path);
    return moduleStore.loaded === true;
  });
}

async function enableSaveIconSetting(page: import("@playwright/test").Page) {
  await page.evaluate(async () => {
    const settingsStoreUrl = "/src/ts/stores/domain/settingsStore.svelte.ts";
    const { settingsStore } = (await import(
      /* @vite-ignore */ settingsStoreUrl
    )) as { settingsStore: any };
    settingsStore.state.showSavingIcon = true;
    await settingsStore.flush();
  });
}

test.describe("Save indicator icon (E2E)", () => {
  test("displays save confirmation icon when enabled and auto-hides after delay", async ({
    page,
  }) => {
    await waitForAppReady(page);

    // 1. Initially, save indicator should not be visible
    const saveIndicator = page.locator("[data-save-indicator]");
    await expect(saveIndicator).toHaveCount(0);

    // 2. Open Settings -> Display Settings (menu index 3)
    await page.evaluate(async () => {
      const storesUrl = "/src/ts/stores.svelte.ts";
      const { settingsOpen, SettingsMenuIndex } = (await import(
        /* @vite-ignore */ storesUrl
      )) as {
        settingsOpen: { set: (v: boolean) => void };
        SettingsMenuIndex: { set: (v: number) => void };
      };
      SettingsMenuIndex.set(3);
      settingsOpen.set(true);
    });

    // Verify Display Settings header is visible
    const displayHeading = page
      .locator("h2")
      .filter({ hasText: /Display|디스플레이/i })
      .first();
    await expect(displayHeading).toBeVisible({ timeout: 10_000 });

    // 3. Navigate to "Others" submenu in Display settings (3rd tab in the top tab bar)
    const othersTabButton = page.locator("div.h-16 button").last();
    await expect(othersTabButton).toBeVisible({ timeout: 5000 });
    await othersTabButton.click();

    // 4. Locate the showSavingIcon setting
    const savingIconSetting = page.locator(
      '[data-setting-id="display.showSavingIcon"]',
    );
    await expect(savingIconSetting).toBeVisible({ timeout: 5000 });

    const checkbox = savingIconSetting.locator('input[type="checkbox"]');
    await expect(checkbox).not.toBeChecked();

    // 5. Toggle ON "저장 아이콘 표시"
    await savingIconSetting.locator("label").click();
    await expect(checkbox).toBeChecked();

    // 6. The setting commit occurs -> save indicator appears (even with Settings open, due to z-50)
    await expect(saveIndicator).toBeVisible({ timeout: 5000 });
    await expect(saveIndicator).toHaveClass(/z-50/);
    await expect(saveIndicator).toHaveAttribute(
      "data-save-indicator",
      /saving|saved/,
    );

    // 7. Verify it auto-hides after ~2.5s timer expires
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // 8. Close Settings
    await page.evaluate(async () => {
      const storesUrl = "/src/ts/stores.svelte.ts";
      const { settingsOpen } = (await import(/* @vite-ignore */ storesUrl)) as {
        settingsOpen: { set: (v: boolean) => void };
      };
      settingsOpen.set(false);
    });
  });

  test("displays save icon when creating a new character", async ({ page }) => {
    await waitForAppReady(page);
    await enableSaveIconSetting(page);

    const saveIndicator = page.locator("[data-save-indicator]");
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // Create new character
    await page.evaluate(async () => {
      const charUrl = "/src/ts/character/operations.ts";
      const { createNewCharacter } = (await import(
        /* @vite-ignore */ charUrl
      )) as { createNewCharacter: () => number };
      createNewCharacter();
    });

    // Save indicator should appear for character creation
    await expect(saveIndicator).toBeVisible({ timeout: 5000 });
    await expect(saveIndicator).toHaveAttribute(
      "data-save-indicator",
      /saving|saved/,
    );

    // And auto-hide after delay
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });
  });

  test("displays save icon when sending a message", async ({ page }) => {
    await waitForAppReady(page);
    await enableSaveIconSetting(page);

    const saveIndicator = page.locator("[data-save-indicator]");
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // Create a character with a persisted chat and enter chat
    await page.evaluate(async () => {
      const charUrl = "/src/ts/character/operations.ts";
      const domainUrl = "/src/ts/stores/domain/index.ts";
      const { createNewCharacter, changeChar } = (await import(
        /* @vite-ignore */ charUrl
      )) as {
        createNewCharacter: () => number;
        changeChar: (idx: number) => Promise<void>;
      };
      const { characterStore, messageStore } = (await import(
        /* @vite-ignore */ domainUrl
      )) as { characterStore: any; messageStore: any };

      const idx = createNewCharacter();
      const char = characterStore.characters[idx];
      const newChat = {
        message: [],
        note: "",
        name: "Chat 1",
        localLore: [],
        fmIndex: -1,
        id: crypto.randomUUID(),
      };
      char.chats = [newChat];
      characterStore.markChatDirty(newChat.id);
      characterStore.markChatManifestDirty(char.chaId);
      await characterStore.flush();
      await messageStore.persistNewChat(
        char.chaId,
        newChat.id,
        newChat.message,
      );
      await changeChar(idx);
    });

    // Wait for setup indicators to clear
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // Send a message via messageStore
    await page.evaluate(async () => {
      const domainUrl = "/src/ts/stores/domain/index.ts";
      const { characterStore, messageStore } = (await import(
        /* @vite-ignore */ domainUrl
      )) as { characterStore: any; messageStore: any };
      const currentChat = characterStore.currentChat;
      if (currentChat?.id) {
        await messageStore.appendMessage(currentChat.id, {
          chatId: crypto.randomUUID(),
          role: "user",
          data: "Test user message",
        });
      }
    });

    // Save indicator should appear for message append
    await expect(saveIndicator).toBeVisible({ timeout: 5000 });
    await expect(saveIndicator).toHaveAttribute(
      "data-save-indicator",
      /saving|saved/,
    );

    // And auto-hide after delay
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });
  });

  test("displays save icon when branching a chat", async ({ page }) => {
    await waitForAppReady(page);
    await enableSaveIconSetting(page);

    const saveIndicator = page.locator("[data-save-indicator]");
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // Create a character with a persisted chat containing an initial message
    await page.evaluate(async () => {
      const charUrl = "/src/ts/character/operations.ts";
      const domainUrl = "/src/ts/stores/domain/index.ts";
      const { createNewCharacter, changeChar } = (await import(
        /* @vite-ignore */ charUrl
      )) as {
        createNewCharacter: () => number;
        changeChar: (idx: number) => Promise<void>;
      };
      const { characterStore, messageStore } = (await import(
        /* @vite-ignore */ domainUrl
      )) as { characterStore: any; messageStore: any };

      const idx = createNewCharacter();
      const char = characterStore.characters[idx];
      const forkMsgId = crypto.randomUUID();
      const newChat = {
        message: [],
        note: "",
        name: "Chat 1",
        localLore: [],
        fmIndex: -1,
        id: crypto.randomUUID(),
      };
      char.chats = [newChat];
      characterStore.markChatDirty(newChat.id);
      characterStore.markChatManifestDirty(char.chaId);
      await characterStore.flush();
      await messageStore.persistNewChat(
        char.chaId,
        newChat.id,
        newChat.message,
      );
      await changeChar(idx);

      // Append initial message so a fork message exists
      await messageStore.appendMessage(newChat.id, {
        chatId: forkMsgId,
        role: "user",
        data: "First message to branch from",
      });
    });

    // Wait for setup indicators to clear
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // Branch the chat via getSqlBranchStorage
    await page.evaluate(async () => {
      const factoryUrl = "/src/ts/storage/sql/sqlStorageFactory.ts";
      const domainUrl = "/src/ts/stores/domain/index.ts";
      const { getSqlBranchStorage } = (await import(
        /* @vite-ignore */ factoryUrl
      )) as { getSqlBranchStorage: () => Promise<any> };
      const { characterStore } = (await import(
        /* @vite-ignore */ domainUrl
      )) as { characterStore: any };

      const currentChat = characterStore.currentChat;
      if (currentChat?.id) {
        const storage = await getSqlBranchStorage();
        await storage.createChatBranch({
          id: crypto.randomUUID(),
          chatId: currentChat.id,
          forkMessageId: currentChat.message?.[0]?.chatId,
          reason: "manual",
          createdAt: Date.now(),
        });
      }
    });

    // Save indicator should appear for branch creation
    await expect(saveIndicator).toBeVisible({ timeout: 5000 });
    await expect(saveIndicator).toHaveAttribute(
      "data-save-indicator",
      /saving|saved/,
    );

    // And auto-hide after delay
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });
  });

  test("displays save icon when editing a lorebook", async ({ page }) => {
    await waitForAppReady(page);
    await enableSaveIconSetting(page);

    const saveIndicator = page.locator("[data-save-indicator]");
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // Add and edit a lorebook entry on character lore
    await page.evaluate(async () => {
      const charUrl = "/src/ts/character/operations.ts";
      const domainUrl = "/src/ts/stores/domain/index.ts";
      const { createNewCharacter, changeChar } = (await import(
        /* @vite-ignore */ charUrl
      )) as {
        createNewCharacter: () => number;
        changeChar: (idx: number) => Promise<void>;
      };
      const { characterStore } = (await import(
        /* @vite-ignore */ domainUrl
      )) as { characterStore: any };

      const idx = createNewCharacter();
      await changeChar(idx);
      await characterStore.flush();

      // Add a new lorebook entry to character globalLore
      const char = characterStore.characters[idx];
      char.globalLore.push({
        key: "test-lore-" + Date.now(),
        comment: "E2E Lore Entry",
        content: "Lore content text",
        mode: "normal",
        insertorder: 100,
        alwaysActive: false,
        secondkey: "",
        selective: false,
      });
      characterStore.markCharacterDirty(char.chaId);
    });

    // Save indicator should appear for lorebook update
    await expect(saveIndicator).toBeVisible({ timeout: 5000 });
    await expect(saveIndicator).toHaveAttribute(
      "data-save-indicator",
      /saving|saved/,
    );

    // And auto-hide after delay
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });
  });

  test("displays save icon when creating a module", async ({ page }) => {
    await waitForAppReady(page);
    await enableSaveIconSetting(page);

    const saveIndicator = page.locator("[data-save-indicator]");
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // Create and install a new module via moduleStore
    await page.evaluate(async () => {
      const moduleStoreUrl = "/src/ts/stores/domain/moduleStore.svelte.ts";
      const { moduleStore } = (await import(
        /* @vite-ignore */ moduleStoreUrl
      )) as { moduleStore: any };

      await moduleStore.installModule({
        id: "test-module-" + Date.now(),
        name: "Test Module",
        description: "Created in E2E test",
      });
    });

    // Save indicator should appear for module creation
    await expect(saveIndicator).toBeVisible({ timeout: 5000 });
    await expect(saveIndicator).toHaveAttribute(
      "data-save-indicator",
      /saving|saved/,
    );

    // And auto-hide after delay
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });
  });

  test("displays save icon when selecting a model", async ({ page }) => {
    await waitForAppReady(page);
    await enableSaveIconSetting(page);

    const saveIndicator = page.locator("[data-save-indicator]");
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // Change the active AI model in presetStore
    await page.evaluate(async () => {
      const presetStoreUrl = "/src/ts/stores/domain/presetStore.svelte.ts";
      const { presetStore } = (await import(
        /* @vite-ignore */ presetStoreUrl
      )) as { presetStore: any };

      const nextModel =
        presetStore.state.aiModel === "claude-3-5-sonnet"
          ? "gpt-4o"
          : "claude-3-5-sonnet";
      presetStore.state.aiModel = nextModel;
    });

    // Save indicator should appear for model selection
    await expect(saveIndicator).toBeVisible({ timeout: 5000 });
    await expect(saveIndicator).toHaveAttribute(
      "data-save-indicator",
      /saving|saved/,
    );

    // And auto-hide after delay
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });
  });

  test("displays save icon when editing and saving a message", async ({
    page,
  }) => {
    await waitForAppReady(page);
    await enableSaveIconSetting(page);

    const saveIndicator = page.locator("[data-save-indicator]");
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    const messageId = crypto.randomUUID();

    // Create a character with a persisted chat and an initial message
    await page.evaluate(async (msgId) => {
      const charUrl = "/src/ts/character/operations.ts";
      const domainUrl = "/src/ts/stores/domain/index.ts";
      const { createNewCharacter, changeChar } = (await import(
        /* @vite-ignore */ charUrl
      )) as {
        createNewCharacter: () => number;
        changeChar: (idx: number) => Promise<void>;
      };
      const { characterStore, messageStore } = (await import(
        /* @vite-ignore */ domainUrl
      )) as { characterStore: any; messageStore: any };

      const idx = createNewCharacter();
      const char = characterStore.characters[idx];
      const newChat = {
        message: [],
        note: "",
        name: "Chat 1",
        localLore: [],
        fmIndex: -1,
        id: crypto.randomUUID(),
      };
      char.chats = [newChat];
      characterStore.markChatDirty(newChat.id);
      characterStore.markChatManifestDirty(char.chaId);
      await characterStore.flush();
      await messageStore.persistNewChat(
        char.chaId,
        newChat.id,
        newChat.message,
      );
      await changeChar(idx);

      await messageStore.appendMessage(newChat.id, {
        chatId: msgId,
        role: "user",
        data: "Original message text",
      });
    }, messageId);

    // Wait for setup indicators to clear
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // Update/edit the message via messageStore
    await page.evaluate(async (msgId) => {
      const domainUrl = "/src/ts/stores/domain/index.ts";
      const { characterStore, messageStore } = (await import(
        /* @vite-ignore */ domainUrl
      )) as { characterStore: any; messageStore: any };
      const currentChat = characterStore.currentChat;
      if (currentChat?.id) {
        await messageStore.updateMessage(currentChat.id, {
          chatId: msgId,
          role: "user",
          data: "Edited message text",
        });
      }
    }, messageId);

    // Save indicator should appear for message update
    await expect(saveIndicator).toBeVisible({ timeout: 5000 });
    await expect(saveIndicator).toHaveAttribute(
      "data-save-indicator",
      /saving|saved/,
    );

    // And auto-hide after delay
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });
  });

  test("displays save icon when editing a message and branching", async ({
    page,
  }) => {
    await waitForAppReady(page);
    await enableSaveIconSetting(page);

    const saveIndicator = page.locator("[data-save-indicator]");
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    const msg1Id = crypto.randomUUID();
    const msg2Id = crypto.randomUUID();

    // Create a character with chat and 2 messages
    await page.evaluate(
      async ({ id1, id2 }) => {
        const charUrl = "/src/ts/character/operations.ts";
        const domainUrl = "/src/ts/stores/domain/index.ts";
        const { createNewCharacter, changeChar } = (await import(
          /* @vite-ignore */ charUrl
        )) as {
          createNewCharacter: () => number;
          changeChar: (idx: number) => Promise<void>;
        };
        const { characterStore, messageStore } = (await import(
          /* @vite-ignore */ domainUrl
        )) as { characterStore: any; messageStore: any };

        const idx = createNewCharacter();
        const char = characterStore.characters[idx];
        const newChat = {
          message: [],
          note: "",
          name: "Chat 1",
          localLore: [],
          fmIndex: -1,
          id: crypto.randomUUID(),
        };
        char.chats = [newChat];
        characterStore.markChatDirty(newChat.id);
        characterStore.markChatManifestDirty(char.chaId);
        await characterStore.flush();
        await messageStore.persistNewChat(
          char.chaId,
          newChat.id,
          newChat.message,
        );
        await changeChar(idx);

        await messageStore.appendMessage(newChat.id, {
          chatId: id1,
          role: "user",
          data: "First message",
        });
        await messageStore.appendMessage(newChat.id, {
          chatId: id2,
          role: "char",
          data: "Second message to branch from",
        });
      },
      { id1: msg1Id, id2: msg2Id },
    );

    // Wait for setup indicators to clear
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });

    // Edit message and branch (simulates Chat.svelte saveEditedMessage with createBranch = true)
    await page.evaluate(
      async ({ forkId }) => {
        const factoryUrl = "/src/ts/storage/sql/sqlStorageFactory.ts";
        const domainUrl = "/src/ts/stores/domain/index.ts";
        const { getSqlBranchStorage } = (await import(
          /* @vite-ignore */ factoryUrl
        )) as { getSqlBranchStorage: () => Promise<any> };
        const { characterStore, messageStore } = (await import(
          /* @vite-ignore */ domainUrl
        )) as { characterStore: any; messageStore: any };

        const currentChat = characterStore.currentChat;
        if (currentChat?.id) {
          const storage = await getSqlBranchStorage();
          const branch = await storage.createChatBranch({
            id: crypto.randomUUID(),
            chatId: currentChat.id,
            forkMessageId: forkId,
            reason: "manual",
            createdAt: Date.now(),
          });
          currentChat.activeBranchId = branch.id;
          const editedMessage = {
            chatId: crypto.randomUUID(),
            role: "char",
            data: "Edited and branched message content",
          };
          await messageStore.appendMessage(currentChat.id, editedMessage);
        }
      },
      { forkId: msg1Id },
    );

    // Save indicator should appear for edit-and-branch
    await expect(saveIndicator).toBeVisible({ timeout: 5000 });
    await expect(saveIndicator).toHaveAttribute(
      "data-save-indicator",
      /saving|saved/,
    );

    // And auto-hide after delay
    await expect(saveIndicator).toHaveCount(0, { timeout: 6000 });
  });
});
