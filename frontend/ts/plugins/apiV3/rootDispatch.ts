import { z } from "zod";
import type { RpcArg } from "./rpcTypes";
import type { PluginV3Api } from "./v3.svelte";

type RootMethodResult = { found: true; value: unknown } | { found: false };
type RootMethodHandler = (api: PluginV3Api, args: readonly RpcArg[]) => unknown;

const stringSchema = z.string();
const numberSchema = z.number();
const optionalStringSchema = z.string().optional();
const stringOrNumberSchema = z.union([z.string(), z.number()]);
const stringOrStringArraySchema = z.union([z.string(), z.array(z.string())]);
const includeOnlySchema = z
  .union([z.array(z.string()), z.literal("all")])
  .optional();
const chatPanelOptionsSchema = z
  .object({ id: z.string().optional(), className: z.string().optional() })
  .optional();
const stringOrNullSchema = z.string().nullable();

const fnSchema = z.function();

/**
 * Invokes a typed Plugin V3 API method with dynamic RPC arguments.
 * 동적 RPC 인자로 타입이 지정된 Plugin V3 API 메서드를 호출함.
 */
function invokeApiFn(
  target: PluginV3Api,
  method: object,
  args: readonly RpcArg[],
): unknown {
  const fn = fnSchema.parse(method);
  const result: unknown = Reflect.apply(fn, target, [...args]);
  return result;
}

/**
 * Validates and returns a function argument from RPC arguments.
 * RPC 인자에서 함수 인자를 검증하여 반환함.
 */
function requireCallback(
  arg: RpcArg,
  label: string,
): (...args: RpcArg[]) => unknown {
  if (typeof arg !== "function") {
    throw new TypeError(`Expected callback function for ${label}`);
  }
  const fn = fnSchema.parse(arg);
  return (...args: RpcArg[]) => {
    const result: unknown = Reflect.apply(fn, undefined, args);
    return result;
  };
}

/**
 * Compile-time exhaustive dispatch table for every `PluginV3Api` root method.
 * 모든 `PluginV3Api` 루트 메서드를 컴파일 시점에 빠짐없이 검증하는 디스패치 테이블.
 */
