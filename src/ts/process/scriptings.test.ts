// @vitest-environment node

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { beforeAll, expect, test, vi } from "vitest";
import { globalAuthorNoteStore } from "../stores/domain/globalAuthorNoteStore";
import { AuthorNoteError } from "@risuai/protocol/src/authorNotes.ts";

const commitMessages = vi.hoisted(() => vi.fn(async () => undefined));
const moduleTriggers = vi.hoisted(() => vi.fn(() => []));
const moduleLorebooks = vi.hoisted(() => vi.fn(() => []));
const moduleList = vi.hoisted(() => vi.fn(() => []));
const describeSandbox = vi.hoisted(() =>
  vi.fn((_id?: string): unknown => null),
);
const databaseState = vi.hoisted(() => ({
  value: {
    characters: [
      {
        type: "character",
        chaId: "target-room",
        name: "Target Room",
        chats: [{ id: "target-chat", message: [] }],
      },
    ],
  } as any,
}));
const currentChatState = vi.hoisted(() => ({ value: { message: [] } as any }));
const getChatVarMock = vi.hoisted(() => vi.fn(() => "target-value"));
const getGlobalChatVarMock = vi.hoisted(() => vi.fn(() => "global-value"));
const setChatVarMock = vi.hoisted(() => vi.fn());
const lowSpecModeState = vi.hoisted(() => ({ value: false }));
const requestChatDataMock = vi.hoisted(() =>
  vi.fn(async () => ({ type: "success", result: "ok" })),
);

vi.mock("../parser/chatVar.svelte", () => ({
  getChatVar: getChatVarMock,
  getGlobalChatVar: getGlobalChatVarMock,
  setChatVar: setChatVarMock,
}));

vi.mock("../parser/parser.svelte", () => ({
  hasher: vi.fn(),
  risuChatParser: vi.fn(
    (
      value: string,
      options?: { triggerId?: string; chara?: { name?: string } },
    ) =>
      value
        .replaceAll("{{trigger_id}}", options?.triggerId ?? "null")
        .replaceAll("{{char}}", options?.chara?.name ?? "fallback"),
  ),
}));

vi.mock("../alert", () => ({
  alertToast: vi.fn(),
  alertConfirm: vi.fn(),
  alertError: vi.fn(),
  alertInput: vi.fn(),
  alertNormal: vi.fn(),
  alertSelect: vi.fn(),
}));

vi.mock("../globalApi.svelte", () => ({
  fetchNative: vi.fn(),
  readImage: vi.fn(),
}));
vi.mock("../tokenizer", () => ({ tokenize: vi.fn() }));
vi.mock("../util", () => ({
  parseKeyValue: vi.fn(() => []),
  sleep: vi.fn(),
  asBuffer: vi.fn(),
  getPersonaPrompt: vi.fn(),
  getUserIcon: vi.fn(),
  getUserName: vi.fn(),
}));

vi.mock("../stores/domain/characterStore.svelte", () => ({
  characterStore: {
    get characters() {
      return databaseState.value.characters;
    },
    get currentCharacter() {
      return databaseState.value.characters[0];
    },
    get currentChat() {
      return currentChatState.value;
    },
    markCharacterDirty: vi.fn(),
    markChatDirty: vi.fn(),
  },
}));
vi.mock("../stores/domain/settingsStore.svelte", () => ({
  settingsStore: {
    state: {
      maxContext: 4096,
      get lowSpecMode() {
        return lowSpecModeState.value;
      },
    },
  },
}));
vi.mock("../stores/domain/presetStore.svelte", () => ({
  presetStore: { state: {} },
}));

vi.mock("../stores/domain/messageStore.svelte", () => ({
  messageStore: { commitMessages },
}));

vi.mock("../stores.svelte", () => ({
  ReloadChatPointer: {
    update: vi.fn(),
    set: vi.fn(),
    subscribe: (run: (value: number) => void) => (run(0), () => undefined),
  },
  ReloadGUIPointer: {
    update: vi.fn(),
    set: vi.fn(),
    subscribe: (run: (value: number) => void) => (run(0), () => undefined),
  },
  selectedCharID: {
    subscribe: (run: (value: number) => void) => (run(0), () => undefined),
  },
}));

