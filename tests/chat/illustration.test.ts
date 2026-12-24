// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import {
  applyIllustrationAction,
  buildIllustrationPrompt,
  DEFAULT_ILLUSTRATION_SETTINGS,
  findIllustrationMarkers,
  fitIllustrationPrompt,
  parseIllustrationSettings,
  prepareIllustrations,
  resolveIllustrationSettings,
  type Illustration,
  type IllustrationMessage,
  type IllustrationPromptMessage,
} from "../../shared/protocol/src/illustration.ts";
import {
  readIllustrationHistory,
  readIllustrationMessage,
} from "../../shared/protocol/src/illustrationStorage.ts";
import { createIllustrationStorageView } from "../../backend/runtimes/node/executors/illustrationExecutor.ts";
import { createIllustrationImages } from "../../backend/runtimes/node/executors/illustrationImages.ts";
import { decodeIllustrationTagResponse } from "../../backend/runtimes/node/executors/illustrationTagResponse.ts";
import { generateWithComfyUi } from "../../shared/protocol/src/imageGenerationProviders.ts";
import { buildImageGenerationSettings } from "../../backend/runtimes/node/executors/imageGenerationSettings.ts";
import type { ImageGenerationRuntime } from "../../shared/protocol/src/imageGeneration.ts";

const countChars = (messages: IllustrationPromptMessage[]): Promise<number> =>
  Promise.resolve(
    messages.reduce((sum, entry) => sum + entry.content.length, 0),
  );

function makeSlot(id: string): Illustration {
  return {
    id,
    token: `{{illustration::${id}}}`,
    status: "queued",
    version: 1,
    sourceHash: "h",
    executor: "app",
    runId: "run-1",
  };
}

async function seedIllustrationChat(
  storage: SqliteStorage,
  chatId: string,
  targetMessage: IllustrationMessage,
): Promise<void> {
  await storage.commit({
    baseRevision: 0,
    root: { upserts: [], deletes: [] },
    characters: [
      {
        id: "char-1",
        position: 0,
        data: { type: "character", name: "Lady", firstMessage: "Welcome" },
      },
    ],
    chats: [
      {
        id: chatId,
        characterId: "char-1",
        position: 0,
        data: { name: "Tea Chat", note: "" },
      },
    ],
    chatManifests: [{ characterId: "char-1", ids: [chatId] }],
    messages: [
      {
        id: "msg-1",
        chatId,
        position: 0,
        data: { role: "user", data: "Pour some tea.", time: 1000 },
      },
      {
        id: "msg-2",
        chatId,
        position: 1,
        data: {
          role: "char",
          data: targetMessage.data,
          illustrations: targetMessage.illustrations,
          time: 2000,
        },
      },
    ],
    messageManifests: [{ chatId, ids: ["msg-1", "msg-2"] }],
  });
}

test("consolidates recent chat history and current scene into a single user turn", async () => {
  const settings = resolveIllustrationSettings({
    recentMessages: 4,
    includeDescription: true,
    includePersona: true,
  });
  const history: IllustrationMessage[] = [
    { role: "user", data: "Hello there!" },
    { role: "char", data: "<think>secret</think>She smiled under the rain." },
    { role: "user", data: "{{inlay::old-id}}   " },
  ];
  const message: IllustrationMessage = {
    role: "char",
    data: "She opened her umbrella. {{illustration::slot-1}} Later they walked home.",
  };

  const built = buildIllustrationPrompt({
    settings,
    history,
    message,
    item: makeSlot("slot-1"),
    context: {
      description: "Silver-haired noblewoman",
      persona: "Traveler in a dark coat",
    },
  });

  const fitted = await fitIllustrationPrompt(built, countChars, 10000, 100);

  expect(fitted).toHaveLength(2);
  expect(fitted.map((m) => m.role)).toEqual(["system", "user"]);
  expect(fitted[0].content).toContain("Character:\nSilver-haired noblewoman");
  expect(fitted[0].content).toContain("Persona:\nTraveler in a dark coat");
  expect(fitted[1].content).toContain("Recent conversation:");
  expect(fitted[1].content).toContain("User:\nHello there!");
  expect(fitted[1].content).toContain("Character:\nShe smiled under the rain.");
  expect(fitted[1].content).not.toContain("secret");
  expect(fitted[1].content).toContain(
    "Current scene (illustrate its final moment):\nShe opened her umbrella.",
  );
  expect(fitted[1].content).not.toContain("Later they walked home.");
});

