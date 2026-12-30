import type { JsonValue } from "@risuai/protocol/json.ts";
import { SvelteMap } from "svelte/reactivity";
import { createPluginServices } from "./host/services";
import {
  getPluginDatabase,
  loadPluginScript,
  getPluginArgument,
  setPluginArgument,
  loadPluginCharacter,
  savePluginCharacter,
  loadPluginChat,
  savePluginChat,
  getCurrentCharacterIndex,
  getCurrentChatIndex,
} from "./host/data.svelte";
import { appearanceApi } from "./host/appearance.svelte";
import { pluginChat } from "./host/chat.svelte";
import { createPluginUi } from "./host/ui.svelte";
import { createProviderApi } from "./host/providers";
import {
  SafeDocument,
  SafeMutationObserver,
  clearPluginEventListeners,
  type SafeMutationCallback,
} from "./safeDom";
import type { ChatOutputListener, ReplacerRegistration } from "./hooks";
import {
  getRuntimePlugin,
  handlePluginInstallViaPlugin,
} from "../plugins.svelte";
import type { PluginMetadata } from "@risuai/protocol/domain/pluginTypes.ts";
import { SandboxHost } from "./factory";
import {
  createPluginScriptHashGetter,
  getPluginPermissionKey,
  PluginPermissionSessionCache,
  type PluginPermission,
} from "./pluginPermissionCache";
import { SafeLocalPluginStorage } from "../pluginSafeClass";
import { sleep } from "src/ts/util/util";
import { alertConfirm, alertError, alertNormal } from "src/ts/gui/alert";
import * as m from "src/paraglide/messages";
import { getFetchLogs } from "src/ts/core/globalApi.svelte";
import { checkCharOrder } from "src/ts/character/order";
import { isNodeServer, isTauri } from "src/ts/core/platform";
import {
  registerMCPModule,
  unregisterMCPModule,
} from "src/ts/process/mcp/pluginmcp";
import { getInlayAsset } from "src/ts/process/files/inlays";
import { HypaProcesser } from "src/ts/process/memory/hypamemory";
import { getLLMCache, searchLLMCache } from "src/ts/translator/translator";
import { hasher } from "src/ts/util/hash";
import localforage from "localforage";
import type { ModelModeExtended } from "src/ts/process/request/shared";
import { requestChatDataMain } from "src/ts/process/request/request";
import {
  registerTTSPreprocessor,
  unregisterTTSPreprocessor,
  registerTTSPostprocessor,
  unregisterTTSPostprocessor,
  type BeforeTTSContext,
  type BeforeTTSResult,
  type AfterTTSContext,
  type AfterTTSResult,
  type TTSHookFn,
} from "src/ts/process/tts/ttsHooks";
import { getLogger } from "@logtape/logtape";

export { customV3ProviderMetaStore } from "./providerStore";

const logger = getLogger(["haejeok", "plugin", "api"]);

/*
    V3 API for RisuAI Plugins

    Before adding new APIs here, please check the limitations

    - APIs must be a functions
        - If you want nested objects, first add as a plain function, `_getPluginStorage` for example
            And add it too _getAliases function ({'pluginStorage':{'getItem': '_getPluginStorage', ... }})
            This will make pluginStorage.getItem() work in plugins
        - If you need constants, use _getPropertiesForInitialization to set them up
            For example apiVersion and apiVersionCompatibleWith are set this way,
            Accessable in plugins as risuai.apiVersion
    - APIs must return, or accept as parameters, only the following types:
        - Serializable data (string, number, boolean, null, array, object)
        - Class instances marked with __classType = 'REMOTE_REQUIRED'
        - Callback functions (only as parameters)
        - Note that Class or Callbacks inside arrays or objects are not supported
*/

type PluginChannelCallback = (
  message: unknown,
  context: { sender: string; channel: string },
) => void | Promise<void>;
const pluginChannel = new SvelteMap<string, PluginChannelCallback>();
const pluginUnloadCallbacks: SvelteMap<
  string,
  (() => void | Promise<void>)[]
> = new SvelteMap();

const addPluginUnloadCallback = (
  pluginName: string,
  callback: () => void | Promise<void>,
) => {
  if (!pluginUnloadCallbacks.has(pluginName)) {
    pluginUnloadCallbacks.set(pluginName, []);
  }

  pluginUnloadCallbacks.get(pluginName)?.push(callback);
};

const unloadV3Plugin = async (pluginName: string) => {
  const callbacks = pluginUnloadCallbacks.get(pluginName);
  const instance = v3PluginInstances.find((p) => p.name === pluginName);
  if (instance) {
    const index = v3PluginInstances.findIndex((p) => p.name === pluginName);
    if (index !== -1) v3PluginInstances.splice(index, 1);
  }
  if (callbacks) {
    pluginUnloadCallbacks.delete(pluginName);
    const promises: Promise<void>[] = [];
    for (const callback of callbacks) {
      const result = callback();
      if (result instanceof Promise) promises.push(result);
    }

    await Promise.any([
      Promise.all(promises),
      sleep(1000), //timeout after 1 second
    ]);
  }
  try {
    instance?.host.terminate();
  } catch (error) {
    console.error(`Error terminating plugin ${pluginName}:`, error);
  }
};