vi.mock("./modules", () => ({
  getModuleLorebooksWithSource: moduleLorebooks,
  getModuleTriggers: moduleTriggers,
  getModules: moduleList,
  describeModuleSandbox: describeSandbox,
}));

vi.mock("./files/inlays", () => ({
  getInlayAsset: vi.fn(),
  writeInlayImage: vi.fn(),
}));
vi.mock("./lorebook.svelte", () => ({ loadLoreBookV3Prompt: vi.fn() }));
vi.mock("./memory/hypamemory", () => ({ HypaProcesser: vi.fn() }));
vi.mock("./request/chatRequestOrchestrator", () => ({
  requestChatData: requestChatDataMock,
}));
vi.mock("./stableDiff", () => ({ generateAIImage: vi.fn() }));
vi.mock("./command", () => ({ processMultiCommand: vi.fn() }));

let runScripted: typeof import("./scriptings").runScripted;
let runLuaEditTrigger: typeof import("./scriptings").runLuaEditTrigger;
let runLuaButtonTrigger: typeof import("./scriptings").runLuaButtonTrigger;

beforeAll(async () => {
  const jsonLua = await readFile(
    resolve(process.cwd(), "public/lua/json.lua"),
    "utf8",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(jsonLua, { status: 200 })),
  );
  const scriptings = await import("./scriptings");
  runScripted = scriptings.runScripted;
  runLuaEditTrigger = scriptings.runLuaEditTrigger;
  runLuaButtonTrigger = scriptings.runLuaButtonTrigger;
});

test("passes API results to Lua as plain tables without JS constructors", async () => {
  const result = await runScripted(
    `onStart = async(function(id)
      local response = simpleLLM(id, "prompt"):await()
      return { type = type(response), hasConstructor = response.constructor ~= nil }
    end)`,
    {
      char: { type: "character" } as never,
      chat: { message: [] } as never,
      lowLevelAccess: true,
      mode: "start",
    },
  );

  expect(result.res).toEqual({ type: "table", hasConstructor: false });
});

test("Lua auxiliary calls retain each invocation's source even when engines are reused", async () => {
  requestChatDataMock.mockClear();
  const code = `onStart = async(function(id)
    return axLLM(id, {{role = "user", content = "unique instruction"}})
  end)`;
  for (const sourceModuleId of ["backend-a", "backend-b", undefined]) {
    await runScripted(code, {
      char: { type: "character" } as never,
      chat: { message: [] } as never,
      mode: "start",
      lowLevelAccess: true,
      subModel: "backend-model",
      sourceModuleId,
    });
    expect(requestChatDataMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ sourceModuleId, staticModel: "backend-model" }),
      "otherAx",
    );
  }
});

test("module button auxiliary calls carry their execution module", async () => {
  requestChatDataMock.mockClear();
  moduleTriggers.mockReturnValue([
    {
      sourceModuleId: "button-backend",
      subModel: "button-model",
      lowLevelAccess: true,
      effect: [
        {
          type: "triggerlua",
          code: `onButtonClick = async(function(id, button)
      return axLLM(id, {{role = "user", content = button}})
    end)`,
        },
      ],
    },
  ] as never);
  try {
    await runLuaButtonTrigger(
      { type: "character", triggerscript: [], chats: [] } as never,
      "reroll",
    );
    expect(requestChatDataMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sourceModuleId: "button-backend",
        staticModel: "button-model",
      }),
      "otherAx",
    );
  } finally {
    moduleTriggers.mockReset();
  }
});

test("isolates Lua globals between backend-owner sandboxes", async () => {
  const code = `
    counter = counter or 0
    function onStart()
      counter = counter + 1
      return counter
    end
  `;
  const runFor = (owner: string) =>
    runScripted(code, {
      char: { type: "character" } as never,
      chat: { message: [] } as never,
      mode: "start",
      sourceModuleId: "lightboard",
      sandboxOwnerModuleId: owner,
    });

  expect((await runFor("owner-a")).res).toBe(1);
  expect((await runFor("owner-a")).res).toBe(2);
  expect((await runFor("owner-b")).res).toBe(1);
});

