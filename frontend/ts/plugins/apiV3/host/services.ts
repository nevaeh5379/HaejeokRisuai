import type { PluginDatabaseLite } from "./databaseTypes";
import {
  globalFetch,
  fetchNative,
  readImage,
  saveAsset,
} from "src/ts/core/globalApi.svelte";
import { SafeLocalStorage } from "../../pluginSafeClass";
import { loadPlugins } from "../../plugins.svelte";
import {
  addScriptHandler,
  removeScriptHandler,
  addPluginReplacer,
  removePluginReplacer,
  addChatListener,
  removeChatListener,
} from "../hooks";
import {
  getPluginCharacter,
  setPluginCharacter,
  getPluginArgument,
  setPluginArgument,
  setPluginDatabase,
  pluginStorage,
  getPluginDatabaseView,
} from "./data.svelte";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin", "api"]);

export function createPluginServices() {
  return {
    risuFetch: globalFetch,
    nativeFetch: fetchNative,
    getDatabase: getPluginDatabaseView,
    getChar: getPluginCharacter,
    setChar: setPluginCharacter,
    getArg: (argument: string) => {
      logger.debug("getting argument: {argument}", { argument });
      const [name, key] = argument.split("::");
      return getPluginArgument(name, key);
    },
    setArg: (argument: string, value: string | number) => {
      logger.debug("setting argument: {argument}", { argument });
      const [name, key] = argument.split("::");
      setPluginArgument(name, key, value);
    },
    addRisuScriptHandler: addScriptHandler,
    removeRisuScriptHandler: removeScriptHandler,
    addRisuReplacer: addPluginReplacer,
    removeRisuReplacer: removePluginReplacer,
    addRisuChatListener: addChatListener,
    removeRisuChatListener: removeChatListener,
    setDatabase: setPluginDatabase,
    setDatabaseLite: (value: PluginDatabaseLite) => {
      logger.debug("setting lite plugin database");
      return setPluginDatabase(value, true);
    },
    loadPlugins,
    readImage: (path: string) => {
      logger.debug("reading image: {path}", { path });
      const normalizedPath = path.startsWith("assets/")
        ? path.slice(7)
        : path;
      if (normalizedPath.includes("/") || normalizedPath.includes("\\")) {
        throw new Error(
          "readImage path cannot contain path separators, except assets/ prefix.",
        );
      }
      return readImage("assets/" + normalizedPath);
    },
    saveAsset: (data: Uint8Array) => {
      logger.debug("saving asset");
      return saveAsset(data);
    },
    pluginStorage,
    safeLocalStorage: new SafeLocalStorage(),
  };
}
