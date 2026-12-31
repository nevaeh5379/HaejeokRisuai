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
import type { DeserializedRpcValue } from "./rpcTypes";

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
function requireSafeElement(
  arg: DeserializedRpcValue,
  name: string,
): SafeElement {
  if (!(arg instanceof SafeElement)) {
    throw new TypeError(`Expected SafeElement for ${name}`);
  }
  return arg;
}

/**
 * Dispatches no-argument content and structure getters on `SafeElement`.
 * `SafeElement`의 무인자 콘텐츠·구조 게터 메서드를 실행함.
 */
function dispatchElementContentGetters(
  el: SafeElement,
  method: string,
): RemoteMethodResult {
  switch (method) {
    case "remove":
      return { found: true, value: el.remove() };
    case "focus":
      return { found: true, value: el.focus() };
    case "innerText":
      return { found: true, value: el.innerText() };
    case "textContent":
      return { found: true, value: el.textContent() };
    case "getStyleAttribute":
      return { found: true, value: el.getStyleAttribute() };
    case "getClassName":
      return { found: true, value: el.getClassName() };
    case "getChildren":
      return { found: true, value: el.getChildren() };
    case "getParent":
      return { found: true, value: el.getParent() };
    default:
      return dispatchElementHtmlGetters(el, method);
  }
}

/**
 * Dispatches HTML serialization getters on `SafeElement`.
 * `SafeElement`의 HTML 직렬화 게터 메서드를 실행함.
 */
function dispatchElementHtmlGetters(
  el: SafeElement,
  method: string,
): RemoteMethodResult {
  if (method === "getInnerHTML") {
    return { found: true, value: el.getInnerHTML() };
  }
  if (method === "getOuterHTML") {
    return { found: true, value: el.getOuterHTML() };
  }
  return { found: false };
}

/**
 * Dispatches layout metric and node metadata getters on `SafeElement`.
 * `SafeElement`의 레이아웃 치수 및 노드 메타데이터 게터 메서드를 실행함.
 */
function dispatchElementMetrics(
  el: SafeElement,
  method: string,
  args: readonly DeserializedRpcValue[],
): RemoteMethodResult {
  switch (method) {
    case "clientHeight":
      return { found: true, value: el.clientHeight() };
    case "clientWidth":
      return { found: true, value: el.clientWidth() };
    case "clientTop":
      return { found: true, value: el.clientTop() };
    case "clientLeft":
      return { found: true, value: el.clientLeft() };
    case "nodeName":
      return { found: true, value: el.nodeName() };
    case "nodeType":
      return { found: true, value: el.nodeType() };
    case "getClientRects":
      return { found: true, value: el.getClientRects() };
    case "getBoundingClientRect":
      return { found: true, value: el.getBoundingClientRect() };
    case "cloneNode":
      return {
        found: true,
        value: el.cloneNode(optionalBooleanSchema.parse(args[0])),
      };
    default:
      return { found: false };
  }
}

/**
 * Dispatches single-string setters and class mutators on `SafeElement`.
 * `SafeElement`의 단일 문자열 세터 및 클래스 변경 메서드를 실행함.
 */
function dispatchElementSetters(
  el: SafeElement,
  method: string,
  args: readonly DeserializedRpcValue[],
): RemoteMethodResult {
  switch (method) {
    case "setTextContent":
      return {
        found: true,
        value: el.setTextContent(stringArgSchema.parse(args[0])),
      };
    case "setInnerText":
      return {
        found: true,
        value: el.setInnerText(stringArgSchema.parse(args[0])),
      };
    case "setStyleAttribute":
      return {
        found: true,
        value: el.setStyleAttribute(stringArgSchema.parse(args[0])),
      };
    case "addClass":
      return { found: true, value: el.addClass(stringArgSchema.parse(args[0])) };
    case "removeClass":
      return {
        found: true,
        value: el.removeClass(stringArgSchema.parse(args[0])),
      };
    case "setClassName":
      return {
        found: true,
        value: el.setClassName(stringArgSchema.parse(args[0])),
      };
    case "setInnerHTML":
      return {
        found: true,
        value: el.setInnerHTML(stringArgSchema.parse(args[0])),
      };
    case "setOuterHTML":
      return {
        found: true,
        value: el.setOuterHTML(stringArgSchema.parse(args[0])),
      };
    default:
      return { found: false };
  }
}

/**
 * Dispatches single-string query, match, attribute, and style getters on `SafeElement`.
 * `SafeElement`의 단일 문자열 조회·매칭·속성·스타일 게터 메서드를 실행함.
 */