test("shares Lua globals inside a group and isolates them between groups", async () => {
  requestChatDataMock.mockClear();
  const code = `
    counter = counter or 0
    onStart = async(function(id)
      counter = counter + 1
      axLLM(id, {{role = "user", content = "sandbox request"}})
      return counter
    end)
  `;
  const runFor = (groupId: string, instanceId: string, subModel: string) =>
    runScripted(code, {
      char: { type: "character" } as never,
      chat: { message: [] } as never,
      mode: "start",
      lowLevelAccess: true,
      sourceModuleId: "lightboard",
      sandboxGroupId: groupId,
      sandboxInstanceId: instanceId,
      sandboxModuleIds: ["lightboard", `${groupId}-module`],
      subModel,
    });

  expect(
    (await runFor("illustration", "lightboard-a", "image-model")).res,
  ).toBe(1);
  expect(
    (await runFor("illustration", "illustration-helper", "image-model")).res,
  ).toBe(2);
  expect((await runFor("weather", "lightboard-b", "weather-model")).res).toBe(
    1,
  );
  expect(requestChatDataMock).toHaveBeenLastCalledWith(
    expect.objectContaining({
      staticModel: "weather-model",
      sourceModuleId: "lightboard",
      moduleSandboxGroupId: "weather",
    }),
    "otherAx",
  );
});

test("scopes Lua lorebooks to first-class sandbox members", async () => {
  moduleLorebooks.mockClear();
  moduleLorebooks.mockReturnValue([]);
  const char = { type: "character", globalLore: [] } as never;
  const chat = { message: [], localLore: [] } as never;
  await runScripted(
    `function onStart(id) return #getLoreBooks(id, "missing") end`,
    {
      char,
      chat,
      mode: "start",
      sourceModuleId: "lightboard",
      sandboxGroupId: "illustration",
      sandboxInstanceId: "lightboard-a",
      sandboxModuleIds: ["lightboard", "illustration-module"],
    },
  );
  expect(moduleLorebooks).toHaveBeenLastCalledWith(
    char,
    ["lightboard", "illustration-module"],
    chat,
  );
});

test("tells Lua which bundle it runs in and which members are dependencies", async () => {
  describeSandbox.mockReturnValue({
    id: "news",
    name: "News",
    members: [
      {
        moduleId: "illustration",
        name: "Art",
        namespace: null,
        dependency: true,
      },
    ],
  });
  const result = await runScripted(
    `function onStart(id)
      local s = getModuleSandbox(id)
      return s.name .. ":" .. tostring(s.members[1].dependency)
    end`,
    {
      char: { type: "character" } as never,
      chat: { message: [] } as never,
      mode: "start",
      sandboxGroupId: "news",
    },
  );
  expect(describeSandbox).toHaveBeenLastCalledWith("news", undefined);
  expect(result.res).toBe("News:true");
  describeSandbox.mockReturnValue(null);
});

test("scopes Lua module lorebooks to the backend-owner sandbox", async () => {
  moduleLorebooks.mockClear();
  moduleLorebooks.mockReturnValue([]);
  const char = { type: "character", globalLore: [] } as never;
  const chat = { message: [], localLore: [] } as never;
  await runScripted(
    `function onStart(id) return #getLoreBooks(id, "missing") end`,
    {
      char,
      chat,
      mode: "start",
      sourceModuleId: "lightboard",
      sandboxOwnerModuleId: "owner-a",
    },
  );
  expect(moduleLorebooks).toHaveBeenLastCalledWith(
    char,
    ["lightboard", "owner-a"],
    chat,
  );
});

