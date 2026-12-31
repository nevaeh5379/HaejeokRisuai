import { z } from "zod";
import type { RpcPayload } from "../rpcTypes";
import { type PluginPermission } from "../pluginPermissionCache";
import DOMPurify from "dompurify";
import {
  additionalChatMenu,
  additionalFloatingActionButtons,
  additionalHamburgerMenu,
  additionalSettingsMenu,
  bodyIntercepterStore,
  chatPanelStore,
  type MenuDef,
} from "src/ts/core/stores.svelte";
import { v4 } from "uuid";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin", "api"]);

type UiIconType = "html" | "img" | "none";
type UiUnloadHandler = (callback: () => void | Promise<void>) => void;
type UiPermissionChecker = (
  permission: PluginPermission,
) => Promise<boolean>;

type SettingRequest = {
  name: string;
  callback: () => void | Promise<void>;
  icon: string;
  iconType: UiIconType;
  id?: string;
};

type ButtonRequest = {
  name: string;
  icon: string;
  iconType: UiIconType;
  location?: "action" | "chat" | "hamburger";
  id?: string;
};

const makeMenuUnloadCallback = (menuId: string, menuStore: MenuDef[]) => {
  return () => {
    const index = menuStore.findIndex((item) => item.id === menuId);
    if (index !== -1) menuStore.splice(index, 1);
  };
};

const removeChatPanel = (id: string) => {
  const index = chatPanelStore.findIndex((item) => item.id === id);
  if (index !== -1) chatPanelStore.splice(index, 1);
};

const removePluginChatPanels = (pluginName: string) => {
  for (let i = chatPanelStore.length - 1; i >= 0; i--) {
    if (chatPanelStore[i].pluginName === pluginName) {
      chatPanelStore.splice(i, 1);
    }
  }
};

/**
 * Validates an icon type at runtime, rejecting values outside the allowed set.
 * 허용된 집합 밖에 있는 값을 거부하며 아이콘 유형을 런타임에 검증함.
 *
 * @param iconType - Icon type to validate. 검증할 아이콘 유형.
 */
function validateIconType(iconType: string): void {
  if (iconType !== "html" && iconType !== "img" && iconType !== "none") {
    throw new Error("iconType must be 'html', 'img' or 'none'");
  }
}

/**
 * Validates that a UI part name is a non-empty string.
 * UI 요소 이름이 빈 문자열이 아닌 문자열인지 검증함.
 *
 * @param name - Name to validate. 검증할 이름.
 */
function validateUiName(name: string): void {
  if (typeof name !== "string" || name.trim() === "") {
    throw new Error("name must be a non-empty string");
  }
}

/**
 * Registers or replaces a settings menu entry.
 * 설정 메뉴 항목을 등록하거나 교체함.
 *
 * @param onUnload - Unload callback registrar. 언로드 콜백 등록기.
 * @param request - Setting registration request. 설정 등록 요청.
 * @returns Registered setting ID. 등록된 설정 ID.
 */
function registerSettingEntry(
  onUnload: UiUnloadHandler,
  request: SettingRequest,
): { id: string } {
  logger.debug("registering setting: {name}", { name: request.name });
  validateIconType(request.iconType);
  validateUiName(request.name);
  const menuId = request.id || v4();
  const menuDef: MenuDef = {
    id: menuId,
    name: request.name,
    icon: request.icon,
    iconType: request.iconType,
    callback: request.callback,
  };
  const existingIndex = additionalSettingsMenu.findIndex(
    (item) => item.id === menuId,
  );
  if (existingIndex !== -1) {
    additionalSettingsMenu[existingIndex] = menuDef;
  } else {
    additionalSettingsMenu.push(menuDef);
  }
  onUnload(makeMenuUnloadCallback(menuId, additionalSettingsMenu));
  return { id: menuId };
}

/**
 * Replaces an existing button definition in any button store, if present.
 * 버튼 스토어 중 하나에 기존 버튼 정의가 있으면 교체함.
 *
 * @param menuDef - Button definition to place. 배치할 버튼 정의.
 * @param onUnload - Unload callback registrar. 언로드 콜백 등록기.
 * @returns `true` when an existing entry was replaced. 기존 항목을 교체했으면
 * `true`.
 */
