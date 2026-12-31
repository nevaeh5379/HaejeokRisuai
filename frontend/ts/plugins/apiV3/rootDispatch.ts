import { z } from "zod";
import type {
  AfterRequestReplacer,
  ChatOutputListener,
  EditFunction,
  ReplacerFunction,
} from "./hooks";
import {
  rpcPayloadSchema,
  type CallbackFunction,
  type DeserializedRpcValue,
} from "./rpcTypes";
import {
  afterTtsResultSchema,
  beforeTtsResultSchema,
  buttonRequestSchema,
  chatListenerModeSchema,
  chatPanelOptionsSchema,
  colorSchemeSchema,
  customTextThemeSchema,
  fetchNativeArgsSchema,
  globalFetchArgsSchema,
  iconTypeSchema,
  includeOnlySchema,
  installablePluginListSchema,
  mcpModuleArgSchema,
  mcpToolCallResultSchema,
  mcpToolListSchema,
  numberSchema,
  openAIChatListSchema,
  optionalStringSchema,
  parseRisuChatOptionsSchema,
  pluginDatabaseLiteSchema,
  pluginDatabaseSchema,
  providerOptionsSchema,
  providerResultSchema,
  replacerModeSchema,
  rpcLegacyCharacterSchema,
  rpcLegacyChatSchema,
  runLlmOptionsSchema,
  scriptModeSchema,
  snapshotTargetSchema,
  stringOrNullSchema,
  stringOrNumberSchema,
  stringOrStringArraySchema,
  stringSchema,
  uint8ArraySchema,
} from "./rootDispatchSchemas";
import {
  foundHostResult,
  type HostCallOutcome,
} from "../boundaries/rpc";
import type { PluginV3Api } from "./v3.svelte";

type RootMethodResult = HostCallOutcome;
type RootMethodHandler = (
  api: PluginV3Api,
  args: readonly DeserializedRpcValue[],
) => ReturnType<PluginV3Api[keyof PluginV3Api]>;

const scriptHandlerWrappers = new WeakMap<CallbackFunction, EditFunction>();
const beforeReplacerWrappers = new WeakMap<
  CallbackFunction,
  ReplacerFunction
>();
const afterReplacerWrappers = new WeakMap<
  CallbackFunction,
  AfterRequestReplacer
>();
const chatListenerWrappers = new WeakMap<
  CallbackFunction,
  ChatOutputListener
>();

/**
 * Validates and returns a guest callback function from deserialized RPC args.
 * 역직렬화된 RPC 인자에서 게스트 콜백 함수를 검증해 반환함.
 */
function requireCallback(
  arg: DeserializedRpcValue,
  label: string,
): CallbackFunction {
  if (typeof arg !== "function") {
    throw new TypeError(`Expected callback function for ${label}`);
  }
  return arg;
}

/**
 * Returns a stable `EditFunction` wrapper for a guest script handler callback.
 * 게스트 스크립트 핸들러 콜백에 대해 안정적인 `EditFunction` 래퍼를 반환함.
 */
function getScriptHandlerWrapper(cb: CallbackFunction): EditFunction {
  const existing = scriptHandlerWrappers.get(cb);
  if (existing) return existing;
  const wrapped: EditFunction = async (content) => {
    const result = await cb(content);
    return z.string().nullish().parse(result);
  };
  scriptHandlerWrappers.set(cb, wrapped);
  return wrapped;
}

/**
 * Returns a stable `ReplacerFunction` wrapper for a `beforeRequest` callback.
 * `beforeRequest` 콜백에 대해 안정적인 `ReplacerFunction` 래퍼를 반환함.
 */
function getBeforeReplacerWrapper(cb: CallbackFunction): ReplacerFunction {
  const existing = beforeReplacerWrappers.get(cb);
  if (existing) return existing;
  const wrapped: ReplacerFunction = async (content, type) => {
    const result = await cb(content, type);
    return openAIChatListSchema.parse(result);
  };
  beforeReplacerWrappers.set(cb, wrapped);
  return wrapped;
}