test("uses the sandbox owner's auxiliary model without request-rule rerouting", async () => {
  requestChatDataMock.mockClear();
  moduleList.mockReturnValue([
    { id: "owner-a", subModel: "owner-model" },
  ] as never);
  try {
    await runScripted(
      `onStart = async(function(id)
        return axLLM(id, {{role = "user", content = "sandbox request"}})
      end)`,
      {
        char: { type: "character" } as never,
        chat: { message: [] } as never,
        mode: "start",
        lowLevelAccess: true,
        sourceModuleId: "lightboard",
        subModel: "backend-model",
        sandboxOwnerModuleId: "owner-a",
      },
    );
    expect(requestChatDataMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        staticModel: "owner-model",
        sourceModuleId: "lightboard",
        moduleSandboxOwnerId: "owner-a",
      }),
      "otherAx",
    );
  } finally {
    moduleList.mockReset();
  }
});

test("Lua lorebook results preserve their source module", async () => {
  moduleLorebooks.mockReturnValue([
    {
      sourceModuleId: "owner-a",
      lorebook: { comment: "owner.code", content: "return 1" },
    },
  ] as never);
  try {
    const result = await runScripted(
      `function onStart(id)
        local books = getLoreBooks(id, "owner.code")
        return books[1].sourceModuleId
      end`,
      {
        char: { type: "character", globalLore: [] } as never,
        chat: { message: [], localLore: [] } as never,
        mode: "start",
      },
    );
    expect(result.res).toBe("owner-a");
  } finally {
    moduleLorebooks.mockReset();
  }
});

test("does not stop generation when setStateChanged is a no-op", async () => {
  const result = await runScripted(
    `
      function onStart(id)
        return setStateChanged(id, "unchanged", "value")
      end
    `,
    {
      char: {} as never,
      chat: { message: [] } as never,
      setVar: () => false,
      getVar: () => "null",
      mode: "start",
    },
  );

  expect(result.stopSending).toBe(false);
  expect(result.res).toBeNull();
});

test("keeps explicit false as the generation stop signal", async () => {
  const result = await runScripted("function onStart() return false end", {
    char: {} as never,
    chat: { message: [] } as never,
    mode: "start",
  });

  expect(result.res).toBe(false);
  expect(result.stopSending).toBe(true);
});

test("reuses a Lua engine with the current character and chat context", async () => {
  commitMessages.mockClear();
  const code = `
    function onStart(id)
      addChat(id, "user", getName(id))
      if getName(id) == "Beta" then stopChat(id) end
    end
  `;
  const firstChat = {
    id: "chat-a",
    message: [] as { role: string; data: string }[],
  };
  const secondChat = {
    id: "chat-b",
    message: [] as { role: string; data: string }[],
  };

  const first = await runScripted(code, {
    char: { type: "character", chaId: "a", name: "Alpha" } as never,
    chat: firstChat as never,
    mode: "start",
  });
  const second = await runScripted(code, {
    char: { type: "character", chaId: "b", name: "Beta" } as never,
    chat: secondChat as never,
    mode: "start",
  });

  expect(firstChat.message).toEqual([{ role: "user", data: "Alpha" }]);
  expect(secondChat.message).toEqual([{ role: "user", data: "Beta" }]);
  expect(first.stopSending).toBe(false);
  expect(second.stopSending).toBe(true);
});

test("passes explicit chat targets to default Lua chat variables", async () => {
  getChatVarMock.mockClear();
  const target = { characterId: "target-room", chatId: "target-chat" };
  const result = await runScripted(
    'function onStart(id) return getChatVar(id, "key") end',
    {
      char: { type: "character", chaId: "target", name: "Target" } as never,
      chat: { message: [] } as never,
      chatTarget: target,
      mode: "start",
    },
  );

  expect(result.res).toBe("target-value");
  expect(getChatVarMock).toHaveBeenCalledWith("key", target);
});

test("reuses Lua CBS with the trigger id from each invocation", async () => {
  const code = 'function onStart(id) return cbs("{{trigger_id}}") end';
  const first = await runScripted(code, {
    chat: { message: [] } as never,
    triggerId: "trigger-a",
    mode: "start",
  });
  const second = await runScripted(code, {
    chat: { message: [] } as never,
    triggerId: "trigger-b",
    mode: "start",
  });

  expect(first.res).toBe("trigger-a");
  expect(second.res).toBe("trigger-b");
});