const permissionSessionCache = new PluginPermissionSessionCache();
const permissionForage = localforage.createInstance({
  name: "plugin_permissions",
  storeName: "plugin_permissions",
});

/**
 * Returns the consent prompt title for a permission, or null when the
 * permission has no prompt.
 * 권한에 대한 동의 프롬프트 제목을 반환하고, 프롬프트가 없으면 null을 반환함.
 *
 * @param permissionDesc - Permission whose prompt title is requested.
 * @param pluginName - Plugin name substituted into the prompt.
 * @returns Prompt title, or null when there is no prompt.
 * @param permissionDesc - 프롬프트 제목이 필요한 권한.
 * @param pluginName - 프롬프트에 대입할 플러그인 이름.
 * @returns 프롬프트 제목, 프롬프트가 없으면 null.
 */
function getPermissionAlertTitle(
  permissionDesc: PluginPermission,
  pluginName: string,
): string | null {
  switch (permissionDesc) {
    case "fetchLogs":
      return m.fetchLogConsent().replace("{}", pluginName);
    case "db":
      return m.getFullDatabaseConsent().replace("{}", pluginName);
    case "mainDom":
      return m.mainDomAccessConsent().replace("{}", pluginName);
    case "replacer":
      return m.replacerPermissionConsent().replace("{}", pluginName);
    case "provider":
      return m.providerPermissionConsent().replace("{}", pluginName);
    case "sendChat":
      return m.sendChatConsent().replace("{}", pluginName);
    case "inlay":
      return m.inlayPermissionConsent().replace("{}", pluginName);
    case "embedding":
      return m.embeddingConsent().replace("{}", pluginName);
    default:
      return null;
  }
}

/**
 * Checks whether a periodic permission grant has expired after three days.
 * 주기적 권한 부여가 3일이 지나 만료되었는지 확인함.
 *
 * @param pluginName - Plugin whose grant time is checked.
 * @param permissionDesc - Permission whose grant time is checked.
 * @returns True when there is no grant time or it is older than three days.
 * @param pluginName - 부여 시간을 확인할 플러그인.
 * @param permissionDesc - 부여 시간을 확인할 권한.
 * @returns 부여 시간이 없거나 3일보다 오래되면 true.
 */
async function isPeriodicPermissionExpired(
  pluginName: string,
  permissionDesc: PluginPermission,
): Promise<boolean> {
  const lastGrantTime: number | null = await permissionForage.getItem(
    pluginName + "_" + permissionDesc + "_lastGrantTime",
  );
  return !lastGrantTime || Date.now() - lastGrantTime > 3 * 24 * 60 * 60 * 1000;
}

const getPluginPermission = async (
  pluginName: string,
  scriptHash: string,
  permissionDesc: PluginPermission,
  reconfirm: boolean | "periodically" = false,
) => {
  const cachedPermission = permissionSessionCache.get(
    scriptHash,
    permissionDesc,
  );
  if (cachedPermission !== undefined) return cachedPermission;

  const permissionKey = getPluginPermissionKey(scriptHash, permissionDesc);
  let requiresReconfirm = false;
  if (reconfirm === "periodically") {
    requiresReconfirm = await isPeriodicPermissionExpired(
      pluginName,
      permissionDesc,
    );
  } else if (reconfirm === true) {
    requiresReconfirm = true;
  }

  if (!requiresReconfirm && (await permissionForage.getItem(permissionKey))) {
    permissionSessionCache.set(scriptHash, permissionDesc, true);
    return true;
  }

  const alertTitle = getPermissionAlertTitle(permissionDesc, pluginName);
  if (alertTitle === null) return false;

  const conf = await alertConfirm(alertTitle);
  if (conf) {
    permissionSessionCache.set(scriptHash, permissionDesc, true);
    await permissionForage.setItem(permissionKey, true);
    if (reconfirm === "periodically") {
      await permissionForage.setItem(
        pluginName + "_" + permissionDesc + "_lastGrantTime",
        Date.now(),
      );
    }

    return true;
  }
  permissionSessionCache.set(scriptHash, permissionDesc, false);
  return false;
};

const urlBlacklist = ["risuai.xyz", "risuai.net", "sionyw.com"];

const authorizationHeaders = [
  "x-api-key",
  "authorization",
  "proxy-authorization",
];