function dispatchElementQueries(
  el: SafeElement,
  method: string,
  args: readonly DeserializedRpcValue[],
): RemoteMethodResult {
  switch (method) {
    case "hasClass":
      return { found: true, value: el.hasClass(stringArgSchema.parse(args[0])) };
    case "querySelectorAll":
      return {
        found: true,
        value: el.querySelectorAll(stringArgSchema.parse(args[0])),
      };
    case "querySelector":
      return {
        found: true,
        value: el.querySelector(stringArgSchema.parse(args[0])),
      };
    case "getElementById":
      return {
        found: true,
        value: el.getElementById(stringArgSchema.parse(args[0])),
      };
    case "getElementsByClassName":
      return {
        found: true,
        value: el.getElementsByClassName(stringArgSchema.parse(args[0])),
      };
    case "matches":
      return { found: true, value: el.matches(stringArgSchema.parse(args[0])) };
    case "getAttribute":
      return {
        found: true,
        value: el.getAttribute(stringArgSchema.parse(args[0])),
      };
    case "getStyle":
      return { found: true, value: el.getStyle(stringArgSchema.parse(args[0])) };
    default:
      return { found: false };
  }
}

/**
 * Dispatches no-argument and single-string getter/setter methods on `SafeElement`.
 * `SafeElement`의 무인자 및 단일 문자열 메서드를 실행함.
 */
function dispatchElementBasic(
  el: SafeElement,
  method: string,
  args: readonly DeserializedRpcValue[],
): RemoteMethodResult {
  const getters = dispatchElementContentGetters(el, method);
  if (getters.found) return getters;
  const metrics = dispatchElementMetrics(el, method, args);
  if (metrics.found) return metrics;
  const setters = dispatchElementSetters(el, method, args);
  if (setters.found) return setters;
  return dispatchElementQueries(el, method, args);
}

/**
 * Dispatches DOM node mutation methods on `SafeElement`.
 * `SafeElement`의 DOM 노드 변경 메서드를 실행함.
 */
function dispatchElementMutations(
  el: SafeElement,
  method: string,
  args: readonly DeserializedRpcValue[],
): RemoteMethodResult {
  switch (method) {
    case "appendChild":
      return {
        found: true,
        value: el.appendChild(requireSafeElement(args[0], "child")),
      };
    case "removeChild":
      return {
        found: true,
        value: el.removeChild(requireSafeElement(args[0], "child")),
      };
    case "prepend":
      return {
        found: true,
        value: el.prepend(requireSafeElement(args[0], "child")),
      };
    case "replaceWith":
      return {
        found: true,
        value: el.replaceWith(requireSafeElement(args[0], "newElement")),
      };
    case "replaceChild":
      return {
        found: true,
        value: el.replaceChild(
          requireSafeElement(args[0], "newChild"),
          requireSafeElement(args[1], "oldChild"),
        ),
      };
    default:
      return { found: false };
  }
}

/**
 * Dispatches DOM attribute/style, scroll, and event methods on `SafeElement`.
 * `SafeElement`의 속성/스타일, 스크롤, 이벤트 메서드를 실행함.
 */
function dispatchElementComplex(
  el: SafeElement,
  method: string,
  args: readonly DeserializedRpcValue[],
): RemoteMethodResult {
  const mutation = dispatchElementMutations(el, method, args);
  if (mutation.found) return mutation;
  switch (method) {
    case "setAttribute":
      return {
        found: true,
        value: el.setAttribute(
          stringArgSchema.parse(args[0]),
          stringArgSchema.parse(args[1]),
        ),
      };
    case "setStyle":
      return {
        found: true,
        value: el.setStyle(
          stringArgSchema.parse(args[0]),
          stringArgSchema.parse(args[1]),
        ),
      };
    case "scrollIntoView":
      return {
        found: true,
        value: el.scrollIntoView(scrollIntoViewOptionsSchema.parse(args[0])),
      };
    case "addEventListener": {
      const listener = args[1];
      if (typeof listener !== "function") {
        throw new TypeError("Expected event listener function");
      }
      return {
        found: true,
        value: el.addEventListener(
          stringArgSchema.parse(args[0]),
          (event: PluginEventData) => {
            void listener(event);
          },
          eventListenerOptionsSchema.parse(args[2]),
        ),
      };
    }
    case "removeEventListener":
      return {
        found: true,
        value: el.removeEventListener(
          stringArgSchema.parse(args[0]),
          stringArgSchema.parse(args[1]),
          eventListenerOptionsSchema.parse(args[2]),
        ),
      };
    default:
      return { found: false };
  }
}

/**
 * Dispatches methods on `SafeDocument` and inherited `SafeElement` methods.
 * `SafeDocument` 고유 메서드 및 상속된 `SafeElement` 메서드를 실행함.
 */
function dispatchSafeDocument(
  doc: SafeDocument,
  method: string,
  args: readonly DeserializedRpcValue[],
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
  args: readonly DeserializedRpcValue[],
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
  args: readonly DeserializedRpcValue[],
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
  args: readonly DeserializedRpcValue[],
): RemoteMethodResult {
  switch (method) {
    case "getItem":
      return {
        found: true,
        value: storage.getItem(stringArgSchema.parse(args[0])),
      };
    case "setItem":
      return {
        found: true,
        value: storage.setItem(stringArgSchema.parse(args[0]), args[1]),
      };
    case "removeItem":
      return {
        found: true,
        value: storage.removeItem(stringArgSchema.parse(args[0])),
      };
    case "keys":
      return { found: true, value: storage.keys() };
    case "clear":
      return { found: true, value: storage.clear() };
    default:
      return { found: false };
  }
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
  args: readonly DeserializedRpcValue[],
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