test("trims oldest history entries first and omits history header when all trimmed", async () => {
  const settings = resolveIllustrationSettings({ recentMessages: 4 });
  const history: IllustrationMessage[] = [
    { role: "user", data: "Oldest turn that should be dropped first" },
    { role: "char", data: "Second turn" },
  ];
  const message: IllustrationMessage = {
    role: "char",
    data: "Final moment {{illustration::slot-2}}",
  };
  const built = buildIllustrationPrompt({
    settings,
    history,
    message,
    item: makeSlot("slot-2"),
    context: {},
  });

  const baseOnlyLength = built.system.content.length + built.currentScene.length;
  const fitted = await fitIllustrationPrompt(
    built,
    countChars,
    baseOnlyLength + 50,
    50,
  );
  expect(fitted).toHaveLength(2);
  expect(fitted[1].content).not.toContain("Recent conversation:");
  expect(fitted[1].content).toBe(built.currentScene);

  await expect(
    fitIllustrationPrompt(built, countChars, baseOnlyLength - 1, 0),
  ).rejects.toThrow(/exceed the submodel context limit/i);
});

test("finds narrative markers while skipping code blocks, inline code, reasoning, and escaped markers", () => {
  const text = [
    "Opening scene. <Illustration>",
    "```",
    "<Illustration>",
    "```",
    "Inline `<Illustration>` and escaped \\<Illustration>.",
    "<think>Plan <Illustration></think>",
    "Closing scene. <Illustration>",
  ].join("\n");

  const positions = findIllustrationMarkers(text);
  expect(positions).toHaveLength(2);
  expect(positions[0]).toBe(text.indexOf("<Illustration>"));
  expect(positions[1]).toBe(text.lastIndexOf("<Illustration>"));
});

test("parses partial settings without overwriting defaults with undefined", () => {
  const parsed = parseIllustrationSettings({
    enabled: true,
    generationCount: "not-a-number",
    recentMessages: 10,
    basePrompt: "masterpiece",
  });
  expect(parsed).toEqual({
    enabled: true,
    recentMessages: 10,
    basePrompt: "masterpiece",
  });
  const resolved = resolveIllustrationSettings(parsed);
  expect(resolved.generationCount).toBe(
    DEFAULT_ILLUSTRATION_SETTINGS.generationCount,
  );
  expect(resolved.enabled).toBe(true);
  expect(resolved.recentMessages).toBe(10);
});

test("applies rewrite and regenerate transitions consistently", () => {
  const message: IllustrationMessage = {
    role: "char",
    data: "Scene {{inlay::img-1}}",
  };
  const item: Illustration = {
    ...makeSlot("slot-1"),
    token: "{{inlay::img-1}}",
    status: "complete",
    executor: "server",
    tags: "1girl, moonlit garden",
    imageId: "img-1",
    imageIds: ["img-1"],
  };

  applyIllustrationAction(item, message, "branch-a", {
    action: "regenerate",
    generationCount: 2,
    selectedImageId: "img-1",
  });
  expect(item.version).toBe(2);
  expect(item.batch?.count).toBe(2);
  expect(
    item.batch?.entries.every((e) => e.tags === "1girl, moonlit garden"),
  ).toBe(true);

  applyIllustrationAction(item, message, "branch-a", {
    action: "rewrite",
    generationCount: 2,
  });
  expect(item.version).toBe(3);
  expect(item.batch).toBeUndefined();
  expect(item.tags).toBeUndefined();
  expect(item.imageTags?.["img-1"]).toBe("1girl, moonlit garden");
});

test("decodes OpenAI, Anthropic, Gemini, and Horde tag responses while skipping thinking blocks", () => {
  expect(
    decodeIllustrationTagResponse({
      choices: [{ message: { content: "1girl, sunset" } }],
    }),
  ).toBe("1girl, sunset");

  expect(
    decodeIllustrationTagResponse({
      content: [
        { type: "thinking", text: "internal reasoning" },
        { type: "text", text: "1boy, library" },
      ],
    }),
  ).toBe("1boy, library");

  expect(
    decodeIllustrationTagResponse({
      candidates: [
        {
          content: {
            parts: [
              { thought: true, text: "hidden thought" },
              { text: "forest, fog" },
            ],
          },
        },
      ],
    }),
  ).toBe("forest, fog");

  expect(
    decodeIllustrationTagResponse({
      generations: [{ text: "castle, starry sky" }],
    }),
  ).toBe("castle, starry sky");
});

describe("illustration SQLite storage view", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("preserves message illustrations and reads bounded history from real SQLite", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-illustration-test-"));
    tempDirs.push(dir);
    const storage = new SqliteStorage(
      createNodeSqliteExecutor(join(dir, "test.sqlite")),
    );
    await storage.init();

    try {
      const chatId = "11111111-1111-4111-8111-111111111111";
      const targetMessage: IllustrationMessage = {
        role: "char",
        data: "A quiet tea room. <Illustration>",
      };
      const slots = prepareIllustrations(
        targetMessage,
        undefined,
        "server",
        "run-1",
      );
      expect(slots).toHaveLength(1);
      await seedIllustrationChat(storage, chatId, targetMessage);

      const view = createIllustrationStorageView(storage);
      const located = await readIllustrationMessage(view, {
        chatId,
        messageId: "msg-2",
      });
      expect(located?.message.illustrations).toHaveLength(1);
      expect(located?.message.illustrations?.[0].id).toBe(slots[0].id);

      const history = await readIllustrationHistory(
        view,
        chatId,
        located?.position ?? 0,
        6,
      );
      expect(history).toHaveLength(1);
      expect(history[0].data).toBe("Pour some tea.");
    } finally {
      await storage.close();
    }
  });
});

