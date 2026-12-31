import { z } from "zod";
import { SafeLocalPluginStorage } from "../pluginSafeClass";
import {
  SafeDocument,
  SafeElement,
  SafeElementArray,
  SafeMutationObserver,
  SafeMutationRecord,
  SafeMutationRecordArray,
  type PluginEventData,
} from "./safeDom";
import type { RpcArg } from "./rpcTypes";

/** Union of every host class instance marked `REMOTE_REQUIRED`. */
export type RemoteInstance =
  | SafeElement
  | SafeDocument
  | SafeElementArray
  | SafeMutationRecordArray
  | SafeMutationRecord
  | SafeMutationObserver
  | SafeLocalPluginStorage;

type RemoteMethodResult = { found: true; value: unknown } | { found: false };

const stringArgSchema = z.string();
const numberArgSchema = z.number();
const optionalBooleanSchema = z.boolean().optional();
const scrollIntoViewOptionsSchema = z
  .union([
    z.boolean(),
    z.object({
      behavior: z.enum(["auto", "instant", "smooth"]).optional(),
      block: z.enum(["start", "center", "end", "nearest"]).optional(),
      inline: z.enum(["start", "center", "end", "nearest"]).optional(),
    }),
  ])
  .optional();

const eventListenerOptionsSchema = z
  .union([
    z.boolean(),
    z.object({
      capture: z.boolean().optional(),
      once: z.boolean().optional(),
      passive: z.boolean().optional(),
      signal: z.instanceof(AbortSignal).optional(),
    }),
  ])
  .optional();

const mutationObserverInitSchema = z.object({
  attributes: z.boolean().optional(),
  attributeFilter: z.array(z.string()).optional(),
  attributeOldValue: z.boolean().optional(),
  characterData: z.boolean().optional(),
  characterDataOldValue: z.boolean().optional(),
  childList: z.boolean().optional(),
  subtree: z.boolean().optional(),
});

/**
 * Checks whether a runtime value is one of the registered `REMOTE_REQUIRED`
 * host instances without relying on structural marker spoofing.
 * 런타임 값이 등록된 `REMOTE_REQUIRED` 호스트 인스턴스 중 하나인지 확인함.
 *
 * @param value - Host return value to inspect. 검사할 호스트 반환 값.
 * @returns Matching remote instance, or null for other values. 일치하는 원격 인스턴스, 아니면 null.
 */
export function extractRemoteInstance(value: unknown): RemoteInstance | null {
  if (
    value instanceof SafeDocument ||
    value instanceof SafeElement ||
    value instanceof SafeElementArray ||
    value instanceof SafeMutationRecordArray ||
    value instanceof SafeMutationRecord ||
    value instanceof SafeMutationObserver ||
    value instanceof SafeLocalPluginStorage
  ) {
    return value;
  }
  return null;
}

/**
 * Parses a required `SafeElement` argument from RPC arguments.
 * RPC 인자에서 필수 `SafeElement` 인자를 꺼내 검증함.
 */
function requireSafeElement(arg: RpcArg, name: string): SafeElement {
  if (!(arg instanceof SafeElement)) {
    throw new TypeError(`Expected SafeElement for ${name}`);
  }
  return arg;
}

/**
 * Dispatches no-argument and single-string getter/setter methods on `SafeElement`.
 * `SafeElement`의 무인자 및 단일 문자열 메서드를 실행함.
 */