function replaceExistingButton(
  menuDef: MenuDef,
  onUnload: UiUnloadHandler,
): boolean {
  const buttonStores = [
    additionalFloatingActionButtons,
    additionalHamburgerMenu,
    additionalChatMenu,
  ];
  for (const store of buttonStores) {
    const existingIndex = store.findIndex((item) => item.id === menuDef.id);
    if (existingIndex !== -1) {
      store[existingIndex] = menuDef;
      onUnload(makeMenuUnloadCallback(menuDef.id, store));
      return true;
    }
  }
  return false;
}

/**
 * Appends a new button definition to the store for its location.
 * 위치에 해당하는 스토어에 새 버튼 정의를 추가함.
 *
 * @param location - Button location. 버튼 위치.
 * @param menuDef - Button definition to append. 추가할 버튼 정의.
 * @param onUnload - Unload callback registrar. 언로드 콜백 등록기.
 */
function appendButtonByLocation(
  location: "action" | "chat" | "hamburger",
  menuDef: MenuDef,
  onUnload: UiUnloadHandler,
): void {
  switch (location) {
    case "action":
      additionalFloatingActionButtons.push(menuDef);
      onUnload(
        makeMenuUnloadCallback(menuDef.id, additionalFloatingActionButtons),
      );
      break;
    case "hamburger":
      additionalHamburgerMenu.push(menuDef);
      onUnload(makeMenuUnloadCallback(menuDef.id, additionalHamburgerMenu));
      break;
    case "chat":
      additionalChatMenu.push(menuDef);
      onUnload(makeMenuUnloadCallback(menuDef.id, additionalChatMenu));
      break;
  }
}

/**
 * Registers or replaces a menu button.
 * 메뉴 버튼을 등록하거나 교체함.
 *
 * @param onUnload - Unload callback registrar. 언로드 콜백 등록기.
 * @param arg - Button configuration. 버튼 구성.
 * @param callback - Click callback. 클릭 콜백.
 * @returns Registered button ID. 등록된 버튼 ID.
 */
function registerButtonEntry(
  onUnload: UiUnloadHandler,
  arg: ButtonRequest,
  callback: () => void,
): { id: string } {
  logger.debug("registering button: {name}", { name: arg.name });
  validateIconType(arg.iconType);
  validateUiName(arg.name);
  if (typeof arg.icon !== "string") throw new Error("icon must be a string");
  const id = arg.id || v4();
  const menuDef: MenuDef = {
    name: arg.name,
    icon: arg.icon,
    iconType: arg.iconType,
    callback,
    id,
  };
  if (replaceExistingButton(menuDef, onUnload)) return { id };
  appendButtonByLocation(arg.location || "action", menuDef, onUnload);
  return { id };
}

/**
 * Registers a body interceptor after checking the `replacer` permission.
 * `replacer` 권한을 확인한 뒤 본문 인터셉터를 등록함.
 *
 * @param getPermission - Permission checker. 권한 검사기.
 * @param onUnload - Unload callback registrar. 언로드 콜백 등록기.
 * @param callback - Interceptor callback. 인터셉터 콜백.
 * @returns Interceptor ID, or `null` when permission is denied. 인터셉터 ID이거나,
 * 권한이 거부되면 `null`.
 */
type InterceptorBodyValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | Uint8Array
  | InterceptorBody
  | InterceptorBodyValue[];
export type InterceptorBody = { [key: string]: InterceptorBodyValue };

const interceptorBodyValueSchema: z.ZodType<InterceptorBodyValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.undefined(),
    z.instanceof(Uint8Array),
    z.array(interceptorBodyValueSchema),
    interceptorBodySchema,
  ]),
);

const interceptorBodySchema: z.ZodType<InterceptorBody> = z.lazy(() =>
  z.record(z.string(), interceptorBodyValueSchema),
);

async function registerBodyIntercepterEntry(
  getPermission: UiPermissionChecker,
  onUnload: UiUnloadHandler,
  callback: (
    body: InterceptorBody,
    type: string,
  ) => RpcPayload | undefined | void | Promise<RpcPayload | undefined | void>,
): Promise<{ id: string } | null> {
  logger.debug("registering body intercepter");
  if (!(await getPermission("replacer"))) return null;
  const id = v4();
  bodyIntercepterStore.push({
    id,
    callback: async (body, type) => {
      const parsed = interceptorBodySchema.safeParse(body);
      if (!parsed.success) return undefined;
      return await callback(parsed.data, type);
    },
  });
  onUnload(() => {
    const index = bodyIntercepterStore.findIndex((item) => item.id === id);
    if (index !== -1) bodyIntercepterStore.splice(index, 1);
  });
  return { id };
}