/**
 * Returns a stable `AfterRequestReplacer` wrapper for an `afterRequest` callback.
 * `afterRequest` 콜백에 대해 안정적인 `AfterRequestReplacer` 래퍼를 반환함.
 */
function getAfterReplacerWrapper(cb: CallbackFunction): AfterRequestReplacer {
  const existing = afterReplacerWrappers.get(cb);
  if (existing) return existing;
  const wrapped: AfterRequestReplacer = async (content, type) => {
    const result = await cb(content, type);
    return stringSchema.parse(result);
  };
  afterReplacerWrappers.set(cb, wrapped);
  return wrapped;
}

/**
 * Returns a stable `ChatOutputListener` wrapper for a chat output callback.
 * 채팅 출력 콜백에 대해 안정적인 `ChatOutputListener` 래퍼를 반환함.
 */
function getChatListenerWrapper(cb: CallbackFunction): ChatOutputListener {
  const existing = chatListenerWrappers.get(cb);
  if (existing) return existing;
  const wrapped: ChatOutputListener = async (arg) => {
    await cb(arg);
  };
  chatListenerWrappers.set(cb, wrapped);
  return wrapped;
}

/**
 * Registers or removes a plugin replacer preserving wrapper identity.
 * 래퍼 동일성을 유지하며 플러그인 리플레이서를 등록하거나 제거함.
 */
function callReplacerMethod(
  api: PluginV3Api,
  args: readonly DeserializedRpcValue[],
  add: boolean,
): void {
  const mode = replacerModeSchema.parse(args[0]);
  const cb = requireCallback(args[1], "callback");
  if (mode === "beforeRequest") {
    const wrapper = getBeforeReplacerWrapper(cb);
    if (add) void api.addRisuReplacer(mode, wrapper);
    else api.removeRisuReplacer(mode, wrapper);
    return;
  }
  const wrapper = getAfterReplacerWrapper(cb);
  if (add) void api.addRisuReplacer(mode, wrapper);
  else api.removeRisuReplacer(mode, wrapper);
}

/**
 * Dispatches `addProvider` with validated options and a wrapped provider callback.
 * 검증된 옵션과 래핑된 제공자 콜백으로 `addProvider`를 호출함.
 */
function dispatchAddProvider(
  api: PluginV3Api,
  args: readonly DeserializedRpcValue[],
): void {
  const name = stringSchema.parse(args[0]);
  const cb = requireCallback(args[1], "provider");
  const rawOptions = providerOptionsSchema.parse(args[2]);
  const tokenizerFunc =
    typeof args[2] === "object" &&
    args[2] !== null &&
    "tokenizerFunc" in args[2] &&
    typeof args[2].tokenizerFunc === "function"
      ? args[2].tokenizerFunc
      : undefined;
  const options =
    rawOptions || tokenizerFunc
      ? {
          ...rawOptions,
          ...(tokenizerFunc
            ? {
                tokenizerFunc: async (content: string) =>
                  z.array(z.number()).parse(await tokenizerFunc(content)),
              }
            : {}),
        }
      : undefined;
  api.addProvider(
    name,
    async (arg, abortSignal) =>
      providerResultSchema.parse(await cb(arg, abortSignal)),
    options,
  );
}

/**
 * Dispatches `registerMCP` with validated metadata and wrapped tool callbacks.
 * 검증된 메타데이터와 래핑된 도구 콜백으로 `registerMCP`를 호출함.
 */
function dispatchRegisterMcp(
  api: PluginV3Api,
  args: readonly DeserializedRpcValue[],
): Promise<void> {
  const info = mcpModuleArgSchema.parse(args[0]);
  const getToolList = requireCallback(args[1], "getToolList");
  const callTool = requireCallback(args[2], "callTool");
  return api.registerMCP(
    info,
    async () => mcpToolListSchema.parse(await getToolList()),
    async (toolName, content) =>
      mcpToolCallResultSchema.parse(await callTool(toolName, content)),
  );
}

/**
 * Compile-time exhaustive dispatch table for every `PluginV3Api` root method.
 * 모든 `PluginV3Api` 루트 메서드를 컴파일 시점에 빠짐없이 검증하는 디스패치 테이블.
 */