function dispatchElementBasic(
  el: SafeElement,
  method: string,
  args: readonly RpcArg[],
): RemoteMethodResult {
  const handlers: Record<string, () => unknown> = {
    remove: () => el.remove(),
    focus: () => el.focus(),
    innerText: () => el.innerText(),
    textContent: () => el.textContent(),
    getStyleAttribute: () => el.getStyleAttribute(),
    getClassName: () => el.getClassName(),
    getChildren: () => el.getChildren(),
    getParent: () => el.getParent(),
    getInnerHTML: () => el.getInnerHTML(),
    getOuterHTML: () => el.getOuterHTML(),
    clientHeight: () => el.clientHeight(),
    clientWidth: () => el.clientWidth(),
    clientTop: () => el.clientTop(),
    clientLeft: () => el.clientLeft(),
    nodeName: () => el.nodeName(),
    nodeType: () => el.nodeType(),
    getClientRects: () => el.getClientRects(),
    getBoundingClientRect: () => el.getBoundingClientRect(),
    cloneNode: () => el.cloneNode(optionalBooleanSchema.parse(args[0])),
    setTextContent: () => el.setTextContent(stringArgSchema.parse(args[0])),
    setInnerText: () => el.setInnerText(stringArgSchema.parse(args[0])),
    setStyleAttribute: () =>
      el.setStyleAttribute(stringArgSchema.parse(args[0])),
    addClass: () => el.addClass(stringArgSchema.parse(args[0])),
    removeClass: () => el.removeClass(stringArgSchema.parse(args[0])),
    setClassName: () => el.setClassName(stringArgSchema.parse(args[0])),
    hasClass: () => el.hasClass(stringArgSchema.parse(args[0])),
    querySelectorAll: () =>
      el.querySelectorAll(stringArgSchema.parse(args[0])),
    querySelector: () => el.querySelector(stringArgSchema.parse(args[0])),
    getElementById: () => el.getElementById(stringArgSchema.parse(args[0])),
    getElementsByClassName: () =>
      el.getElementsByClassName(stringArgSchema.parse(args[0])),
    setInnerHTML: () => el.setInnerHTML(stringArgSchema.parse(args[0])),
    setOuterHTML: () => el.setOuterHTML(stringArgSchema.parse(args[0])),
    matches: () => el.matches(stringArgSchema.parse(args[0])),
    getAttribute: () => el.getAttribute(stringArgSchema.parse(args[0])),
    getStyle: () => el.getStyle(stringArgSchema.parse(args[0])),
  };
  if (!Object.hasOwn(handlers, method)) return { found: false };
  return { found: true, value: handlers[method]() };
}

/**
 * Dispatches DOM mutation, attribute/style, scroll, and event methods on `SafeElement`.
 * `SafeElement`의 DOM 변경, 속성/스타일, 스크롤, 이벤트 메서드를 실행함.
 */
function dispatchElementComplex(
  el: SafeElement,
  method: string,
  args: readonly RpcArg[],
): RemoteMethodResult {
  const handlers: Record<string, () => unknown> = {
    appendChild: () => el.appendChild(requireSafeElement(args[0], "child")),
    removeChild: () => el.removeChild(requireSafeElement(args[0], "child")),
    prepend: () => el.prepend(requireSafeElement(args[0], "child")),
    replaceWith: () =>
      el.replaceWith(requireSafeElement(args[0], "newElement")),
    replaceChild: () =>
      el.replaceChild(
        requireSafeElement(args[0], "newChild"),
        requireSafeElement(args[1], "oldChild"),
      ),
    setAttribute: () =>
      el.setAttribute(
        stringArgSchema.parse(args[0]),
        stringArgSchema.parse(args[1]),
      ),
    setStyle: () =>
      el.setStyle(
        stringArgSchema.parse(args[0]),
        stringArgSchema.parse(args[1]),
      ),
    scrollIntoView: () =>
      el.scrollIntoView(scrollIntoViewOptionsSchema.parse(args[0])),
    addEventListener: () => {
      const listener = args[1];
      if (typeof listener !== "function") {
        throw new TypeError("Expected event listener function");
      }
      return el.addEventListener(
        stringArgSchema.parse(args[0]),
        (event: PluginEventData) => {
          void Reflect.apply(listener, undefined, [event]);
        },
        eventListenerOptionsSchema.parse(args[2]),
      );
    },
    removeEventListener: () =>
      el.removeEventListener(
        stringArgSchema.parse(args[0]),
        stringArgSchema.parse(args[1]),
        eventListenerOptionsSchema.parse(args[2]),
      ),
  };
  if (!Object.hasOwn(handlers, method)) return { found: false };
  return { found: true, value: handlers[method]() };
}

/**
 * Dispatches methods on `SafeDocument` and inherited `SafeElement` methods.
 * `SafeDocument` 고유 메서드 및 상속된 `SafeElement` 메서드를 실행함.
 */
function dispatchSafeDocument(
  doc: SafeDocument,
  method: string,
  args: readonly RpcArg[],
): RemoteMethodResult {
  if (method === "createElement") {
    return { found: true, value: doc.createElement(stringArgSchema.parse(args[0])) };
  }
  if (method === "createAnchorElement") {
    return {
      found: true,
      value: doc.createAnchorElement(stringArgSchema.parse(args[0])),
    };
  }
  const basic = dispatchElementBasic(doc, method, args);
  return basic.found ? basic : dispatchElementComplex(doc, method, args);
}