/**
 * Throws when a URL targets a blacklisted host.
 * 차단된 호스트를 대상으로 하는 URL이면 오류를 던짐.
 *
 * @param url - Request URL to check.
 * @param url - 확인할 요청 URL.
 */
function assertUrlNotBlacklisted(url: string): void {
  for (const blocked of urlBlacklist) {
    if (url.toLowerCase().includes(blocked)) {
      throw new Error(
        `Requests to ${blocked} are blocked for security reasons.`,
      );
    }
  }
}

/**
 * Warns about potentially sensitive authorization headers in a request.
 * 요청에 있는 민감할 수 있는 인증 헤더에 대해 경고함.
 *
 * @param headers - Request headers to inspect.
 * @param warning - Warning suffix describing future handling.
 * @param headers - 검사할 요청 헤더.
 * @param warning - 향후 처리 방식을 설명하는 경고 접미사.
 */
function warnSensitiveHeaders(
  headers: { [key: string]: string },
  warning: string,
): void {
  for (const headerName in headers) {
    if (authorizationHeaders.includes(headerName.toLowerCase())) {
      console.warn(
        `Request contains potentially sensitive header '${headerName}'. ${warning}`,
      );
    }
  }
}

/**
 * Parses a permission string into a known permission, or null.
 * 권한 문자열을 알려진 권한으로 파싱하고, 알 수 없으면 null을 반환함.
 *
 * @param permission - Permission string supplied by a plugin.
 * @returns Known permission, or null when unrecognised.
 * @param permission - 플러그인이 전달한 권한 문자열.
 * @returns 알려진 권한, 알 수 없으면 null.
 */
function parsePluginPermission(permission: string): PluginPermission | null {
  switch (permission) {
    case "fetchLogs":
    case "db":
    case "mainDom":
    case "replacer":
    case "provider":
    case "sendChat":
    case "inlay":
    case "embedding":
      return permission;
    default:
      return null;
  }
}

/**
 * Returns the platform name reported by `getRuntimeInfo`.
 * `getRuntimeInfo`에서 보고하는 플랫폼 이름을 반환함.
 *
 * @returns One of `node`, `tauri`, or `web`.
 * @returns `node`, `tauri`, `web` 중 하나.
 */
function getRuntimePlatform(): string {
  if (isNodeServer) return "node";
  if (isTauri) return "tauri";
  return "web";
}

/**
 * Returns the save method reported by `getRuntimeInfo`.
 * `getRuntimeInfo`에서 보고하는 저장 방식을 반환함.
 *
 * @returns One of `tauri`, `account`, or `local`.
 * @returns `tauri`, `account`, `local` 중 하나.
 */
function getRuntimeSaveMethod(): string {
  if (isTauri) return "tauri";
  return "local";
}

type PluginServices = ReturnType<typeof createPluginServices>;
type PermissionRequester = (
  permissionDesc: PluginPermission,
  reconfirm?: boolean | "periodically",
) => Promise<boolean>;
type ApiBuilderContext = {
  plugin: PluginMetadata;
  iframe: HTMLIFrameElement;
  services: PluginServices;
  getPermission: PermissionRequester;
};

/**
 * Builds the fetch and legacy character accessors for the plugin API.
 * 플러그인 API의 fetch와 레거시 캐릭터 접근자를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns Fetch and character accessor object.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns fetch와 캐릭터 접근자 객체.
 */
function buildFetchApis(context: ApiBuilderContext) {
  const { services } = context;
  return {
    risuFetch: (
      url: string,
      options?: Parameters<typeof services.risuFetch>[1],
    ) => {
      logger.debug("risuFetch called: {url}", { url });
      console.error(
        `[DEPRECATION WARNING] risuFetch is deprecated and will be removed in future versions. Please use nativeFetch instead.`,
      );
      assertUrlNotBlacklisted(url);
      warnSensitiveHeaders(options?.headers ?? {}, "handling of such headers may be changed to only work with nativeFetch.");
      return services.risuFetch(url, options);
    },
    nativeFetch: (
      url: string,
      options?: Parameters<typeof services.nativeFetch>[1],
    ) => {
      logger.debug("nativeFetch called: {url}", { url });
      assertUrlNotBlacklisted(url);
      warnSensitiveHeaders(options?.headers ?? {}, "handling of such headers may be changed to use server-side approch with write-only api access in the future for better security.");
      return services.nativeFetch(url, options ?? {});
    },
    getChar: services.getChar,
    setChar: services.setChar,
  };
}

/**
 * Builds TTS, script-handler, replacer, and chat-listener accessors.
 * TTS, 스크립트 핸들러, 리플레이서, 채팅 리스너 접근자를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns Hook registration accessors.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns 훅 등록 접근자.
 */
