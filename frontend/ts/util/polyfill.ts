import { Buffer as BufferPolyfill } from "node:buffer";
import rfdc from "rfdc";
import type * as WebStreamsPolyfill from "web-streams-polyfill";
import { isIOS } from "../core/platform";
/**
 * Polyfill for structuredClone.
 * Falls back to rfdc (Really Fast Deep Clone) if structuredClone throws an error.
 */

/**
 * Typed optional view over globalThis used to install polyfill globals.
 * 폴리플 전역을 설치하는 데 사용되는 globalThis에 대한 타입이 있는 선택적 뷰.
 */
interface PolyfillGlobals {
  polyfilledDragDrop?: boolean;
  safeStructuredClone?: <T>(data: T) => T;
  Buffer?: typeof BufferPolyfill;
  ReadableStream?: typeof ReadableStream | typeof WebStreamsPolyfill.ReadableStream;
  WritableStream?: typeof WritableStream | typeof WebStreamsPolyfill.WritableStream;
  TransformStream?: typeof TransformStream | typeof WebStreamsPolyfill.TransformStream;
}

const polyfillGlobals: PolyfillGlobals = globalThis;

const rfdcClone = rfdc({
  circles: false,
});
export function safeStructuredClone<T>(data: T): T {
  try {
    return structuredClone(data);
  } catch {
    return rfdcClone(data);
  }
}

try {
  const testDom = document.createElement("div");
  const supports =
    "draggable" in testDom || ("ondragstart" in testDom && "ondrop" in testDom);
  testDom.remove();

  if (!supports || isIOS()) {
    polyfillGlobals.polyfilledDragDrop = true;
    void Promise.all([
      import("mobile-drag-drop"),
      import("mobile-drag-drop/scroll-behaviour"),
    ]).then(([{ polyfill }, { scrollBehaviourDragImageTranslateOverride }]) => {
      polyfill({
        dragImageTranslateOverride: scrollBehaviourDragImageTranslateOverride,
        forceApply: true,
      });
    });
  }
} catch {
  /* ignore */
}

polyfillGlobals.safeStructuredClone = safeStructuredClone;

if (polyfillGlobals.Buffer === undefined) {
  polyfillGlobals.Buffer = BufferPolyfill;
}

if (
  polyfillGlobals.ReadableStream === undefined ||
  polyfillGlobals.WritableStream === undefined ||
  polyfillGlobals.TransformStream === undefined
) {
  void import("web-streams-polyfill").then(
    ({ ReadableStream, WritableStream, TransformStream }) => {
      polyfillGlobals.WritableStream ??= WritableStream;
      polyfillGlobals.ReadableStream ??= ReadableStream;
      polyfillGlobals.TransformStream ??= TransformStream;
    },
  );
}