/**
 * Dispatches methods on `SafeElementArray` and `SafeMutationRecordArray`.
 * `SafeElementArray` 및 `SafeMutationRecordArray` 메서드를 실행함.
 */
function dispatchSafeClassArray(
  arr: SafeElementArray | SafeMutationRecordArray,
  method: string,
  args: readonly RpcArg[],
): RemoteMethodResult {
  if (method === "length") return { found: true, value: arr.length() };
  if (method === "at") {
    return { found: true, value: arr.at(numberArgSchema.parse(args[0])) };
  }
  if (method === "push") {
    if (arr instanceof SafeElementArray) {
      arr.push(requireSafeElement(args[0], "item"));
      return { found: true, value: undefined };
    }
    if (!(args[0] instanceof SafeMutationRecord)) {
      throw new TypeError("Expected SafeMutationRecord for item");
    }
    arr.push(args[0]);
    return { found: true, value: undefined };
  }
  return { found: false };
}

/**
 * Dispatches methods on `SafeMutationRecord` and `SafeMutationObserver`.
 * `SafeMutationRecord` 및 `SafeMutationObserver` 메서드를 실행함.
 */
function dispatchMutation(
  target: SafeMutationRecord | SafeMutationObserver,
  method: string,
  args: readonly RpcArg[],
): RemoteMethodResult {
  if (target instanceof SafeMutationRecord) {
    if (method === "getType") return { found: true, value: target.getType() };
    if (method === "getTarget") {
      return { found: true, value: target.getTarget() };
    }
    if (method === "getAddedNodes") {
      return { found: true, value: target.getAddedNodes() };
    }
    return { found: false };
  }
  if (method === "observe") {
    target.observe(
      requireSafeElement(args[0], "element"),
      mutationObserverInitSchema.parse(args[1]),
    );
    return { found: true, value: undefined };
  }
  if (method === "disconnect") {
    target.disconnect();
    return { found: true, value: undefined };
  }
  return { found: false };
}

/**
 * Dispatches methods on `SafeLocalPluginStorage`.
 * `SafeLocalPluginStorage` 메서드를 실행함.
 */
function dispatchLocalPluginStorage(
  storage: SafeLocalPluginStorage,
  method: string,
  args: readonly RpcArg[],
): RemoteMethodResult {
  const handlers: Record<string, () => unknown> = {
    getItem: () => storage.getItem(stringArgSchema.parse(args[0])),
    setItem: () => storage.setItem(stringArgSchema.parse(args[0]), args[1]),
    removeItem: () => storage.removeItem(stringArgSchema.parse(args[0])),
    keys: () => storage.keys(),
    clear: () => storage.clear(),
  };
  if (!Object.hasOwn(handlers, method)) return { found: false };
  return { found: true, value: handlers[method]() };
}

/**
 * Invokes a named method directly on a registered `REMOTE_REQUIRED` instance.
 * 등록된 `REMOTE_REQUIRED` 인스턴스의 이름 있는 메서드를 직접 호출함.
 *
 * @param instance - Registered host instance. 등록된 호스트 인스턴스.
 * @param method - Method name sent by the guest. 게스트가 보낸 메서드 이름.
 * @param args - Deserialized RPC arguments. 역직렬화된 RPC 인자.
 * @returns Found flag with return value, or not-found. 찾음 여부와 반환 값.
 */
export function invokeRemoteInstanceMethod(
  instance: RemoteInstance,
  method: string,
  args: readonly RpcArg[],
): RemoteMethodResult {
  if (instance instanceof SafeDocument) {
    return dispatchSafeDocument(instance, method, args);
  }
  if (instance instanceof SafeElement) {
    const basic = dispatchElementBasic(instance, method, args);
    return basic.found ? basic : dispatchElementComplex(instance, method, args);
  }
  if (
    instance instanceof SafeElementArray ||
    instance instanceof SafeMutationRecordArray
  ) {
    return dispatchSafeClassArray(instance, method, args);
  }
  if (
    instance instanceof SafeMutationRecord ||
    instance instanceof SafeMutationObserver
  ) {
    return dispatchMutation(instance, method, args);
  }
  return dispatchLocalPluginStorage(instance, method, args);
}