function buildHookApis(context: ApiBuilderContext) {
  const { plugin, services, getPermission } = context;
  return {
    addTTSPreprocessor: (
      func: TTSHookFn<BeforeTTSContext, BeforeTTSResult>,
    ) => {
      logger.debug("adding TTS preprocessor");
      registerTTSPreprocessor(func);
      addPluginUnloadCallback(plugin.name, () =>
        unregisterTTSPreprocessor(func),
      );
    },
    addTTSPostprocessor: (
      func: TTSHookFn<AfterTTSContext, AfterTTSResult>,
    ) => {
      logger.debug("adding TTS postprocessor");
      registerTTSPostprocessor(func);
      addPluginUnloadCallback(plugin.name, () =>
        unregisterTTSPostprocessor(func),
      );
    },
    addRisuScriptHandler: services.addRisuScriptHandler,
    removeRisuScriptHandler: services.removeRisuScriptHandler,
    addRisuReplacer: async (...registration: ReplacerRegistration) => {
      logger.debug("adding risu replacer: {name}", { name: registration[0] });
      const conf = await getPermission("replacer", "periodically");
      if (!conf) return;
      services.addRisuReplacer(...registration);
    },
    removeRisuReplacer: services.removeRisuReplacer,
    addRisuChatListener: async (mode: "output", func: ChatOutputListener) => {
      logger.debug("adding risu chat listener: {mode}", { mode });
      const conf = await getPermission("replacer", "periodically");
      if (!conf) return;
      services.addRisuChatListener(mode, func);
      addPluginUnloadCallback(plugin.name, () =>
        services.removeRisuChatListener(mode, func),
      );
    },
    removeRisuChatListener: services.removeRisuChatListener,
  };
}

/**
 * Builds database, asset, appearance, and legacy argument accessors.
 * 데이터베이스, 에셋, 외형, 레거시 인자 접근자를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns Data-related accessors.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns 데이터 관련 접근자.
 */
function buildDataApis(context: ApiBuilderContext) {
  const { services, getPermission } = context;
  return {
    setDatabaseLite: services.setDatabaseLite,
    setDatabase: services.setDatabase,
    loadPlugins: (...args: Parameters<typeof services.loadPlugins>) => {
      logger.debug("loadPlugins called");
      return services.loadPlugins(...args);
    },
    readImage: services.readImage,
    readInlay: async (id: string) => {
      logger.debug("reading inlay: {id}", { id });
      const conf = await getPermission("inlay", "periodically");
      if (!conf) return null;
      return getInlayAsset(id);
    },
    saveAsset: services.saveAsset,
    getDatabase: async (includeOnly: string[] | "all" = "all") => {
      logger.debug("getting plugin database: {includeOnly}", { includeOnly });
      const conf = await getPermission("db", "periodically");
      if (!conf) return null;
      return getPluginDatabase(includeOnly);
    },
    installPlugin: (
      ...args: Parameters<typeof handlePluginInstallViaPlugin>
    ) => {
      logger.debug("installPlugin called");
      return handlePluginInstallViaPlugin(...args);
    },
    ...appearanceApi,
    getArg: services.getArg,
    setArg: services.setArg,
  };
}

/**
 * Builds character, chat, and plugin-argument accessors.
 * 캐릭터, 채팅, 플러그인 인자 접근자를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns Character and chat accessors.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns 캐릭터와 채팅 접근자.
 */
function buildCharacterApis(context: ApiBuilderContext) {
  const { plugin, services, getPermission } = context;
  return {
    getArgument: (key: string) => {
      logger.debug("getting plugin argument: {key}", { key });
      return getPluginArgument(plugin.name, key);
    },
    setArgument: (key: string, value: string) => {
      logger.debug("setting plugin argument: {key}", { key });
      setPluginArgument(plugin.name, key, value);
    },
    parseRisuChat: pluginChat.parseRisuChat,
    getCurrentLorebookEntries: pluginChat.getCurrentLorebookEntries,
    sendChat: async (message: string) => {
      logger.debug("sendChat requested");
      if (!(await getPermission("sendChat"))) return false;
      return pluginChat.sendChat(message);
    },
    getCharacterFromIndex: loadPluginCharacter,
    setCharacterToIndex: savePluginCharacter,
    getChatFromIndex: loadPluginChat,
    setChatToIndex: savePluginChat,
    getCurrentCharacterIndex,
    getCurrentChatIndex,
    getCharacter: services.getChar,
    setCharacter: services.setChar,
  };
}

/**
 * Builds container display and root-document accessors.
 * 컨테이너 표시와 루트 문서 접근자를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns Container accessors.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns 컨테이너 접근자.
 */