test("keeps Lua CBS on the generation target for simple snapshots", async () => {
  const result = await runScripted(
    'function onStart(id) return cbs("{{char}}") end',
    {
      char: { type: "simple", name: "Snapshot" } as never,
      chat: { message: [] } as never,
      chatTarget: { characterId: "target-room", chatId: "target-chat" },
      mode: "start",
    },
  );

  expect(result.res).toBe("Target Room");
});

test("persists a user message added by Lua", async () => {
  commitMessages.mockClear();
  const chat = { id: "chat-1", message: [] } as never;

  await runScripted(
    'function onStart(id) addChat(id, "user", "persist me") end',
    { char: {} as never, chat, mode: "start" },
  );

  expect(commitMessages).toHaveBeenCalledOnce();
  expect(commitMessages).toHaveBeenCalledWith(
    "chat-1",
    [{ role: "user", data: "persist me" }],
    [],
  );
});

test("does not persist when Lua only reads chat messages", async () => {
  commitMessages.mockClear();
  const chat = {
    id: "chat-1",
    message: [{ role: "user", data: "hello" }],
  } as never;

  await runScripted("function onStart(id) getChatData(id, 0) end", {
    char: {} as never,
    chat,
    mode: "start",
  });

  expect(commitMessages).not.toHaveBeenCalled();
});

test("does not persist when Lua sets a chat message to the same value", async () => {
  commitMessages.mockClear();
  const chat = {
    id: "chat-1",
    message: [{ role: "char", data: "same text" }],
  } as never;

  await runScripted(
    `
      function onStart(id)
        local msg = getChat(id, 0)
        setChat(id, 0, msg.data)
      end
    `,
    { char: {} as never, chat, mode: "start" },
  );

  expect(commitMessages).not.toHaveBeenCalled();
});

test("preserves message metadata when Lua replaces the full chat", async () => {
  commitMessages.mockClear();
  const chat: any = {
    id: "chat-1",
    message: [
      {
        role: "char",
        data: "before",
        chatId: "message-1",
        time: 123,
        name: "Narrator",
        generationInfo: { model: "test-model" },
      },
    ],
  } as never;

  await runScripted(
    `
      function onStart(id)
        local full = getFullChat(id)
        full[1].data = "after"
        setFullChat(id, full)
      end
    `,
    { char: {} as never, chat, mode: "start" },
  );

  expect(chat.message[0]).toMatchObject({
    role: "char",
    data: "after",
    chatId: "message-1",
    time: 123,
    name: "Narrator",
    generationInfo: { model: "test-model" },
  });
  expect(commitMessages).toHaveBeenCalledWith("chat-1", chat.message, [
    "message-1",
  ]);
});

test("checks module button triggers when character triggers are missing", async () => {
  moduleTriggers.mockClear();

  await expect(
    runLuaButtonTrigger(
      {
        type: "simple",
        chaId: "char-1",
        customscript: [],
        triggerscript: undefined,
      } as never,
      "module-button",
    ),
  ).resolves.toBeUndefined();

  expect(moduleTriggers).toHaveBeenCalledOnce();
});

test("resolves module edit triggers against the explicit character", async () => {
  moduleTriggers.mockClear();
  moduleTriggers.mockReturnValue([]);
  const char = {
    type: "character",
    chaId: "char-a",
    name: "Alpha",
    triggerscript: [],
  } as never;

  const target = {
    characterId: "target-room",
    chatId: "target-chat",
  };
  await expect(
    runLuaEditTrigger(char, "editoutput", "hello", undefined, target),
  ).resolves.toBe("hello");
  expect(moduleTriggers).toHaveBeenCalledWith(
    char,
    undefined,
    databaseState.value.characters[0].chats[0],
    { onePerModule: true },
  );
});

