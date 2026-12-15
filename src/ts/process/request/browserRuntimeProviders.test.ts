import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addFetchLog,
  getFetchData,
} from "src/ts/globalApi.svelte";
import { getV2PluginAPIs, pluginV2 } from "src/ts/plugins/plugins.svelte";
import { requestPlugin } from "./browserRuntimeProviders";
import type { RequestDataArgumentExtended } from "./requestContracts";

function makeRequestArg(
  overrides: Partial<RequestDataArgumentExtended> = {},
): RequestDataArgumentExtended {
  return {
    formated: [{ role: "user", content: "hello" }],
    bias: {},
    biasString: [],
    aiModel: "pluginmodel:::test-log-provider",
    mode: "model",
    maxTokens: 128,
    chatId: "chat-log-test-1",
    ...overrides,
  } as RequestDataArgumentExtended;
}

describe("requestPlugin fetch log attribution", () => {
  afterEach(() => {
    pluginV2.providers.delete("test-log-provider");
    pluginV2.providerOptions.delete("test-log-provider");
    vi.restoreAllMocks();
  });

  it("passes chatId context into plugin provider so real fetch logs match getFetchData(chatId)", async () => {
    let receivedChatId: string | undefined;
    pluginV2.providers.set(
      "test-log-provider",
      async (_arg, _signal, context) => {
        receivedChatId = context?.chatId;
        addFetchLog({
          url: "https://provider.example.com/v1/chat/completions",
          body: { messages: [{ role: "user", content: "hello" }] },
          response: { choices: [{ message: { content: "hi" } }], usage: { prompt_tokens_details: { cached_tokens: 512 } } },
          success: true,
          chatId: context?.chatId,
        });
        return { success: true, content: "hi" };
      },
    );

    const res = await requestPlugin(makeRequestArg({ chatId: "chat-real-log" }));
    expect(res.type).toBe("success");
    expect(receivedChatId).toBe("chat-real-log");

    const log = getFetchData("chat-real-log");
    expect(log).not.toBeNull();
    expect(log?.url).toBe("https://provider.example.com/v1/chat/completions");
    expect(log?.response).toContain("cached_tokens");
  });

  it("records a fallback fetch log when a plugin returns without calling nativeFetch or risuFetch", async () => {
    pluginV2.providers.set("test-log-provider", async () => {
      return { success: true, content: "direct plugin output" };
    });

    const res = await requestPlugin(
      makeRequestArg({ chatId: "chat-fallback-log" }),
    );
    expect(res.type).toBe("success");

    const log = getFetchData("chat-fallback-log");
    expect(log).not.toBeNull();
    expect(log?.url).toBe("plugin://test-log-provider");
    expect(log?.response).toBe("direct plugin output");
  });

  it("propagates active chatId to nativeFetch inside getV2PluginAPIs addProvider", async () => {
    const apis = getV2PluginAPIs();
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    apis.addProvider("test-log-provider", async () => {
      const r = await apis.nativeFetch("https://api.example.com/v1/test", {
        method: "POST",
        body: JSON.stringify({ hello: "world" }),
      });
      return { success: true, content: await r.text() };
    });

    const res = await requestPlugin(
      makeRequestArg({ chatId: "chat-v2-native-fetch" }),
    );
    expect(res.type).toBe("success");

    const log = getFetchData("chat-v2-native-fetch");
    expect(log).not.toBeNull();
    expect(log?.url).toBe("https://api.example.com/v1/test");
    expect(log?.body).toContain("hello");
  });
});
