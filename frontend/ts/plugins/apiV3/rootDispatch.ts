import { z } from "zod";
import type {
  AfterRequestReplacer,
  ChatOutputListener,
  EditFunction,
  ReplacerFunction,
} from "./hooks";
import type { CallbackFunction, DeserializedRpcValue } from "./rpcTypes";
import {
  afterTtsResultSchema,
  beforeTtsResultSchema,
  buttonRequestSchema,
  chatListenerModeSchema,
  chatPanelOptionsSchema,
  colorSchemeSchema,
  customTextThemeSchema,
  fetchNativeArgsSchema,
  globalFetchArgsMetaSchema,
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
  parseGlobalFetchArgs,
  parseJsonToRpcPayload,
  parsePluginDatabaseArg,
  parseRpcArg,
  readTokenizerCallback,
  toOpaqueRpcValue,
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

const nullishStringSchema = z.string().nullish();
const numberArraySchema = z.array(z.number());

/**
 * Validates and returns a guest callback function from deserialized RPC args.
 * 역직렬화된 RPC 인자에서 게스트 콜백 함수를 검증해 반환함.
 */
function requireCallback(
  arg: DeserializedRpcValue | undefined,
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
    return parseRpcArg(result, nullishStringSchema);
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
    return parseRpcArg(result, openAIChatListSchema);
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
    return parseRpcArg(result, stringSchema);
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
  const mode = parseRpcArg(args[0], replacerModeSchema);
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
  const name = parseRpcArg(args[0], stringSchema);
  const cb = requireCallback(args[1], "provider");
  const rawOptions = parseRpcArg(args[2], providerOptionsSchema);
  const tokenizerFunc = readTokenizerCallback(args[2]);
  const options =
    rawOptions || tokenizerFunc
      ? {
          ...rawOptions,
          ...(tokenizerFunc
            ? {
                tokenizerFunc: async (content: string) =>
                  parseRpcArg(await tokenizerFunc(content), numberArraySchema),
              }
            : {}),
        }
      : undefined;
  api.addProvider(
    name,
    async (arg, abortSignal) =>
      parseRpcArg(await cb(arg, abortSignal), providerResultSchema),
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
  const info = parseRpcArg(args[0], mcpModuleArgSchema);
  const getToolList = requireCallback(args[1], "getToolList");
  const callTool = requireCallback(args[2], "callTool");
  return api.registerMCP(
    info,
    async () => parseRpcArg(await getToolList(), mcpToolListSchema),
    async (toolName, content) =>
      parseRpcArg(
        await callTool(toolName, parseJsonToRpcPayload(content)),
        mcpToolCallResultSchema,
      ),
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
      parseRpcArg(args[0], stringSchema),
      parseGlobalFetchArgs(args[1], globalFetchArgsMetaSchema),
    ),
  nativeFetch: (api, args) =>
    api.nativeFetch(
      parseRpcArg(args[0], stringSchema),
      parseRpcArg(args[1], fetchNativeArgsSchema),
    ),
  getChar: (api) => api.getChar(),
  setChar: (api, args) =>
    api.setChar(parseRpcArg(args[0], rpcLegacyCharacterSchema)),

  // Provider, TTS & hook registration
  addProvider: dispatchAddProvider,
  addTTSPreprocessor: (api, args) => {
    const cb = requireCallback(args[0], "callback");
    api.addTTSPreprocessor(async (ctx) =>
      parseRpcArg(await cb(ctx), beforeTtsResultSchema),
    );
  },
  addTTSPostprocessor: (api, args) => {
    const cb = requireCallback(args[0], "callback");
    api.addTTSPostprocessor(async (ctx) =>
      parseRpcArg(await cb(ctx), afterTtsResultSchema),
    );
  },
  addRisuScriptHandler: (api, args) =>
    api.addRisuScriptHandler(
      parseRpcArg(args[0], scriptModeSchema),
      getScriptHandlerWrapper(requireCallback(args[1], "callback")),
    ),
  removeRisuScriptHandler: (api, args) =>
    api.removeRisuScriptHandler(
      parseRpcArg(args[0], scriptModeSchema),
      getScriptHandlerWrapper(requireCallback(args[1], "callback")),
    ),
  addRisuReplacer: (api, args) => callReplacerMethod(api, args, true),
  removeRisuReplacer: (api, args) => callReplacerMethod(api, args, false),
  addRisuChatListener: (api, args) =>
    api.addRisuChatListener(
      parseRpcArg(args[0], chatListenerModeSchema),
      getChatListenerWrapper(requireCallback(args[1], "callback")),
    ),
  removeRisuChatListener: (api, args) =>
    api.removeRisuChatListener(
      parseRpcArg(args[0], chatListenerModeSchema),
      getChatListenerWrapper(requireCallback(args[1], "callback")),
    ),

  // Database, asset & appearance accessors
  setDatabaseLite: (api, args) =>
    api.setDatabaseLite(parsePluginDatabaseArg(args[0], pluginDatabaseLiteSchema)),
  setDatabase: (api, args) =>
    api.setDatabase(parsePluginDatabaseArg(args[0], pluginDatabaseSchema)),
  loadPlugins: (api) => api.loadPlugins(),
  readImage: (api, args) => api.readImage(parseRpcArg(args[0], stringSchema)),
  readInlay: (api, args) => api.readInlay(parseRpcArg(args[0], stringSchema)),
  saveAsset: (api, args) =>
    api.saveAsset(parseRpcArg(args[0], uint8ArraySchema)),
  getDatabase: (api, args) =>
    api.getDatabase(parseRpcArg(args[0], includeOnlySchema)),
  installPlugin: (api, args) =>
    api.installPlugin(parseRpcArg(args[0], installablePluginListSchema)),
  changeColorScheme: (api, args) =>
    api.changeColorScheme(parseRpcArg(args[0], stringSchema)),
  setColorScheme: (api, args) =>
    api.setColorScheme(parseRpcArg(args[0], colorSchemeSchema)),
  getColorScheme: (api) => api.getColorScheme(),
  changeTextTheme: (api, args) =>
    api.changeTextTheme(parseRpcArg(args[0], stringSchema)),
  setCustomTextTheme: (api, args) =>
    api.setCustomTextTheme(parseRpcArg(args[0], customTextThemeSchema)),
  getTextTheme: (api) => api.getTextTheme(),
  getArg: (api, args) => api.getArg(parseRpcArg(args[0], stringSchema)),
  setArg: (api, args) =>
    api.setArg(
      parseRpcArg(args[0], stringSchema),
      parseRpcArg(args[1], stringOrNumberSchema),
    ),

  // Character & chat accessors
  getArgument: (api, args) =>
    api.getArgument(parseRpcArg(args[0], stringSchema)),
  setArgument: (api, args) =>
    api.setArgument(
      parseRpcArg(args[0], stringSchema),
      parseRpcArg(args[1], stringSchema),
    ),
  parseRisuChat: (api, args) =>
    api.parseRisuChat(
      parseRpcArg(args[0], stringSchema),
      parseRpcArg(args[1], parseRisuChatOptionsSchema),
    ),
  getCurrentLorebookEntries: (api) => api.getCurrentLorebookEntries(),
  sendChat: (api, args) => api.sendChat(parseRpcArg(args[0], stringSchema)),
  getCharacterFromIndex: (api, args) =>
    api.getCharacterFromIndex(parseRpcArg(args[0], numberSchema)),
  setCharacterToIndex: (api, args) =>
    api.setCharacterToIndex(
      parseRpcArg(args[0], snapshotTargetSchema),
      parseRpcArg(args[1], rpcLegacyCharacterSchema),
    ),
  getChatFromIndex: (api, args) =>
    api.getChatFromIndex(
      parseRpcArg(args[0], numberSchema),
      parseRpcArg(args[1], numberSchema),
    ),
  setChatToIndex: (api, args) =>
    api.setChatToIndex(
      parseRpcArg(args[0], snapshotTargetSchema),
      parseRpcArg(args[1], snapshotTargetSchema),
      parseRpcArg(args[2], rpcLegacyChatSchema),
    ),
  getCurrentCharacterIndex: (api) => api.getCurrentCharacterIndex(),
  getCurrentChatIndex: (api) => api.getCurrentChatIndex(),
  getCharacter: (api) => api.getCharacter(),
  setCharacter: (api, args) =>
    api.setCharacter(parseRpcArg(args[0], rpcLegacyCharacterSchema)),

  // Container accessors
  showContainer: (api, args) =>
    api.showContainer(parseRpcArg(args[0], optionalStringSchema)),
  hideContainer: (api) => api.hideContainer(),
  getRootDocument: (api) => api.getRootDocument(),

  // UI, MCP, logging & observer accessors
  registerSetting: (api, args) => {
    const cb = requireCallback(args[1], "callback");
    return api.registerSetting(
      parseRpcArg(args[0], stringSchema),
      () => cb().then(() => undefined),
      parseRpcArg(args[2], optionalStringSchema),
      parseRpcArg(args[3], iconTypeSchema),
      parseRpcArg(args[4], optionalStringSchema),
    );
  },
  registerBodyIntercepter: (api, args) => {
    const cb = requireCallback(args[0], "callback");
    return api.registerBodyIntercepter((body, type) => cb(body, type));
  },
  unregisterBodyIntercepter: (api, args) =>
    api.unregisterBodyIntercepter(parseRpcArg(args[0], stringSchema)),
  registerButton: (api, args) => {
    const cb = requireCallback(args[1], "callback");
    return api.registerButton(parseRpcArg(args[0], buttonRequestSchema), () => {
      void cb();
    });
  },
  setChatPanel: (api, args) =>
    api.setChatPanel(
      parseRpcArg(args[0], stringOrNullSchema),
      parseRpcArg(args[1], chatPanelOptionsSchema),
    ),
  unregisterUIPart: (api, args) =>
    api.unregisterUIPart(parseRpcArg(args[0], stringSchema)),
  registerMCP: dispatchRegisterMcp,
  unregisterMCP: (api, args) =>
    api.unregisterMCP(parseRpcArg(args[0], stringSchema)),
  log: (api, args) => api.log(parseRpcArg(args[0], stringSchema)),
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
  alert: (api, args) => api.alert(parseRpcArg(args[0], stringSchema)),
  alertConfirm: (api, args) =>
    api.alertConfirm(parseRpcArg(args[0], stringSchema)),
  alertError: (api, args) =>
    api.alertError(parseRpcArg(args[0], stringSchema)),

  // Info & internal storage accessors
  getRuntimeInfo: (api) => api.getRuntimeInfo(),
  getLocalPluginStorage: (api) => api.getLocalPluginStorage(),
  checkCharOrder: (api) => api.checkCharOrder(),
  requestPluginPermission: (api, args) =>
    api.requestPluginPermission(parseRpcArg(args[0], stringSchema)),
  _getOldKeys: (api) => api._getOldKeys(),
  _getPropertiesForInitialization: (api) =>
    api._getPropertiesForInitialization(),
  _getPluginStorage: (api, args) =>
    api._getPluginStorage(parseRpcArg(args[0], stringSchema)),
  _setPluginStorage: (api, args) =>
    api._setPluginStorage(
      parseRpcArg(args[0], stringSchema),
      toOpaqueRpcValue(args[1]),
    ),
  _removePluginStorage: (api, args) =>
    api._removePluginStorage(parseRpcArg(args[0], stringSchema)),
  _clearPluginStorage: (api) => api._clearPluginStorage(),
  _keyPluginStorage: (api, args) =>
    api._keyPluginStorage(parseRpcArg(args[0], numberSchema)),
  _keysPluginStorage: (api) => api._keysPluginStorage(),
  _lengthPluginStorage: (api) => api._lengthPluginStorage(),
  _getSafeLocalStorage: (api, args) =>
    api._getSafeLocalStorage(parseRpcArg(args[0], stringSchema)),
  _setSafeLocalStorage: (api, args) =>
    api._setSafeLocalStorage(
      parseRpcArg(args[0], stringSchema),
      parseRpcArg(args[1], stringSchema),
    ),
  _removeSafeLocalStorage: (api, args) =>
    api._removeSafeLocalStorage(parseRpcArg(args[0], stringSchema)),
  _clearSafeLocalStorage: (api) => api._clearSafeLocalStorage(),
  _keySafeLocalStorage: (api, args) =>
    api._keySafeLocalStorage(parseRpcArg(args[0], numberSchema)),
  _keysSafeLocalStorage: (api) => api._keysSafeLocalStorage(),
  _lengthSafeLocalStorage: (api) => api._lengthSafeLocalStorage(),

  // Translation cache & alias accessors
  searchTranslationCache: (api, args) =>
    api.searchTranslationCache(parseRpcArg(args[0], stringSchema)),
  getTranslationCache: (api, args) =>
    api.getTranslationCache(parseRpcArg(args[0], stringSchema)),
  _getAliases: (api) => api._getAliases(),

  // LLM & channel IPC accessors
  runLLMModel: (api, args) =>
    api.runLLMModel(parseRpcArg(args[0], runLlmOptionsSchema)),
  addPluginChannelListener: (api, args) =>
    api.addPluginChannelListener(
      parseRpcArg(args[0], stringSchema),
      (message, context) => {
        const cb = requireCallback(args[1], "callback");
        const result = cb(message, context);
        return result.then(() => undefined);
      },
    ),
  postPluginChannelMessage: (api, args) =>
    api.postPluginChannelMessage(
      parseRpcArg(args[0], stringSchema),
      parseRpcArg(args[1], stringSchema),
      toOpaqueRpcValue(args[2]),
    ),
  saveSecretHeader: (api, args) =>
    api.saveSecretHeader(
      parseRpcArg(args[0], stringSchema),
      parseRpcArg(args[1], stringOrStringArraySchema),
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
  if (!ROOT_DISPATCH_MAP.has(method)) return { found: false };
  const handler = ROOT_DISPATCH_MAP.get(method);
  if (typeof handler !== "function") return { found: false };
  return foundHostResult(handler(api, args));
}