test("pins Lua module button actions to the clicked chat target", async () => {
  commitMessages.mockClear();
  moduleTriggers.mockReset();
  setChatVarMock.mockClear();

  const targetChat = { id: "target-chat", message: [] as any[] };
  const otherChat = { id: "other-chat", message: [] as any[] };
  databaseState.value = {
    characters: [
      {
        type: "character",
        chaId: "target-room",
        name: "Target Room",
        chatPage: 1,
        chats: [targetChat, otherChat],
        triggerscript: [],
      },
    ],
  } as any;
  currentChatState.value = otherChat as any;
  moduleTriggers.mockReturnValue([
    {
      effect: [
        {
          type: "triggerlua",
          code: `
            function onButtonClick(id, button)
              if button == "target-button" then
                setState(id, "button-state", { ok = true })
                addChat(id, "user", "target chat only")
              end
            end
          `,
        },
      ],
      lowLevelAccess: false,
    },
  ] as never);

  const target = { characterId: "target-room", chatId: "target-chat" };
  const result = await runLuaButtonTrigger(
    {
      type: "simple",
      chaId: "snapshot",
      customscript: [],
      triggerscript: undefined,
    } as never,
    "target-button",
    target,
  );

  expect(result.chat).toBe(targetChat);
  expect(targetChat.message).toEqual([
    { role: "user", data: "target chat only" },
  ]);
  expect(otherChat.message).toEqual([]);
  expect(moduleTriggers).toHaveBeenCalledWith(
    databaseState.value.characters[0],
    undefined,
    targetChat,
  );
  expect(setChatVarMock).toHaveBeenCalledWith(
    "__button-state",
    expect.any(String),
    target,
  );
  expect(commitMessages).toHaveBeenCalledWith(
    "target-chat",
    targetChat.message,
    [],
  );

  moduleTriggers.mockReset();
  databaseState.value = {
    characters: [
      {
        type: "character",
        chaId: "target-room",
        name: "Target Room",
        chats: [{ id: "target-chat", message: [] }],
      },
    ],
  } as any;
  currentChatState.value = { message: [] } as any;
});

test("runs module button actions that read lorebooks before character details hydrate", async () => {
  commitMessages.mockClear();
  moduleTriggers.mockReset();
  moduleLorebooks.mockReset();

  databaseState.value = {
    characters: [
      {
        type: undefined,
        chatPage: 0,
        chats: [{ localLore: [] }],
        globalLore: undefined,
      },
    ],
  } as any;
  currentChatState.value = { id: "chat-1", message: [] } as any;
  moduleLorebooks.mockReturnValue([
    {
      sourceModuleId: "choice-module",
      lorebook: { comment: "ChoiceModule.actions", content: "module action" },
    },
  ] as never);
  moduleTriggers.mockReturnValue([
    {
      effect: [
        {
          type: "triggerlua",
          code: `
            function onButtonClick(id, button)
              local books = getLoreBooks(id, "ChoiceModule.actions")
              if button == "module-button" and #books > 0 then
                addChat(id, "user", "module button worked")
              end
            end
          `,
        },
      ],
      lowLevelAccess: false,
    },
  ] as never);

  const result = await runLuaButtonTrigger(
    {
      type: "simple",
      chaId: "char-1",
      customscript: [],
      triggerscript: undefined,
    } as never,
    "module-button",
  );

  expect(result.chat.message).toEqual([
    { role: "user", data: "module button worked" },
  ]);
  expect(commitMessages).toHaveBeenCalledOnce();

  moduleTriggers.mockReset();
  moduleLorebooks.mockReset();
  databaseState.value = { characters: [] } as any;
  currentChatState.value = { message: [] } as any;
});

test("evicts least recently used idle scripting engines", async () => {
  lowSpecModeState.value = true;
  const logSpy = vi.spyOn(console, "log");
  const code = "function onStart() return true end";

  try {
    for (let i = 0; i < 5; i++) {
      await runScripted(code, {
        char: {} as never,
        chat: { message: [] } as never,
        mode: `memory-cache-${i}`,
      });
    }

    logSpy.mockClear();
    await runScripted(code, {
      char: {} as never,
      chat: { message: [] } as never,
      mode: "memory-cache-0",
    });

    expect(logSpy).toHaveBeenCalledWith(
      "Creating new Lua engine for mode:",
      "memory-cache-0",
    );
  } finally {
    lowSpecModeState.value = false;
    logSpy.mockRestore();
  }
});

