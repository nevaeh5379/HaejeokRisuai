import { z } from "zod";
import { SafeLocalPluginStorage } from "../pluginSafeClass";
import {
  foundHostResult,
  parseRpcArg,
  type HostCallOutcome,
  type RemoteInstance,
} from "../boundaries/rpc";
export { extractRemoteInstance } from "../boundaries/rpc";
export type { RemoteInstance };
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

type RemoteMethodResult = HostCallOutcome;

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
      return foundHostResult(el.remove());
    case "focus":
      return foundHostResult(el.focus());
    case "innerText":
      return foundHostResult(el.innerText());
    case "textContent":
      return foundHostResult(el.textContent());
    case "getStyleAttribute":
      return foundHostResult(el.getStyleAttribute());
    case "getClassName":
      return foundHostResult(el.getClassName());
    case "getChildren":
      return foundHostResult(el.getChildren());
    case "getParent":
      return foundHostResult(el.getParent());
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
    return foundHostResult(el.getInnerHTML());
  }
  if (method === "getOuterHTML") {
    return foundHostResult(el.getOuterHTML());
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
      return foundHostResult(el.clientHeight());
    case "clientWidth":
      return foundHostResult(el.clientWidth());
    case "clientTop":
      return foundHostResult(el.clientTop());
    case "clientLeft":
      return foundHostResult(el.clientLeft());
    case "nodeName":
      return foundHostResult(el.nodeName());
    case "nodeType":
      return foundHostResult(el.nodeType());
    case "getClientRects":
      return foundHostResult(el.getClientRects());
    case "getBoundingClientRect":
      return foundHostResult(el.getBoundingClientRect());
    case "cloneNode":
      return foundHostResult(
        el.cloneNode(parseRpcArg(args[0], optionalBooleanSchema)),
      );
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
      return foundHostResult(
        el.setTextContent(parseRpcArg(args[0], stringArgSchema)),
      );
    case "setInnerText":
      return foundHostResult(
        el.setInnerText(parseRpcArg(args[0], stringArgSchema)),
      );
    case "setStyleAttribute":
      return foundHostResult(
        el.setStyleAttribute(parseRpcArg(args[0], stringArgSchema)),
      );
    case "addClass":
      return foundHostResult(
        el.addClass(parseRpcArg(args[0], stringArgSchema)),
      );
    case "removeClass":
      return foundHostResult(
        el.removeClass(parseRpcArg(args[0], stringArgSchema)),
      );
    case "setClassName":
      return foundHostResult(
        el.setClassName(parseRpcArg(args[0], stringArgSchema)),
      );
    case "setInnerHTML":
      return foundHostResult(
        el.setInnerHTML(parseRpcArg(args[0], stringArgSchema)),
      );
    case "setOuterHTML":
      return foundHostResult(
        el.setOuterHTML(parseRpcArg(args[0], stringArgSchema)),
      );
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
      return foundHostResult(
        el.hasClass(parseRpcArg(args[0], stringArgSchema)),
      );
    case "querySelectorAll":
      return foundHostResult(
        el.querySelectorAll(parseRpcArg(args[0], stringArgSchema)),
      );
    case "querySelector":
      return foundHostResult(
        el.querySelector(parseRpcArg(args[0], stringArgSchema)),
      );
    case "getElementById":
      return foundHostResult(
        el.getElementById(parseRpcArg(args[0], stringArgSchema)),
      );
    case "getElementsByClassName":
      return foundHostResult(
        el.getElementsByClassName(parseRpcArg(args[0], stringArgSchema)),
      );
    case "matches":
      return foundHostResult(el.matches(parseRpcArg(args[0], stringArgSchema)));
    case "getAttribute":
      return foundHostResult(
        el.getAttribute(parseRpcArg(args[0], stringArgSchema)),
      );
    case "getStyle":
      return foundHostResult(
        el.getStyle(parseRpcArg(args[0], stringArgSchema)),
      );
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
      return foundHostResult(el.appendChild(requireSafeElement(args[0], "child")));
    case "removeChild":
      return foundHostResult(el.removeChild(requireSafeElement(args[0], "child")));
    case "prepend":
      return foundHostResult(el.prepend(requireSafeElement(args[0], "child")));
    case "replaceWith":
      return foundHostResult(el.replaceWith(requireSafeElement(args[0], "newElement")));
    case "replaceChild":
      return foundHostResult(el.replaceChild(
          requireSafeElement(args[0], "newChild"),
          requireSafeElement(args[1], "oldChild"),
        ));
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
      return foundHostResult(
        el.setAttribute(
          parseRpcArg(args[0], stringArgSchema),
          parseRpcArg(args[1], stringArgSchema),
        ),
      );
    case "setStyle":
      return foundHostResult(
        el.setStyle(
          parseRpcArg(args[0], stringArgSchema),
          parseRpcArg(args[1], stringArgSchema),
        ),
      );
    case "scrollIntoView":
      return foundHostResult(
        el.scrollIntoView(parseRpcArg(args[0], scrollIntoViewOptionsSchema)),
      );
    case "addEventListener": {
      if (typeof args[1] !== "function") {
        throw new TypeError("Expected event listener function");
      }
      return foundHostResult(
        el.addEventListener(
          parseRpcArg(args[0], stringArgSchema),
          (event: PluginEventData) => {
            const cb = args[1];
            if (typeof cb === "function") {
              void cb(event);
            }
          },
          parseRpcArg(args[2], eventListenerOptionsSchema),
        ),
      );
    }
    case "removeEventListener":
      return foundHostResult(
        el.removeEventListener(
          parseRpcArg(args[0], stringArgSchema),
          parseRpcArg(args[1], stringArgSchema),
          parseRpcArg(args[2], eventListenerOptionsSchema),
        ),
      );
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
    return foundHostResult(
      doc.createElement(parseRpcArg(args[0], stringArgSchema)),
    );
  }
  if (method === "createAnchorElement") {
    return foundHostResult(
      doc.createAnchorElement(parseRpcArg(args[0], stringArgSchema)),
    );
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
  if (method === "length") return foundHostResult(arr.length());
  if (method === "at") {
    return foundHostResult(arr.at(parseRpcArg(args[0], numberArgSchema)));
  }
  if (method === "push") {
    if (arr instanceof SafeElementArray) {
      arr.push(requireSafeElement(args[0], "item"));
      return foundHostResult(undefined);
    }
    if (!(args[0] instanceof SafeMutationRecord)) {
      throw new TypeError("Expected SafeMutationRecord for item");
    }
    arr.push(args[0]);
    return foundHostResult(undefined);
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
    if (method === "getType") return foundHostResult(target.getType());
    if (method === "getTarget") {
      return foundHostResult(target.getTarget());
    }
    if (method === "getAddedNodes") {
      return foundHostResult(target.getAddedNodes());
    }
    return { found: false };
  }
  if (method === "observe") {
    target.observe(
      requireSafeElement(args[0], "element"),
      parseRpcArg(args[1], mutationObserverInitSchema),
    );
    return foundHostResult(undefined);
  }
  if (method === "disconnect") {
    target.disconnect();
    return foundHostResult(undefined);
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
      return foundHostResult(
        storage.getItem(parseRpcArg(args[0], stringArgSchema)),
      );
    case "setItem":
      return foundHostResult(
        storage.setItem(parseRpcArg(args[0], stringArgSchema), args[1]),
      );
    case "removeItem":
      return foundHostResult(
        storage.removeItem(parseRpcArg(args[0], stringArgSchema)),
      );
    case "keys":
      return foundHostResult(storage.keys());
    case "clear":
      return foundHostResult(storage.clear());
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