test("createIllustrationImages fetchJson reads binary rawResponse without consuming body as JSON", async () => {
  const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
    if (String(url).endsWith("/zip")) {
      return Promise.resolve(
        new Response(zipBytes, {
          status: 200,
          headers: { "content-type": "application/zip" },
        }),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });

  try {
    const images = createIllustrationImages(
      () => ({
        read: () => Promise.resolve(new Uint8Array()),
        write: () => Promise.resolve(),
        remove: () => Promise.resolve(),
      }),
      () => Promise.resolve(),
      () => Promise.resolve(),
    );

    const raw = await images.runtime.fetchJson("https://example.test/zip", {
      rawResponse: true,
    });
    expect(raw.ok).toBe(true);
    expect(raw.data).toEqual(zipBytes);

    const json = await images.runtime.fetchJson("https://example.test/json", {});
    expect(json.ok).toBe(true);
    expect(json.data).toEqual({ ok: true });
  } finally {
    fetchSpy.mockRestore();
  }
});

function buildComfyTestSettings(workflow: string) {
  return buildImageGenerationSettings({
    sdProvider: "comfyui",
    webUiUrl: undefined,
    sdConfig: undefined,
    sdSteps: undefined,
    sdCFG: undefined,
    NAIImgModel: undefined,
    NAIImgConfig: undefined,
    NAIApiKey: undefined,
    NAII2I: undefined,
    NAIImgUrl: undefined,
    dallEQuality: undefined,
    openAIKey: undefined,
    stabilityModel: undefined,
    stabllityStyle: undefined,
    stabilityKey: undefined,
    comfyConfig: {
      workflow,
      posNodeID: "",
      posInputName: "",
      negNodeID: "",
      negInputName: "",
      timeout: 5,
    },
    comfyUiUrl: "http://localhost:8080/comfyui/",
    falModel: undefined,
    falToken: undefined,
    falLora: undefined,
    falLoraScale: undefined,
    ImagenModel: undefined,
    ImagenImageSize: undefined,
    ImagenAspectRatio: undefined,
    ImagenPersonGeneration: undefined,
    google: undefined,
    openaiCompatImage: undefined,
    wavespeedImage: undefined,
  });
}

function createComfyTestRuntime(onSubmit: (prompt: unknown) => void) {
  const fetchJson: ImageGenerationRuntime["fetchJson"] = (_url, options) => {
    onSubmit(options.body?.prompt);
    return Promise.resolve({ ok: true, status: 200, data: { prompt_id: "p1" } });
  };
  const fetchNative: ImageGenerationRuntime["fetchNative"] = (url) => {
    if (url.includes("/history")) {
      const payload = {
        p1: {
          outputs: {
            "17": { images: [{ filename: "a.png", subfolder: "", type: "output" }] },
          },
        },
      };
      return Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
    }
    return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
  };
  const runtime: ImageGenerationRuntime = {
    fetchJson,
    fetchNative,
    readImage: () => Promise.resolve(null),
    resizeReference: () => Promise.resolve(""),
    unzipImage: () => Promise.resolve(""),
  };
  return { runtime, fetchJson, fetchNative };
}

test("generateWithComfyUi preserves class_type, node links, booleans, and nested objects", async () => {
  const workflowJson = JSON.stringify({
    "4": {
      inputs: { allow_compile: true, model: ["86", 0] },
      class_type: "PathchSageAttentionKJ",
    },
    "13": { inputs: { seed: -1 }, class_type: "Seed (rgthree)" },
    "15": {
      inputs: { text: "{{risu_prompt}}", clip: ["86", 1] },
      class_type: "CLIPTextEncode",
    },
    "86": {
      inputs: { loras: { __value__: [{ name: "test", active: true }] } },
      class_type: "Lora Loader (LoraManager)",
    },
  });
  let submittedPrompt: unknown;
  const { runtime, fetchJson, fetchNative } = createComfyTestRuntime(
    (prompt) => {
      submittedPrompt = prompt;
    },
  );

  const result = await generateWithComfyUi({
    db: buildComfyTestSettings(workflowJson),
    runtime,
    fetchJson,
    fetchNative,
    prompt: "1girl, tea room",
    negativePrompt: "lowres",
    currentChar: {},
  });
  expect(result).toBe("data:image/png;base64,AQID");
  expect(submittedPrompt).toMatchObject({
    "4": {
      class_type: "PathchSageAttentionKJ",
      inputs: { allow_compile: true, model: ["86", 0] },
    },
    "15": {
      class_type: "CLIPTextEncode",
      inputs: { text: "1girl, tea room", clip: ["86", 1] },
    },
    "86": {
      class_type: "Lora Loader (LoraManager)",
      inputs: { loras: { __value__: [{ name: "test", active: true }] } },
    },
  });
});