function buildContainerApis(context: ApiBuilderContext) {
  const { iframe, getPermission } = context;
  return {
    showContainer: (type: string = "fullscreen") => {
      logger.debug("showing plugin container: {type}", { type });
      iframe.style.display = "block";
      switch (type) {
        case "fullscreen": {
          if (iframe.parentElement !== document.body) {
            document.body.appendChild(iframe);
          }
          iframe.style.position = "fixed";
          iframe.style.top = "0";
          iframe.style.left = "0";
          iframe.style.width = "100%";
          iframe.style.height = "100%";
          iframe.style.border = "none";
          iframe.style.zIndex = "1000";
          break;
        }
        default:
          return;
      }
    },
    hideContainer: () => {
      logger.debug("hiding plugin container");
      iframe.style.display = "none";
    },
    getRootDocument: async () => {
      logger.debug("getting root document");
      const conf = await getPermission("mainDom");
      if (!conf) return null;
      return new SafeDocument(document);
    },
  };
}

/**
 * Builds UI, MCP, logging, observer, and alert accessors.
 * UI, MCP, 로깅, 옵저버, 알림 접근자를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns UI accessors.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns UI 접근자.
 */
function buildUiApis(context: ApiBuilderContext) {
  const { plugin, getPermission } = context;
  return {
    ...createPluginUi(
      plugin.name,
      (callback) => addPluginUnloadCallback(plugin.name, callback),
      getPermission,
    ),
    registerMCP: (...args: Parameters<typeof registerMCPModule>) => {
      logger.debug("registerMCP called");
      return registerMCPModule(...args);
    },
    unregisterMCP: (identifier: string) => {
      logger.debug("unregisterMCP called: {identifier}", { identifier });
      return unregisterMCPModule(identifier);
    },
    log: (message: string) => {
      logger.debug("plugin log: {message}", { message });
      console.log(`[RisuAI Plugin: ${plugin.name}] ${message}`);
    },
    createMutationObserver(
      callback: SafeMutationCallback,
    ): SafeMutationObserver {
      logger.debug("creating safe mutation observer");
      const observer = new SafeMutationObserver(callback);
      addPluginUnloadCallback(plugin.name, () => {
        observer.disconnect();
      });
      return observer;
    },
    onUnload: (callback: () => void) => {
      logger.debug("registering unload callback");
      addPluginUnloadCallback(plugin.name, callback);
    },
  };
}

/**
 * Builds fetch-log and alert accessors.
 * fetch 로그와 알림 접근자를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns Alert accessors.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns 알림 접근자.
 */
function buildAlertApis(context: ApiBuilderContext) {
  const { getPermission } = context;
  return {
    getFetchLogs: async () => {
      logger.debug("getting fetch logs");
      const unsafeFetchLog = getFetchLogs();
      const conf = await getPermission("fetchLogs");
      if (!conf) return null;
      return unsafeFetchLog.map((log) => {
        const url = new URL(log.url);
        return {
          url: url.origin + url.pathname,
          body: log.body,
          status: log.status,
          response: log.response,
        };
      });
    },
    alert: (msg: string) => {
      logger.debug("alert: {msg}", { msg });
      return alertNormal(msg);
    },
    alertConfirm: (msg: string) => {
      logger.debug("alertConfirm: {msg}", { msg });
      return alertConfirm(msg);
    },
    alertError: (msg: string) => {
      logger.debug("alertError: {msg}", { msg });
      return alertError(msg);
    },
  };
}

/**
 * Builds runtime-info, permission, and internal storage accessors.
 * 런타임 정보, 권한, 내부 저장소 접근자를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns Information and internal storage accessors.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns 정보와 내부 저장소 접근자.
 */
function buildInfoAndStorageApis(context: ApiBuilderContext) {
  const { services, getPermission } = context;
  return {
    getRuntimeInfo: () => {
      logger.debug("getting runtime info");
      return {
        apiVersion: "3.0",
        platform: getRuntimePlatform(),
        saveMethod: getRuntimeSaveMethod(),
      };
    },
    getLocalPluginStorage: () => {
      logger.debug("getting local plugin storage");
      return new SafeLocalPluginStorage();
    },
    checkCharOrder: (...args: Parameters<typeof checkCharOrder>) => {
      logger.debug("checkCharOrder called");
      return checkCharOrder(...args);
    },
    requestPluginPermission: (permission: string) => {
      logger.debug("requesting plugin permission: {permission}", {
        permission,
      });
      const parsed = parsePluginPermission(permission);
      if (!parsed) return Promise.resolve(false);
      return getPermission(parsed);
    },
    _getOldKeys: () => Object.keys(services),
    _getPropertiesForInitialization: () => {
      const v = {
        apiVersion: "3.0",
        apiVersionCompatibleWith: ["3.0"],
      };
      return { ...v, list: Object.keys(v) };
    },
    _getPluginStorage: services.pluginStorage.getItem,
    _setPluginStorage: services.pluginStorage.setItem,
    _removePluginStorage: services.pluginStorage.removeItem,
    _clearPluginStorage: services.pluginStorage.clear,
    _keyPluginStorage: services.pluginStorage.key,
    _keysPluginStorage: services.pluginStorage.keys,
    _lengthPluginStorage: services.pluginStorage.length,
    _getSafeLocalStorage: services.safeLocalStorage.getItem,
    _setSafeLocalStorage: services.safeLocalStorage.setItem,
    _removeSafeLocalStorage: services.safeLocalStorage.removeItem,
    _clearSafeLocalStorage: () => services.safeLocalStorage.clear(),
    _keySafeLocalStorage: (index: number) =>
      services.safeLocalStorage.key(index),
    _keysSafeLocalStorage: services.safeLocalStorage.keys,
    _lengthSafeLocalStorage: () => services.safeLocalStorage.length,
  };
}

