import {
  customProviderStore,
  pluginV2,
  type PluginV2ProviderArgument,
  type PluginV2ProviderOptions,
} from "../../plugins.svelte";
import {
  runWithPluginPermission,
  type PluginPermission,
} from "../pluginPermissionCache";
import * as m from "src/paraglide/messages";
import { get } from "svelte/store";
import {
  LLMFlags,
  LLMFormat,
  LLMProvider,
  LLMTokenizer,
  type LLMModel,
} from "src/ts/model/types";
import { customV3ProviderMetaStore } from "../providerStore";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin", "api"]);

type PluginV3ProviderOptions = PluginV2ProviderOptions & { model?: LLMModel };
type ProviderFunction = (
  arg: PluginV2ProviderArgument,
  abortSignal?: AbortSignal,
) => Promise<{
  success: boolean;
  content: string | ReadableStream<string>;
}>;

/**
 * Builds the identity fields of a plugin provider model.
 * 플러그인 제공자 모델의 식별 필드를 생성함.
 *
 * @param name - Provider name. 제공자 이름.
 * @param options - Provider options. 제공자 옵션.
 * @returns Identity fields for the model. 모델의 식별 필드.
 */
function providerModelIdentity(
  name: string,
  options?: PluginV3ProviderOptions,
) {
  return {
    id: `pluginmodel:::${name}`,
    ...providerModelNames(name, options),
    internalID: options?.model?.internalID ?? `pluginmodel:::${name}`,
  };
}

/**
 * Builds the display name fields of a plugin provider model.
 * 플러그인 제공자 모델의 표시 이름 필드를 생성함.
 *
 * @param name - Provider name fallback. 제공자 이름 폴백.
 * @param options - Provider options. 제공자 옵션.
 * @returns Display name fields for the model. 모델의 표시 이름 필드.
 */
function providerModelNames(
  name: string,
  options?: PluginV3ProviderOptions,
) {
  return {
    name: options?.model?.name ?? name,
    shortName: options?.model?.shortName ?? name,
    fullName: options?.model?.fullName ?? name,
  };
}

/**
 * Builds the capability fields of a plugin provider model.
 * 플러그인 제공자 모델의 기능 필드를 생성함.
 *
 * @param options - Provider options. 제공자 옵션.
 * @returns Capability fields for the model. 모델의 기능 필드.
 */
function providerModelCapabilities(options?: PluginV3ProviderOptions) {
  return {
    provider: LLMProvider.AsIs,
    format: LLMFormat.Plugin,
    flags: options?.model?.flags ?? [LLMFlags.hasFullSystemPrompt],
    parameters: options?.model?.parameters ?? [
      "temperature",
      "top_p",
      "frequency_penalty",
      "presence_penalty",
      "repetition_penalty",
      "min_p",
      "top_a",
      "top_k",
      "thinking_tokens",
    ],
    tokenizer: options?.model?.tokenizer ?? LLMTokenizer.Unknown,
  };
}

/**
 * Builds the `LLMModel` metadata exposed for a plugin provider.
 * 플러그인 제공자에 노출할 `LLMModel` 메타데이터를 생성함.
 *
 * @param name - Provider name. 제공자 이름.
 * @param options - Provider options. 제공자 옵션.
 * @returns Model metadata for the provider. 제공자의 모델 메타데이터.
 */
function buildPluginProviderModel(
  name: string,
  options?: PluginV3ProviderOptions,
): LLMModel {
  return {
    ...providerModelIdentity(name, options),
    ...providerModelCapabilities(options),
  };
}

/**
 * Registers a provider function and its options in the plugin stores.
 * 플러그인 스토어에 제공자 함수와 옵션을 등록함.
 *
 * @param name - Provider name. 제공자 이름.
 * @param func - Provider implementation. 제공자 구현.
 * @param options - Provider options. 제공자 옵션.
 * @param getPermission - Permission checker. 권한 검사기.
 */
function wrapProviderStreamWithCleanup(
  stream: ReadableStream<string>,
  onDone: () => void,
): ReadableStream<string> {
  let cleaned = false;
  const finish = () => {
    if (cleaned) return;
    cleaned = true;
    onDone();
  };
  const reader = stream.getReader();
  return new ReadableStream<string>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finish();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        finish();
        controller.error(err);
      }
    },
    async cancel(reason) {
      finish();
      await reader.cancel(reason).catch(() => {});
    },
  });
}

function registerProviderEntry(
  name: string,
  func: ProviderFunction,
  options: PluginV3ProviderOptions | undefined,
  getPermission: (
    permission: PluginPermission,
    reconfirm?: boolean | "periodically",
  ) => Promise<boolean>,
  activeProviderChatIds?: string[],
): void {
  const releaseProviderChatId = (chatId: string) => {
    if (!activeProviderChatIds) return;
    const idx = activeProviderChatIds.lastIndexOf(chatId);
    if (idx !== -1) activeProviderChatIds.splice(idx, 1);
  };
  const provs = get(customProviderStore);
  provs.push(name);
  pluginV2.providers.set(name, (arg, abortSignal, context) => {
    return runWithPluginPermission(
      () => getPermission("provider", "periodically"),
      async () => {
        //mode is overridden to v3, due to vulnerabilities using mode.
        //Alternative to mode will be added in future
        arg.mode = "v3";
        const chatId = context?.chatId;
        if (chatId && activeProviderChatIds) activeProviderChatIds.push(chatId);
        let deferredRelease = false;
        try {
          const res = await func(arg, abortSignal);
          if (chatId && activeProviderChatIds && res?.content instanceof ReadableStream) {
            deferredRelease = true;
            return {
              ...res,
              content: wrapProviderStreamWithCleanup(res.content, () =>
                releaseProviderChatId(chatId),
              ),
            };
          }
          return res;
        } finally {
          if (chatId && !deferredRelease) {
            releaseProviderChatId(chatId);
          }
        }
      },
      {
        success: false,
        content: m.providerPermissionDenied(),
      },
    );
  });
  pluginV2.providerOptions.set(name, options ?? {});
  customProviderStore.set(provs);
}

export function createProviderApi(
  getPermission: (
    permission: PluginPermission,
    reconfirm?: boolean | "periodically",
  ) => Promise<boolean>,
  activeProviderChatIds?: string[],
) {
  return {
    addProvider: (
      name: string,
      func: ProviderFunction,
      options?: PluginV3ProviderOptions,
    ) => {
      logger.debug("adding provider: {name}", { name });
      console.warn(
        `[WARN] addProvider is a powerful API that can potentially be unsafe if used incorrectly. addProvider's functionality might be limited or changed in future updates to ensure security. please use other APIs if possible.`,
      );
      registerProviderEntry(
        name,
        func,
        options,
        getPermission,
        activeProviderChatIds,
      );
      customV3ProviderMetaStore.push(buildPluginProviderModel(name, options));
    },
  };
}
