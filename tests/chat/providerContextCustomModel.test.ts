import { afterEach, expect, test } from "vitest";
import { prepareBrowserProviderContext } from "src/ts/process/request/providerContextAdapter";
import { LLMFlags, LLMFormat, LLMTokenizer } from "src/ts/model/modellist";
import { resolveOpenAIRequestModel } from "@risuai/chat-core/openAIProvider.ts";
import {
  resetSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import { openInMemorySqlStorage } from "../storage/helpers/sqliteStorage.ts";

afterEach(async () => {
  await resetSqlStorage();
});

test("prepareBrowserProviderContext resolves xcustom model internalId, format, and flags from SQL settings", async () => {
  const { storage, close } = await openInMemorySqlStorage();
  const customId = "xcustom:::e3765963-fb83-49f5-a2bc-8796dd26519e";
  await storage.setting.set("customModels", [
    {
      id: customId,
      internalId: "gpt-4o-mini",
      url: "https://example.test/v1/chat/completions",
      format: LLMFormat.OpenAICompatible,
      tokenizer: LLMTokenizer.Tiktoken,
      key: "sk-custom-key",
      name: "Custom Mini",
      params: "",
      flags: [LLMFlags.hasImageInput],
    },
  ]);
  const preset = await storage.preset.create("Default");
  await storage.preset.update(preset.id, {
    aiModel: customId,
    subModel: customId,
  });
  await storage.preset.active.set(preset.id);
  setSqlStorageForTesting(storage);

  try {
    const { prepared } = await prepareBrowserProviderContext(
      { formated: [], bias: {} },
      "submodel",
    );

    expect(prepared.aiModel).toBe(customId);
    expect(prepared.modelInfo.internalID).toBe("gpt-4o-mini");
    expect(prepared.modelInfo.format).toBe(LLMFormat.OpenAICompatible);
    expect(prepared.modelInfo.flags).toContain(LLMFlags.hasImageInput);
    expect(prepared.customURL).toBe("https://example.test/v1/chat/completions");
    expect(prepared.key).toBe("sk-custom-key");
    expect(
      resolveOpenAIRequestModel({
        aiModel: prepared.aiModel,
        requestModel: prepared.aiModel,
        internalID: prepared.modelInfo.internalID,
      }),
    ).toBe("gpt-4o-mini");
  } finally {
    close();
  }
});

test("prepareBrowserProviderContext falls back to custom model name when internalId is empty", async () => {
  const { storage, close } = await openInMemorySqlStorage();
  const customId = "xcustom:::fallback-name-model";
  await storage.setting.set("customModels", [
    {
      id: customId,
      internalId: "",
      url: "https://example.test/v1/messages",
      format: LLMFormat.Anthropic,
      tokenizer: LLMTokenizer.Claude,
      key: "sk-ant-key",
      name: "claude-sonnet-custom",
      params: "",
      flags: [],
    },
  ]);
  const preset = await storage.preset.create("Anthropic Custom");
  await storage.preset.update(preset.id, {
    aiModel: customId,
    subModel: customId,
  });
  await storage.preset.active.set(preset.id);
  setSqlStorageForTesting(storage);

  try {
    const { prepared } = await prepareBrowserProviderContext(
      { formated: [], bias: {} },
      "model",
    );

    expect(prepared.modelInfo.internalID).toBe("claude-sonnet-custom");
    expect(prepared.modelInfo.format).toBe(LLMFormat.Anthropic);
  } finally {
    close();
  }
});