const ROOT_DISPATCH_TABLE = {
  // Fetch & legacy char accessors
  risuFetch: (api, args) => invokeApiFn(api, api.risuFetch, args),
  nativeFetch: (api, args) => invokeApiFn(api, api.nativeFetch, args),
  getChar: (api) => api.getChar(),
  setChar: (api, args) => invokeApiFn(api, api.setChar, args),

  // Provider registration
  addProvider: (api, args) => invokeApiFn(api, api.addProvider, args),

  // Hook accessors
  addTTSPreprocessor: (api, args) =>
    invokeApiFn(api, api.addTTSPreprocessor, args),
  addTTSPostprocessor: (api, args) =>
    invokeApiFn(api, api.addTTSPostprocessor, args),
  addRisuScriptHandler: (api, args) =>
    invokeApiFn(api, api.addRisuScriptHandler, args),
  removeRisuScriptHandler: (api, args) =>
    invokeApiFn(api, api.removeRisuScriptHandler, args),
  addRisuReplacer: (api, args) =>
    invokeApiFn(api, api.addRisuReplacer, args),
  removeRisuReplacer: (api, args) =>
    invokeApiFn(api, api.removeRisuReplacer, args),
  addRisuChatListener: (api, args) =>
    invokeApiFn(api, api.addRisuChatListener, args),
  removeRisuChatListener: (api, args) =>
    invokeApiFn(api, api.removeRisuChatListener, args),

  // Database, asset & appearance accessors
  setDatabaseLite: (api, args) =>
    invokeApiFn(api, api.setDatabaseLite, args),
  setDatabase: (api, args) => invokeApiFn(api, api.setDatabase, args),
  loadPlugins: (api, args) => invokeApiFn(api, api.loadPlugins, args),
  readImage: (api, args) => api.readImage(stringSchema.parse(args[0])),
  readInlay: (api, args) => api.readInlay(stringSchema.parse(args[0])),
  saveAsset: (api, args) =>
    api.saveAsset(z.instanceof(Uint8Array).parse(args[0])),
  getDatabase: (api, args) =>
    api.getDatabase(includeOnlySchema.parse(args[0])),
  installPlugin: (api, args) => invokeApiFn(api, api.installPlugin, args),
  changeColorScheme: (api, args) =>
    api.changeColorScheme(stringSchema.parse(args[0])),
  setColorScheme: (api, args) => invokeApiFn(api, api.setColorScheme, args),
  getColorScheme: (api) => api.getColorScheme(),
  changeTextTheme: (api, args) =>
    api.changeTextTheme(stringSchema.parse(args[0])),
  setCustomTextTheme: (api, args) =>
    invokeApiFn(api, api.setCustomTextTheme, args),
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
  parseRisuChat: (api, args) => invokeApiFn(api, api.parseRisuChat, args),
  getCurrentLorebookEntries: (api) => api.getCurrentLorebookEntries(),
  sendChat: (api, args) => api.sendChat(stringSchema.parse(args[0])),
  getCharacterFromIndex: (api, args) =>
    api.getCharacterFromIndex(numberSchema.parse(args[0])),
  setCharacterToIndex: (api, args) =>
    invokeApiFn(api, api.setCharacterToIndex, args),
  getChatFromIndex: (api, args) =>
    api.getChatFromIndex(numberSchema.parse(args[0])),
  setChatToIndex: (api, args) => invokeApiFn(api, api.setChatToIndex, args),
  getCurrentCharacterIndex: (api) => api.getCurrentCharacterIndex(),
  getCurrentChatIndex: (api) => api.getCurrentChatIndex(),
  getCharacter: (api) => api.getCharacter(),
  setCharacter: (api, args) => invokeApiFn(api, api.setCharacter, args),

  // Container accessors
  showContainer: (api, args) =>
    api.showContainer(optionalStringSchema.parse(args[0])),
  hideContainer: (api) => api.hideContainer(),
  getRootDocument: (api) => api.getRootDocument(),

  // UI, MCP, logging & observer accessors
  registerSetting: (api, args) =>
    invokeApiFn(api, api.registerSetting, args),
  registerBodyIntercepter: (api, args) =>
    invokeApiFn(api, api.registerBodyIntercepter, args),
  unregisterBodyIntercepter: (api, args) =>
    api.unregisterBodyIntercepter(stringSchema.parse(args[0])),
  registerButton: (api, args) => invokeApiFn(api, api.registerButton, args),
  setChatPanel: (api, args) =>
    api.setChatPanel(
      stringOrNullSchema.parse(args[0]),
      chatPanelOptionsSchema.parse(args[1]),
    ),
  unregisterUIPart: (api, args) =>
    api.unregisterUIPart(stringSchema.parse(args[0])),
  registerMCP: (api, args) => invokeApiFn(api, api.registerMCP, args),
  unregisterMCP: (api, args) => api.unregisterMCP(stringSchema.parse(args[0])),
  log: (api, args) => api.log(stringSchema.parse(args[0])),
  createMutationObserver: (api, args) =>
    api.createMutationObserver(requireCallback(args[0], "callback")),
  onUnload: (api, args) =>
    api.onUnload(requireCallback(args[0], "callback")),

  // Fetch log & alert accessors
  getFetchLogs: (api) => api.getFetchLogs(),
  alert: (api, args) => api.alert(stringSchema.parse(args[0])),
  alertConfirm: (api, args) => api.alertConfirm(stringSchema.parse(args[0])),
  alertError: (api, args) => api.alertError(stringSchema.parse(args[0])),

  // Info & internal storage accessors
  getRuntimeInfo: (api) => api.getRuntimeInfo(),
  getLocalPluginStorage: (api) => api.getLocalPluginStorage(),
  checkCharOrder: (api, args) => invokeApiFn(api, api.checkCharOrder, args),
  requestPluginPermission: (api, args) =>
    api.requestPluginPermission(stringSchema.parse(args[0])),
  _getOldKeys: (api) => api._getOldKeys(),
  _getPropertiesForInitialization: (api) =>
    api._getPropertiesForInitialization(),
  _getPluginStorage: (api, args) =>
    api._getPluginStorage(stringSchema.parse(args[0])),
  _setPluginStorage: (api, args) =>
    invokeApiFn(api, api._setPluginStorage, args),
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
  runLLMModel: (api, args) => invokeApiFn(api, api.runLLMModel, args),
  addPluginChannelListener: (api, args) =>
    api.addPluginChannelListener(
      stringSchema.parse(args[0]),
      (message, context) => {
        const cb = requireCallback(args[1], "callback");
        const result = cb(message, context);
        if (result instanceof Promise) {
          return result.then(() => undefined);
        }
        return undefined;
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
  args: readonly RpcArg[],
): RootMethodResult {
  const handler = ROOT_DISPATCH_MAP.get(method);
  if (!handler) return { found: false };
  return { found: true, value: handler(api, args) };
}