/**
 * Builds translation-cache and alias accessors.
 * 번역 캐시와 별칭 접근자를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns Translation-cache accessors.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns 번역 캐시 접근자.
 */
function buildTranslationApis(context: ApiBuilderContext) {
  void context;
  return {
    searchTranslationCache: async (partialKey: string) => {
      logger.debug("searching translation cache: {partialKey}", {
        partialKey,
      });
      return searchLLMCache(partialKey);
    },
    getTranslationCache: async (key: string) => {
      logger.debug("getting translation cache: {key}", { key });
      return getLLMCache(key);
    },
    _getAliases: () => ({
      pluginStorage: {
        getItem: "_getPluginStorage",
        setItem: "_setPluginStorage",
        removeItem: "_removePluginStorage",
        clear: "_clearPluginStorage",
        key: "_keyPluginStorage",
        keys: "_keysPluginStorage",
        length: "_lengthPluginStorage",
      },
      safeLocalStorage: {
        getItem: "_getSafeLocalStorage",
        setItem: "_setSafeLocalStorage",
        removeItem: "_removeSafeLocalStorage",
        clear: "_clearSafeLocalStorage",
        key: "_keySafeLocalStorage",
        keys: "_keysSafeLocalStorage",
        length: "_lengthSafeLocalStorage",
      },
    }),
  };
}

/**
 * Builds the LLM model requester for the plugin API.
 * 플러그인 API의 LLM 모델 요청기를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns LLM requester object.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns LLM 요청기 객체.
 */
function buildLlmApi(context: ApiBuilderContext) {
  void context;
  return {
    runLLMModel: async (options: {
      mode: ModelModeExtended;
      messages: OpenAIChat[];
      staticModel?: string;
      allowPlugins?: boolean;
    }) => {
      logger.debug("running LLM model: {mode}", { mode: options.mode });
      return requestChatDataMain(
        {
          formated: options.messages,
          bias: {},
          staticModel: options.staticModel,
          blockPlugins: !options.allowPlugins,
        },
        options.mode,
      );
    },
  };
}

/**
 * Sends a message to another plugin's named channel.
 * 다른 플러그인의 이름 있는 채널로 메시지를 보냄.
 *
 * @param plugin - Sender plugin metadata.
 * @param targetPluginName - Receiver plugin name.
 * @param channelName - Channel name to post to.
 * @param message - Message payload to send.
 * @param plugin - 보내는 플러그인 메타데이터.
 * @param targetPluginName - 받는 플러그인 이름.
 * @param channelName - 게시할 채널 이름.
 * @param message - 보낼 메시지.
 */
function postPluginChannelMessage(
  plugin: PluginMetadata,
  targetPluginName: string,
  channelName: string,
  message: unknown,
): void {
  logger.debug("posting plugin channel message: {target}", {
    target: `${targetPluginName}/${channelName}`,
  });
  const receiverPlugin = getRuntimePlugin(targetPluginName);
  if (!receiverPlugin) {
    console.warn(
      `[RisuAI Plugin: ${plugin.name}] Attempted to send message to non-existent plugin '${targetPluginName}' on channel '${channelName}'.`,
    );
    return;
  }
  if (!receiverPlugin.allowedIPC?.includes(plugin.name)) {
    console.warn(
      `[RisuAI Plugin: ${plugin.name}] Attempted to send message to plugin '${targetPluginName}' but receiver plugin does not allow IPC communication from this plugin. declare //@allowed-ipc ${plugin.name} in the reciver plugin script to allow IPC communication.`,
    );
    return;
  }
  if (!plugin.allowedIPC?.includes(receiverPlugin.name)) {
    console.warn(
      `[RisuAI Plugin: ${plugin.name}] Attempted to send message to plugin '${targetPluginName}' but the sender plugin does not allow IPC communication to this plugin. declare //@allowed-ipc ${receiverPlugin.name} in the sender plugin script to allow IPC communication.`,
    );
    return;
  }
  const callback = pluginChannel.get(targetPluginName + channelName);
  if (callback) {
    void callback(message, { sender: plugin.name, channel: channelName });
  }
}