const ROOT_DISPATCH_TABLE = {
  // Fetch & legacy char accessors
  risuFetch: (api, args) =>
    api.risuFetch(
      stringSchema.parse(args[0]),
      globalFetchArgsSchema.parse(args[1]),
    ),
  nativeFetch: (api, args) =>
    api.nativeFetch(
      stringSchema.parse(args[0]),
      fetchNativeArgsSchema.parse(args[1]),
    ),
  getChar: (api) => api.getChar(),
  setChar: (api, args) => api.setChar(rpcLegacyCharacterSchema.parse(args[0])),

  // Provider registration
  addProvider: dispatchAddProvider,

  // Hook accessors
  addTTSPreprocessor: (api, args) => {
    const cb = requireCallback(args[0], "callback");
    api.addTTSPreprocessor(async (ctx) =>
      beforeTtsResultSchema.parse(await cb(ctx)),
    );
  },
  addTTSPostprocessor: (api, args) => {
    const cb = requireCallback(args[0], "callback");
    api.addTTSPostprocessor(async (ctx) =>
      afterTtsResultSchema.parse(await cb(ctx)),
    );
  },
  addRisuScriptHandler: (api, args) =>
    api.addRisuScriptHandler(
      scriptModeSchema.parse(args[0]),
      getScriptHandlerWrapper(requireCallback(args[1], "callback")),
    ),
  removeRisuScriptHandler: (api, args) =>
    api.removeRisuScriptHandler(
      scriptModeSchema.parse(args[0]),
      getScriptHandlerWrapper(requireCallback(args[1], "callback")),
    ),
  addRisuReplacer: (api, args) => callReplacerMethod(api, args, true),
  removeRisuReplacer: (api, args) => callReplacerMethod(api, args, false),
  addRisuChatListener: (api, args) =>
    api.addRisuChatListener(
      chatListenerModeSchema.parse(args[0]),
      getChatListenerWrapper(requireCallback(args[1], "callback")),
    ),
  removeRisuChatListener: (api, args) =>
    api.removeRisuChatListener(
      chatListenerModeSchema.parse(args[0]),
      getChatListenerWrapper(requireCallback(args[1], "callback")),
    ),

  // Database, asset & appearance accessors
  setDatabaseLite: (api, args) =>
    api.setDatabaseLite(pluginDatabaseLiteSchema.parse(args[0])),
  setDatabase: (api, args) =>
    api.setDatabase(pluginDatabaseSchema.parse(args[0])),
  loadPlugins: (api) => api.loadPlugins(),
  readImage: (api, args) => api.readImage(stringSchema.parse(args[0])),
  readInlay: (api, args) => api.readInlay(stringSchema.parse(args[0])),
  saveAsset: (api, args) => api.saveAsset(uint8ArraySchema.parse(args[0])),
  getDatabase: (api, args) =>
    api.getDatabase(includeOnlySchema.parse(args[0])),
  installPlugin: (api, args) =>
    api.installPlugin(installablePluginListSchema.parse(args[0])),
  changeColorScheme: (api, args) =>
    api.changeColorScheme(stringSchema.parse(args[0])),
  setColorScheme: (api, args) =>
    api.setColorScheme(colorSchemeSchema.parse(args[0])),
  getColorScheme: (api) => api.getColorScheme(),
  changeTextTheme: (api, args) =>
    api.changeTextTheme(stringSchema.parse(args[0])),
  setCustomTextTheme: (api, args) =>
    api.setCustomTextTheme(customTextThemeSchema.parse(args[0])),
  getTextTheme: (api) => api.getTextTheme(),
  getArg: (api, args) => api.getArg(stringSchema.parse(args[0])),
  setArg: (api, args) =>
    api.setArg(
      stringSchema.parse(args[0]),
      stringOrNumberSchema.parse(args[1]),
    ),

  // Character & chat accessors
  getArgument: (api, args) => api.getArgument(stringSchema.parse(args[0])),
  setArgument: (api, args) =>
    api.setArgument(stringSchema.parse(args[0]), stringSchema.parse(args[1])),
  parseRisuChat: (api, args) =>
    api.parseRisuChat(
      stringSchema.parse(args[0]),
      parseRisuChatOptionsSchema.parse(args[1]),
    ),
  getCurrentLorebookEntries: (api) => api.getCurrentLorebookEntries(),
  sendChat: (api, args) => api.sendChat(stringSchema.parse(args[0])),
  getCharacterFromIndex: (api, args) =>
    api.getCharacterFromIndex(numberSchema.parse(args[0])),
  setCharacterToIndex: (api, args) =>
    api.setCharacterToIndex(
      snapshotTargetSchema.parse(args[0]),
      rpcLegacyCharacterSchema.parse(args[1]),
    ),
  getChatFromIndex: (api, args) =>
    api.getChatFromIndex(numberSchema.parse(args[0])),
  setChatToIndex: (api, args) =>
    api.setChatToIndex(
      snapshotTargetSchema.parse(args[0]),
      snapshotTargetSchema.parse(args[1]),
      rpcLegacyChatSchema.parse(args[2]),
    ),
  getCurrentCharacterIndex: (api) => api.getCurrentCharacterIndex(),
  getCurrentChatIndex: (api) => api.getCurrentChatIndex(),
  getCharacter: (api) => api.getCharacter(),
  setCharacter: (api, args) =>
    api.setCharacter(rpcLegacyCharacterSchema.parse(args[0])),

  // Container accessors
  showContainer: (api, args) =>
    api.showContainer(optionalStringSchema.parse(args[0])),
  hideContainer: (api) => api.hideContainer(),
  getRootDocument: (api) => api.getRootDocument(),

  // UI, MCP, logging & observer accessors
  registerSetting: (api, args) => {
    const cb = requireCallback(args[1], "callback");
    return api.registerSetting(
      stringSchema.parse(args[0]),
      () => cb(),
      optionalStringSchema.parse(args[2]),
      iconTypeSchema.parse(args[3]),
      optionalStringSchema.parse(args[4]),
    );
  },
  registerBodyIntercepter: (api, args) => {
    const cb = requireCallback(args[0], "callback");
    return api.registerBodyIntercepter((body, type) => cb(body, type));
  },
  unregisterBodyIntercepter: (api, args) =>
    api.unregisterBodyIntercepter(stringSchema.parse(args[0])),
  registerButton: (api, args) => {
    const cb = requireCallback(args[1], "callback");
    return api.registerButton(buttonRequestSchema.parse(args[0]), () => {
      void cb();
    });
  },
  setChatPanel: (api, args) =>
    api.setChatPanel(
      stringOrNullSchema.parse(args[0]),
      chatPanelOptionsSchema.parse(args[1]),
    ),
  unregisterUIPart: (api, args) =>
    api.unregisterUIPart(stringSchema.parse(args[0])),
  registerMCP: dispatchRegisterMcp,
  unregisterMCP: (api, args) => api.unregisterMCP(stringSchema.parse(args[0])),
  log: (api, args) => api.log(stringSchema.parse(args[0])),
  createMutationObserver: (api, args) => {
    const cb = requireCallback(args[0], "callback");
    return api.createMutationObserver((mutations) => {
      void cb(mutations);
    });
  },
  onUnload: (api, args) => {
    const cb = requireCallback(args[0], "callback");
    api.onUnload(() => {
      void cb();
    });
  },

  // Fetch log & alert accessors
  getFetchLogs: (api) => api.getFetchLogs(),
  alert: (api, args) => api.alert(stringSchema.parse(args[0])),
  alertConfirm: (api, args) => api.alertConfirm(stringSchema.parse(args[0])),
  alertError: (api, args) => api.alertError(stringSchema.parse(args[0])),

  // Info & internal storage accessors
  getRuntimeInfo: (api) => api.getRuntimeInfo(),
  getLocalPluginStorage: (api) => api.getLocalPluginStorage(),
  checkCharOrder: (api) => api.checkCharOrder(),
  requestPluginPermission: (api, args) =>
    api.requestPluginPermission(stringSchema.parse(args[0])),
  _getOldKeys: (api) => api._getOldKeys(),
  _getPropertiesForInitialization: (api) =>
    api._getPropertiesForInitialization(),
  _getPluginStorage: (api, args) =>
    api._getPluginStorage(stringSchema.parse(args[0])),
  _setPluginStorage: (api, args) =>
    api._setPluginStorage(stringSchema.parse(args[0]), args[1]),
  _removePluginStorage: (api, args) =>
    api._removePluginStorage(stringSchema.parse(args[0])),
  _clearPluginStorage: (api) => api._clearPluginStorage(),
  _keyPluginStorage: (api, args) =>
    api._keyPluginStorage(numberSchema.parse(args[0])),
  _keysPluginStorage: (api) => api._keysPluginStorage(),
  _lengthPluginStorage: (api) => api._lengthPluginStorage(),
  _getSafeLocalStorage: (api, args) =>
    api._getSafeLocalStorage(stringSchema.parse(args[0])),
  _setSafeLocalStorage: (api, args) =>
    api._setSafeLocalStorage(
      stringSchema.parse(args[0]),
      stringSchema.parse(args[1]),
    ),
  _removeSafeLocalStorage: (api, args) =>
    api._removeSafeLocalStorage(stringSchema.parse(args[0])),
  _clearSafeLocalStorage: (api) => api._clearSafeLocalStorage(),
  _keySafeLocalStorage: (api, args) =>
    api._keySafeLocalStorage(numberSchema.parse(args[0])),
  _keysSafeLocalStorage: (api) => api._keysSafeLocalStorage(),
  _lengthSafeLocalStorage: (api) => api._lengthSafeLocalStorage(),

  // Translation cache & alias accessors
  searchTranslationCache: (api, args) =>
    api.searchTranslationCache(stringSchema.parse(args[0])),
  getTranslationCache: (api, args) =>
    api.getTranslationCache(stringSchema.parse(args[0])),
  _getAliases: (api) => api._getAliases(),

  // LLM & channel IPC accessors
  runLLMModel: (api, args) =>
    api.runLLMModel(runLlmOptionsSchema.parse(args[0])),
  addPluginChannelListener: (api, args) =>
    api.addPluginChannelListener(
      stringSchema.parse(args[0]),
      (message, context) => {
        const cb = requireCallback(args[1], "callback");
        const result = cb(rpcPayloadSchema.parse(message), context);
        return result.then(() => undefined);
      },
    ),
  postPluginChannelMessage: (api, args) =>
    api.postPluginChannelMessage(
      stringSchema.parse(args[0]),
      stringSchema.parse(args[1]),
      args[2],
    ),
  saveSecretHeader: (api, args) =>
    api.saveSecretHeader(
      stringSchema.parse(args[0]),
      stringOrStringArraySchema.parse(args[1]),
    ),
} satisfies Record<keyof PluginV3Api, RootMethodHandler>;

const ROOT_DISPATCH_MAP: ReadonlyMap<string, RootMethodHandler> = new Map(
  Object.entries(ROOT_DISPATCH_TABLE),
);

/**
 * Invokes a known Plugin V3 root API method through the exhaustive dispatch map.
 * 완전 검증된 디스패치 맵을 통해 알려진 Plugin V3 루트 API 메서드를 호출함.
 *
 * @param api - Concrete Plugin V3 API instance. 구체적인 Plugin V3 API 인스턴스.
 * @param method - Root method name sent by the guest. 게스트가 보낸 루트 메서드 이름.
 * @param args - Deserialized RPC arguments. 역직렬화된 RPC 인자.
 * @returns Found flag with return value, or not-found. 찾음 여부와 반환 값.
 */
export function invokeRootMethod(
  api: PluginV3Api,
  method: string,
  args: readonly DeserializedRpcValue[],
): RootMethodResult {
  const handler = ROOT_DISPATCH_MAP.get(method);
  if (!handler) return { found: false };
  return foundHostResult(handler(api, args));
}