test("Lua author notes read the shared source and respect permission, conflicts and previews", async () => {
  const note = {
    id: "shared",
    name: "Shared",
    updatedAt: 0,
    contentHash: "read-hash",
    getContent: vi.fn(async () => "shared raw"),
    setContent: vi.fn(),
  };
  const lookup = vi.spyOn(globalAuthorNoteStore, "get").mockResolvedValue(note);
  const permission = vi
    .spyOn(globalAuthorNoteStore, "getAllowScriptWrite")
    .mockResolvedValue(false);
  const write = vi
    .spyOn(globalAuthorNoteStore, "setScriptContent")
    .mockResolvedValue(undefined);
  const chat = {
    message: [],
    note: "local retained",
    globalAuthorNoteId: "shared",
  } as never;
  const code = `onStart = async(function(id)
    local raw = getAuthorsNote(id)
    local written = setAuthorsNote(id, "changed")
    return raw .. ":" .. tostring(written)
  end)
  listenEdit("editDisplay", async(function(id, text)
    setAuthorsNote(id, "preview")
    return text
  end))`;
  try {
    expect(
      (await runScripted(code, { char: {} as never, chat, mode: "start" })).res,
    ).toBe("shared raw:false");
    expect(write).not.toHaveBeenCalled();
    permission.mockResolvedValue(true);
    expect(
      (await runScripted(code, { char: {} as never, chat, mode: "start" })).res,
    ).toBe("shared raw:true");
    expect(write).toHaveBeenLastCalledWith(note, "changed");
    write.mockRejectedValueOnce(new AuthorNoteError("conflict"));
    expect(
      (await runScripted(code, { char: {} as never, chat, mode: "start" })).res,
    ).toBe("shared raw:false");
    write.mockClear();
    await runScripted(code, {
      char: {} as never,
      chat,
      mode: "editDisplay",
      data: "preview",
    });
    expect(write).not.toHaveBeenCalled();
    expect((chat as any).note).toBe("local retained");
    lookup.mockResolvedValue(null);
    expect(
      (await runScripted(code, { char: {} as never, chat, mode: "start" })).res,
    ).toBe(":false");
  } finally {
    lookup.mockRestore();
    permission.mockRestore();
    write.mockRestore();
  }
});

test("author note triggers read raw text and gate shared writes, including previews", async () => {
  const { runTrigger } = await import("./triggers");
  const note = {
    id: "shared",
    name: "Shared",
    updatedAt: 0,
    contentHash: "read-hash",
    getContent: vi.fn(async () => "shared raw"),
    setContent: vi.fn(),
  };
  const lookup = vi.spyOn(globalAuthorNoteStore, "get").mockResolvedValue(note);
  const permission = vi
    .spyOn(globalAuthorNoteStore, "getAllowScriptWrite")
    .mockResolvedValue(false);
  const write = vi
    .spyOn(globalAuthorNoteStore, "setScriptContent")
    .mockResolvedValue(undefined);
  const character = {
    type: "character",
    chats: [],
    triggerscript: [
      {
        comment: "shared note",
        type: "start",
        conditions: [],
        effect: [
          { type: "v2GetAuthorNote", outputVar: "read", indent: 0 },
          {
            type: "v2SetAuthorNote",
            value: "changed",
            valueType: "value",
            indent: 0,
          },
        ],
      },
    ],
  } as unknown as import("../storage/database/schema").character;
  const makeChat = () =>
    ({
      message: [],
      note: "local retained",
      globalAuthorNoteId: "shared",
    }) as unknown as import("../storage/database/schema").Chat;
  try {
    const blocked = await runTrigger(character, "start", { chat: makeChat() });
    expect(blocked?.chat.scriptstate?.$read).toBe("shared raw");
    expect(blocked?.chat.note).toBe("local retained");
    expect(write).not.toHaveBeenCalled();
    permission.mockResolvedValue(true);
    await runTrigger(character, "start", { chat: makeChat() });
    expect(write).toHaveBeenLastCalledWith(note, "changed");
    write.mockRejectedValueOnce(new AuthorNoteError("conflict"));
    await expect(
      runTrigger(character, "start", { chat: makeChat() }),
    ).resolves.toBeTruthy();
    write.mockClear();
    const preview = await runTrigger(character, "start", {
      chat: makeChat(),
      displayMode: true,
      tempVars: {},
    });
    expect(preview?.tempVars.read).toBe("shared raw");
    expect(write).not.toHaveBeenCalled();
    character.triggerscript![0].type = "display";
    const display = await runTrigger(character, "display", {
      chat: makeChat(),
      displayMode: true,
      tempVars: {},
    });
    expect(display?.tempVars.read).toBe("shared raw");
    expect(write).not.toHaveBeenCalled();
  } finally {
    lookup.mockRestore();
    permission.mockRestore();
    write.mockRestore();
  }
});