/**
 * Builds plugin-channel IPC accessors.
 * 플러그인 채널 IPC 접근자를 만듦.
 *
 * @param context - Plugin, iframe, services, and permission requester.
 * @returns Channel IPC accessors.
 * @param context - 플러그인, iframe, 서비스, 권한 요청기.
 * @returns 채널 IPC 접근자.
 */
function buildChannelApis(context: ApiBuilderContext) {
  const { plugin } = context;
  return {
    addPluginChannelListener: (
      channelName: string,
      callback: PluginChannelCallback,
    ) => {
      logger.debug("adding plugin channel listener: {channelName}", {
        channelName,
      });
      pluginChannel.set(plugin.name + channelName, callback);
      addPluginUnloadCallback(plugin.name, () => {
        pluginChannel.delete(plugin.name + channelName);
      });
    },
    postPluginChannelMessage: (
      pluginName: string,
      channelName: string,
      message: unknown,
    ) => {
      postPluginChannelMessage(plugin, pluginName, channelName, message);
    },
    saveSecretHeader: (key: string, value: string | string[]) => {
      logger.debug("saveSecretHeader called (not implemented)");
      void key;
      void value;
      console.warn(
        `[RisuAI Plugin: ${plugin.name}] saveServerSecret is not implemented yet. This API is intended for securely storing sensitive information like API keys with write-only access for plugins. Please avoid using this API until it is implemented.`,
      );
    },
  };
}

const makeRisuaiAPIV3 = (
  iframe: HTMLIFrameElement,
  plugin: PluginMetadata,
  initialScriptHash?: Promise<string>,
) => {
  const services = createPluginServices();
  let scriptHash: Promise<string> | undefined = initialScriptHash;
  const getPluginScriptHash = () =>
    (scriptHash ??= loadPluginScript(plugin.id).then(({ script }) =>
      createPluginScriptHashGetter(script, hasher)(),
    ));
  const getPermission: PermissionRequester = async (
    permissionDesc: PluginPermission,
    reconfirm: boolean | "periodically" = false,
  ) => {
    return getPluginPermission(
      plugin.name,
      await getPluginScriptHash(),
      permissionDesc,
      reconfirm,
    );
  };
  const context: ApiBuilderContext = {
    plugin,
    iframe,
    services,
    getPermission,
  };
  return {
    ...buildFetchApis(context),
    ...createProviderApi(getPermission),
    ...buildHookApis(context),
    ...buildDataApis(context),
    ...buildCharacterApis(context),
    ...buildContainerApis(context),
    ...buildUiApis(context),
    ...buildAlertApis(context),
    ...buildInfoAndStorageApis(context),
    ...buildTranslationApis(context),
    ...buildLlmApi(context),
    ...buildChannelApis(context),
    ...buildEmbeddingApis(context),
  };
};

class PluginEmbeddingIndex {
  __classType = "REMOTE_REQUIRED" as const;
  private readonly processer: HypaProcesser;

  constructor() {
    this.processer = new HypaProcesser();
  }

  async addTexts(texts: string[]): Promise<void> {
    if (!Array.isArray(texts) || !texts.every((t) => typeof t === "string")) {
      throw new Error("texts must be an array of strings");
    }
    await this.processer.addText(texts);
  }

  async similaritySearchScored(
    query: string,
  ): Promise<{ content: string; score: number }[]> {
    if (typeof query !== "string") {
      throw new Error("query must be a string");
    }
    const results = await this.processer.similaritySearchScored(query);
    return results.map(([content, score]) => ({ content, score }));
  }
}

/**
 * Builds the string embedding comparison APIs exposed to Plugin V3 guests.
 * Plugin V3 게스트에 노출할 문자열 임베딩 비교 API를 생성합니다.
 *
 * @param context - Plugin API context providing permission checks. 권한 검사를 제공하는 플러그인 API 컨텍스트.
 * @returns Embedding API methods (`similaritySearchScored`, `createEmbeddingIndex`). 임베딩 API 메서드.
 */
function buildEmbeddingApis(context: {
  getPermission: (
    permission: PluginPermission,
    reconfirm?: boolean | "periodically",
  ) => Promise<boolean>;
}) {
  return {
    similaritySearchScored: async (
      query: string,
      documents: string[],
    ): Promise<{ content: string; score: number }[]> => {
      if (typeof query !== "string") {
        throw new Error("query must be a string");
      }
      if (
        !Array.isArray(documents) ||
        !documents.every((doc) => typeof doc === "string")
      ) {
        throw new Error("documents must be an array of strings");
      }
      const conf = await context.getPermission("embedding", "periodically");
      if (!conf) {
        throw new Error("Permission denied for embedding");
      }
      const processer = new HypaProcesser();
      await processer.addText(documents);
      const results = await processer.similaritySearchScored(query);
      return results.map(([content, score]) => ({ content, score }));
    },
    createEmbeddingIndex: async (): Promise<PluginEmbeddingIndex> => {
      const conf = await context.getPermission("embedding", "periodically");
      if (!conf) {
        throw new Error("Permission denied for embedding");
      }
      return new PluginEmbeddingIndex();
    },
  };
}