/**
 * Removes a registered body interceptor by ID.
 * ID로 등록된 본문 인터셉터를 제거함.
 *
 * @param id - Interceptor ID to remove. 제거할 인터셉터 ID.
 */
function unregisterBodyIntercepterEntry(id: string): void {
  logger.debug("unregistering body intercepter: {id}", { id });
  const index = bodyIntercepterStore.findIndex((item) => item.id === id);
  if (index !== -1) bodyIntercepterStore.splice(index, 1);
}

/**
 * Sets or removes a chat panel for a plugin.
 * 플러그인의 채팅 패널을 설정하거나 제거함.
 *
 * @param pluginName - Owning plugin name. 소유 플러그인 이름.
 * @param onUnload - Unload callback registrar. 언로드 콜백 등록기.
 * @param content - Panel HTML content, or `null` to remove it. 패널 HTML
 * 콘텐츠이거나, 제거하려면 `null`.
 * @param options - Panel options. 패널 옵션.
 * @returns Panel ID. 패널 ID.
 */
function setChatPanelEntry(
  pluginName: string,
  onUnload: UiUnloadHandler,
  content: string | null,
  options: { id?: string; className?: string } = {},
): { id: string } {
  logger.debug("setting chat panel");
  const id = options.id || `${pluginName}:default`;
  if (content === null || content === "") {
    removeChatPanel(id);
    return { id };
  }
  if (typeof content !== "string") {
    throw new Error("content must be a string or null");
  }
  const panel = {
    id,
    pluginName,
    html: DOMPurify.sanitize(content),
    className:
      typeof options.className === "string"
        ? DOMPurify.sanitize(options.className, {
            ALLOWED_TAGS: [],
            ALLOWED_ATTR: [],
          })
        : undefined,
  };
  const existingIndex = chatPanelStore.findIndex((item) => item.id === id);
  if (existingIndex !== -1) chatPanelStore[existingIndex] = panel;
  else chatPanelStore.push(panel);
  onUnload(() => removePluginChatPanels(pluginName));
  return { id };
}

/**
 * Removes a UI part by ID from every menu store and from chat panels.
 * 모든 메뉴 스토어와 채팅 패널에서 ID로 UI 요소를 제거함.
 *
 * @param id - UI part ID to remove. 제거할 UI 요소 ID.
 */
function unregisterUIPartEntry(id: string): void {
  logger.debug("unregistering UI part: {id}", { id });
  const removeFromMenuStore = (menuStore: MenuDef[]) => {
    const index = menuStore.findIndex((item) => item.id === id);
    if (index !== -1) menuStore.splice(index, 1);
  };
  removeFromMenuStore(additionalSettingsMenu);
  removeFromMenuStore(additionalFloatingActionButtons);
  removeFromMenuStore(additionalHamburgerMenu);
  removeFromMenuStore(additionalChatMenu);
  removeChatPanel(id);
}

export function createPluginUi(
  pluginName: string,
  onUnload: (callback: () => void | Promise<void>) => void,
  getPermission: (permission: PluginPermission) => Promise<boolean>,
) {
  return {
    registerSetting: (
      ...args: [
        name: string,
        callback: () => void | Promise<void>,
        icon?: string,
        iconType?: "html" | "img" | "none",
        id?: string,
      ]
    ) => {
      const [name, callback, icon = "", iconType = "none", id] = args;
      return registerSettingEntry(onUnload, {
        name,
        callback,
        icon,
        iconType,
        id,
      });
    },
    registerBodyIntercepter: (
      callback: (
        body: InterceptorBody,
        type: string,
      ) =>
        | RpcPayload
        | undefined
        | void
        | Promise<RpcPayload | undefined | void>,
    ) => registerBodyIntercepterEntry(getPermission, onUnload, callback),
    unregisterBodyIntercepter: (id: string) => {
      unregisterBodyIntercepterEntry(id);
    },
    registerButton: (
      arg: ButtonRequest,
      callback: () => void,
    ) => registerButtonEntry(onUnload, arg, callback),
    setChatPanel: (
      content: string | null,
      options: { id?: string; className?: string } = {},
    ) => setChatPanelEntry(pluginName, onUnload, content, options),
    unregisterUIPart: (id: string) => {
      unregisterUIPartEntry(id);
    },
  };
}