test("passes submitted form fields to Lua without changing the selected chat target", async () => {
  setChatVarMock.mockClear();
  const chat = { id: "form-chat", message: [] } as never;
  const target = { characterId: "form-room", chatId: "form-chat" };
  await runScripted(
    `
    function onFormSubmit(id, key, meta)
      local form = json.decode(meta)
      setChatVar(id, "submitted", key .. ":" .. form.data.route)
    end
  `,
    {
      char: { type: "character", chaId: "form-room" } as never,
      chat,
      chatTarget: target,
      mode: "onFormSubmit",
      data: "choose",
      meta: { data: { route: "north" } },
    },
  );
  expect(setChatVarMock).toHaveBeenCalledWith(
    "submitted",
    "choose:north",
    target,
  );
});

test("routes Lua axLLM through the requested auxiliary mode", async () => {
  requestChatDataMock.mockClear();
  await runScripted(
    `onStart = async(function(id)
    local result = axLLM(id, {{ role = "user", content = "translate this" }}, false, { mode = "translate" })
  end)`,
    {
      char: { type: "character" } as never,
      chat: { message: [] } as never,
      mode: "start",
      lowLevelAccess: true,
    },
  );
  expect(requestChatDataMock).toHaveBeenCalledWith(
    expect.objectContaining({
      formated: [{ role: "user", content: "translate this" }],
    }),
    "translate",
  );
});

test("passes Lua axLLM schema and maxTokens to the request", async () => {
  requestChatDataMock.mockClear();
  await runScripted(
    `onStart = async(function(id)
    axLLM(id, {{ role = "user", content = "json please" }}, false, {
      maxTokens = 4096,
      schema = { type = "object", properties = { name = { type = "string" } }, required = { "name" } },
    })
  end)`,
    {
      char: { type: "character" } as never,
      chat: { message: [] } as never,
      mode: "start",
      lowLevelAccess: true,
    },
  );
  const [request] = requestChatDataMock.mock.calls[0] as unknown as [
    { schema: string },
  ];
  expect(request).toMatchObject({ maxTokens: 4096, extractJson: "" });
  expect(JSON.parse(request.schema)).toEqual({
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
  });
});

test("rejects invalid Lua axLLM request options without calling the model", async () => {
  requestChatDataMock.mockClear();
  await runScripted(
    `onStart = async(function(id)
    local a = axLLM(id, {{ role = "user", content = "x" }}, false, { maxTokens = 1.5 })
    local b = axLLM(id, {{ role = "user", content = "x" }}, false, { schema = "not json" })
    setChatVar(id, "result", tostring(a.success) .. "|" .. a.result .. "|" .. b.result)
  end)`,
    {
      char: { type: "character" } as never,
      chat: { message: [] } as never,
      mode: "start",
      lowLevelAccess: true,
    },
  );
  expect(requestChatDataMock).not.toHaveBeenCalled();
  expect(setChatVarMock).toHaveBeenCalledWith(
    "result",
    "false|Error: maxTokens must be a positive integer|Error: schema must be a JSON Schema object",
    undefined,
  );
});