type V3PluginInstance = {
  name: string;
  host: SandboxHost;
};

const v3PluginInstances: V3PluginInstance[] = [];

/**
 * CrashGuard: how long the "loading plugin X" ledger entry survives after
 * the last sandbox finished loading. A renderer death inside this window
 * blames the last-loaded plugin; after it, idle crashes restart without
 * blaming anyone.
 */
const CRASH_GUARD_LEDGER_GRACE_MS = 10_000;

/**
 * CrashGuard: pending grace-clear timer for the most recent loadPlugins()
 * run. Kept so a newer run can cancel the previous one's timer before it
 * clears a ledger it no longer owns.
 */
let crashGuardLedgerClearTimer: ReturnType<typeof setTimeout> | null = null;

export async function loadV3Plugins(plugins: PluginMetadata[]) {
  await Promise.all(
    v3PluginInstances.map(async (instance) => {
      await unloadV3Plugin(instance.name);
    }),
  );

  clearPluginEventListeners();

  // Each sandbox creates an independent JavaScript realm. Starting every
  // iframe in the same task causes a large transient memory/CPU spike on
  // older mobile browsers, so let one document finish loading before the
  // next sandbox is created.
  const { PluginCrashGuard } = await import("../pluginCrashGuard");
  const crashGuard = PluginCrashGuard.getInstance();
  for (const plugin of plugins) {
    // CrashGuard: record which plugin is about to load so a renderer
    // death mid-load can blame it (Android only; no-op elsewhere).
    await crashGuard?.setLoading(plugin.name);
    try {
      await executePluginV3(plugin);
    } catch (error) {
      logger.error("Failed to load V3 plugin {name}: {error}", {
        name: plugin.name,
        error,
      });
    }
  }
  // Boot finished loading plugin sandboxes. Keep the last ledger entry
  // for a grace window so an init-path runaway is still attributable,
  // then clear it — later idle crashes restart without blaming anyone.
  // Cancel any timer from a previous loadPlugins() run (settings toggle,
  // plugin import, realtime sync): it would clear the ledger written by
  // this newer load and leave a later crash without a culprit to blame.
  if (crashGuardLedgerClearTimer !== null) {
    clearTimeout(crashGuardLedgerClearTimer);
  }

  crashGuardLedgerClearTimer = setTimeout(() => {
    crashGuardLedgerClearTimer = null;
    void crashGuard?.clearLoading();
  }, CRASH_GUARD_LEDGER_GRACE_MS);
}

export async function executePluginV3(plugin: PluginMetadata) {
  const alreadyRunning = v3PluginInstances.find((p) => p.name === plugin.name);
  if (alreadyRunning) {
    console.log(
      `[RisuAI Plugin: ${plugin.name}] Plugin is already running. Skipping load.`,
    );
    return;
  }

  const script = (await loadPluginScript(plugin.id)).script;
  const initialScriptHash = createPluginScriptHashGetter(script, hasher)();
  const iframe = document.createElement("iframe");
  iframe.style.display = "none";
  const loaded = new Promise<void>((resolve) => {
    const timeout = setTimeout(resolve, 3000);
    iframe.addEventListener(
      "load",
      () => {
        clearTimeout(timeout);
        resolve();
      },
      { once: true },
    );
  });
  const host = new SandboxHost(
    makeRisuaiAPIV3(iframe, plugin, initialScriptHash),
  );
  v3PluginInstances.push({
    name: plugin.name,
    host,
  });
  host.run(iframe, script);
  document.body.appendChild(iframe);
  await loaded;
  console.log(`[RisuAI Plugin: ${plugin.name}] Loaded API V3 plugin.`);
}

export function getV3PluginInstance(name: string) {
  return v3PluginInstances.find((p) => p.name === name);
}

declare global {
  var __debugV3Plugin: (
    code: string | ((...args: JsonValue[]) => unknown),
    pluginName?: string,
  ) => Promise<unknown>;
}

globalThis.__debugV3Plugin = (
  code: string | ((...args: JsonValue[]) => unknown),
  pluginName: string = "",
) => {
  let debugCode: string | ((...args: JsonValue[]) => unknown) = code;
  if (debugCode instanceof Function) {
    debugCode = `(${debugCode.toString()})()`;
  }
  if (pluginName === "") {
    return v3PluginInstances[0].host.executeInIframe(debugCode);
  }
  const instance = v3PluginInstances.find((p) => p.name === pluginName);
  if (!instance) throw new Error(`Plugin ${pluginName} not found.`);
  return instance.host.executeInIframe(debugCode);
};
