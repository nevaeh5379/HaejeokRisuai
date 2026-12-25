import { DatabaseSnapshotTransfer } from "./databaseSnapshot.svelte";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import {
  getCharacterSnapshotCacheMeta,
  getChatSnapshotCacheMeta,
  type SnapshotTarget,
} from "../legacyStorageBridge";
import { GUEST_BRIDGE_SCRIPT } from "./guestBridge";
import {
  collectTransferables,
  replaceStreamsWithPorts,
  reconstructStreamsFromPorts,
} from "./streamBridge";
import {
  createRandomId,
  describeError,
  invokeMethod,
  isRemoteRequired,
  parseAbortSignalRef,
  parseCallbackRef,
  parseExecResult,
  parseRemoteRef,
  parseRpcMessage,
  plainObjectEntries,
  type AbortSignalMessage,
  type ApiArgument,
  type CallbackFunction,
  type CallbackReturnMessage,
  type CallMessage,
  type DynamicValue,
  type InvokeCallbackMessage,
  type PendingCallback,
  type ResponseMessage,
  type SnapshotCacheHit,
  type SnapshotCacheStore,
} from "./rpcTypes";

const PLAIN_SNAPSHOT_METHODS = new Set([
  "getCharacter",
  "getChar",
  "getCharacterFromIndex",
  "getChatFromIndex",
]);

/**
 * Extracts a valid snapshot target (`number | string`) from an RPC argument.
 * RPC 인자에서 유효한 스냅샷 대상(`number | string`)을 추출함.
 *
 * @param arg - Raw RPC argument. 원본 RPC 인자.
 * @returns Snapshot target, or `null` if invalid. 스냅샷 대상이며 유효하지 않으면 `null`.
 */
function resolveSnapshotTargetArg(arg: unknown): SnapshotTarget | null {
  return typeof arg === "string" || typeof arg === "number" ? arg : null;
}

/**
 * Checks whether a guest-side snapshot cache key matches the current clean
 * host snapshot so `postMessage` can reply with a tiny hit descriptor instead
 * of re-serializing the full character or chat payload.
 * 게스트 측 스냅샷 캐시 키가 현재 최신 호스트 스냅샷과 일치하는지 확인하여,
 * 전체 캐릭터·채팅 페이로드를 다시 직렬화하지 않고 경량 적중 응답만 보낼 수 있게 함.
 *
 * @param data - Incoming RPC call message. 수신된 RPC 호출 메시지.
 * @returns Snapshot cache hit descriptor, or `null` on miss. 스냅샷 캐시 적중 정보이며 미스 시 `null`.
 */
async function tryResolveSnapshotHit(
  data: CallMessage,
): Promise<SnapshotCacheHit | null> {
  if (data.type !== "CALL_ROOT") return null;
  const keys = data.snapshotKeys;
  if (!keys || keys.length === 0) return null;
  if (data.method === "getCharacter" || data.method === "getChar") {
    const chaId = activeSelection.chaId;
    if (!chaId) return null;
    const meta = await getCharacterSnapshotCacheMeta(chaId);
    if (meta && keys.includes(meta.snapshotKey)) {
      return { kind: "char", key: meta.snapshotKey, chatPage: meta.chatPage };
    }
    return null;
  }
  if (data.method === "getCharacterFromIndex") {
    const target = resolveSnapshotTargetArg(data.args[0]);
    if (target === null) return null;
    const meta = await getCharacterSnapshotCacheMeta(target);
    if (meta && keys.includes(meta.snapshotKey)) {
      return { kind: "char", key: meta.snapshotKey, chatPage: meta.chatPage };
    }
    return null;
  }
  if (data.method === "getChatFromIndex") {
    const charTarget = resolveSnapshotTargetArg(data.args[0]);
    const chatTarget = resolveSnapshotTargetArg(data.args[1]);
    if (charTarget === null || chatTarget === null) return null;
    const meta = await getChatSnapshotCacheMeta(charTarget, chatTarget);
    if (!meta) return null;
    if (
      meta.charSnapshotKey &&
      meta.chatIndex !== undefined &&
      keys.includes(meta.charSnapshotKey)
    ) {
      return {
        kind: "charChat",
        key: meta.charSnapshotKey,
        chatIndex: meta.chatIndex,
      };
    }
    if (keys.includes(meta.snapshotKey)) {
      return { kind: "chat", key: meta.snapshotKey };
    }
  }
  return null;
}

/**
 * Resolves the cache-store key to attach after a snapshot cache miss so the
 * guest iframe can reuse the payload on subsequent calls.
 * 스냅샷 캐시 미스 이후 게스트 iframe이 후속 호출에서 페이로드를 재사용할 수
 * 있도록 첨부할 캐시 저장 키를 확인함.
 *
 * @param data - Incoming RPC call message. 수신된 RPC 호출 메시지.
 * @param result - Resolved snapshot value. 조회된 스냅샷 값.
 * @returns Cache store metadata, or `undefined`. 캐시 저장 메타데이터 또는 `undefined`.
 */
async function resolveSnapshotStoreAfterInvoke(
  data: CallMessage,
  result: unknown,
): Promise<SnapshotCacheStore | undefined> {
  if (data.type !== "CALL_ROOT" || result === null || result === undefined) {
    return undefined;
  }
  if (data.method === "getCharacter" || data.method === "getChar") {
    const chaId = activeSelection.chaId;
    if (!chaId) return undefined;
    const meta = await getCharacterSnapshotCacheMeta(chaId);
    return meta ? { kind: "char", key: meta.snapshotKey } : undefined;
  }
  if (data.method === "getCharacterFromIndex") {
    const target = resolveSnapshotTargetArg(data.args[0]);
    if (target === null) return undefined;
    const meta = await getCharacterSnapshotCacheMeta(target);
    return meta ? { kind: "char", key: meta.snapshotKey } : undefined;
  }
  if (data.method === "getChatFromIndex") {
    const charTarget = resolveSnapshotTargetArg(data.args[0]);
    const chatTarget = resolveSnapshotTargetArg(data.args[1]);
    if (charTarget === null || chatTarget === null) return undefined;
    const meta = await getChatSnapshotCacheMeta(charTarget, chatTarget);
    return meta ? { kind: "chat", key: meta.snapshotKey } : undefined;
  }
  return undefined;
}

/**
 * Builds the HTML document loaded into a plugin iframe.
 * 플러그인 iframe에 로드할 HTML 문서를 생성함.
 *
 * @param nonce - Script nonce for the content security policy. 콘텐츠 보안 정책의 스크립트 nonce.
 * @param csp - Content security policy meta content. 콘텐츠 보안 정책 메타 콘텐츠.
 * @param userCode - Plugin code executed after the bridge initializes. 브리지 초기화 후 실행할 플러그인 코드.
 * @returns Complete iframe HTML document. 완성된 iframe HTML 문서.
 */
function buildIframeHtml(
  nonce: string,
  csp: string,
  userCode: string,
): string {
  return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta http-equiv="Content-Security-Policy" content="${csp}" id="csp-meta">
      </head>
      <body>
        <style>
            body {
                background-color: transparent;
            }
        </style>
        <script nonce="${nonce}">
            document.querySelector('meta#csp-meta')?.remove();
            (async () => {
                ${GUEST_BRIDGE_SCRIPT}
                (async () => {
                    ${userCode}
                })()
            })();
        </script>
      </body>
      </html>
    `;
}

export class SandboxHost {
  private iframe!: HTMLIFrameElement;
  private apiFactory: object;
  private nonce = crypto.randomUUID();
  private csp = `connect-src 'none'; script-src 'nonce-${this.nonce}' 'wasm-unsafe-eval'; frame-src 'none'; object-src 'none'; style-src * 'unsafe-inline'; default-src 'none'; img-src * data: blob:; font-src * data: blob:; media-src * data: blob:; base-uri 'none';`;

  private instanceRegistry = new Map<string, object>();
  private abortControllers = new Map<string, AbortController>();
  private messageHandlerRef: ((event: MessageEvent) => void) | null = null;
  private callbackWrapperCache = new Map<string, CallbackFunction>();

  private pendingCallbacks = new Map<string, PendingCallback>();

  // Teardown hooks for streams bridged over MessagePort. MessagePort has no
  // 'close' event in stable browsers, so without these the other side of an
  // active stream would wait forever once the iframe is gone.
  private activeStreamCleanups = new Set<() => void>();

  constructor(apiFactory: object) {
    this.apiFactory = apiFactory;
  }

  public executeInIframe(code: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const reqId = createRandomId("exec_");
      const handler = (event: MessageEvent) => {
        if (event.source !== this.iframe.contentWindow) return;
        const data = parseExecResult(event.data);
        if (!data || data.reqId !== reqId) return;
        window.removeEventListener("message", handler);
        if (data.error) reject(new Error(data.error));
        else resolve(data.result);
      };
      window.addEventListener("message", handler);
      this.iframe.contentWindow?.postMessage(
        {
          type: "EXECUTE_CODE",
          reqId,
          code,
        },
        "*",
      );
    });
  }

  private serialize(val: unknown): unknown {
    if (
      val &&
      typeof val === "object" &&
      !Array.isArray(val) &&
      isRemoteRequired(val)
    ) {
      const id = createRandomId("ref_");
      this.instanceRegistry.set(id, val);
      return { __type: "REMOTE_REF" as const, id };
    }
    if (val instanceof Response) {
      return {
        __type: "CALLBACK_STREAMS" as const,
        __specialType: "Response" as const,
        value: val.body,
        init: {
          status: val.status,
          statusText: val.statusText,
          headers: Array.from(val.headers.entries()),
        },
      };
    }
    if (val instanceof WritableStream || val instanceof TransformStream) {
      return {
        __type: "CALLBACK_STREAMS" as const,
        __specialType: "none" as const,
        value: val,
      };
    }
    return val;
  }

  private sanitizeCallbackArg(arg: ApiArgument): ApiArgument {
    if (!(arg instanceof AbortSignal)) return arg;
    const abortId = createRandomId("abort_");
    const ref = {
      __type: "ABORT_SIGNAL_REF" as const,
      abortId,
      aborted: arg.aborted,
    };
    if (!arg.aborted) {
      arg.addEventListener(
        "abort",
        () => {
          try {
            this.iframe.contentWindow?.postMessage(
              { type: "ABORT_SIGNAL" as const, abortId },
              "*",
            );
          } catch (error) {
            void error;
          }
        },
        { once: true },
      );
    }
    return ref;
  }

  private resolveCallbackRef(refId: string): CallbackFunction {
    const cached = this.callbackWrapperCache.get(refId);
    if (cached) return cached;
    const wrapper: CallbackFunction = (...innerArgs) => {
      return new Promise((resolve, reject) => {
        const reqId = createRandomId("cb_req_");
        this.pendingCallbacks.set(reqId, { resolve, reject });
        const sanitizedArgs = innerArgs.map((innerArg) =>
          this.sanitizeCallbackArg(innerArg),
        );
        const message: InvokeCallbackMessage = {
          type: "INVOKE_CALLBACK",
          id: refId,
          reqId,
          args: sanitizedArgs,
        };
        const transferables = collectTransferables(message);
        this.iframe.contentWindow?.postMessage(message, "*", transferables); // NOSONAR — sandboxed srcdoc iframe has opaque null origin; "*" is the only valid targetOrigin
      });
    };
    this.callbackWrapperCache.set(refId, wrapper);
    return wrapper;
  }

  private abortRefReplacement(
    value: DynamicValue,
    usedAbortIds: string[] | undefined,
  ): { handled: boolean; value: DynamicValue } {
    const abortRef = parseAbortSignalRef(value);
    if (!abortRef) return { handled: false, value };
    const controller = new AbortController();
    if (abortRef.aborted) controller.abort();
    else this.abortControllers.set(abortRef.abortId, controller);
    usedAbortIds?.push(abortRef.abortId);
    return { handled: true, value: controller.signal };
  }

  private convertAbortRefsInPlainObject(
    arg: unknown,
    usedAbortIds: string[] | undefined,
  ): unknown {
    const entries = plainObjectEntries(arg);
    if (!entries) return arg;
    let out: { [key: string]: DynamicValue } | null = null;
    for (let index = 0; index < entries.length; index++) {
      const [key, value] = entries[index];
      const replacement = this.abortRefReplacement(value, usedAbortIds);
      if (!replacement.handled) {
        if (out) out[key] = value;
        continue;
      }
      if (!out) {
        out = {};
        for (let prior = 0; prior < index; prior++) {
          out[entries[prior][0]] = entries[prior][1];
        }
      }
      out[key] = replacement.value;
    }
    return out ?? arg;
  }

  private deserializeSingleArg(
    arg: ApiArgument,
    usedAbortIds: string[] | undefined,
  ): ApiArgument {
    const callbackRef = parseCallbackRef(arg);
    if (callbackRef) return this.resolveCallbackRef(callbackRef.id);
    const remoteRef = parseRemoteRef(arg);
    if (remoteRef) {
      const instance = this.instanceRegistry.get(remoteRef.id);
      if (instance) return instance;
    }
    return this.convertAbortRefsInPlainObject(arg, usedAbortIds);
  }

  private deserializeArgs(
    args: ApiArgument[],
    usedAbortIds?: string[],
  ): ApiArgument[] {
    return args.map((arg) => this.deserializeSingleArg(arg, usedAbortIds));
  }

  private closeActiveStreams(): void {
    for (const cleanup of [...this.activeStreamCleanups]) {
      try {
        cleanup();
      } catch (error) {
        void error;
      }
    }
    this.activeStreamCleanups.clear();
  }

  private setupIframe(
    container: HTMLElement | HTMLIFrameElement,
    userCode: string,
  ): void {
    if (container instanceof HTMLIFrameElement) {
      this.iframe = container;
    } else {
      this.iframe = document.createElement("iframe");
      container.appendChild(this.iframe);
    }
    this.iframe.style.width = "100%";
    this.iframe.style.height = "100%";
    this.iframe.style.border = "none";
    this.iframe.style.backgroundColor = "transparent";
    this.iframe.setAttribute("data-risu-plugin-frame", "");
    this.iframe.setAttribute("allowTransparency", "true");
    this.iframe.sandbox.add("allow-scripts");
    this.iframe.sandbox.add("allow-modals");
    this.iframe.sandbox.add("allow-downloads");
    this.iframe.setAttribute("csp", this.csp);
    this.iframe.srcdoc = buildIframeHtml(this.nonce, this.csp, userCode);
  }

  private handleCallbackReturn(
    data: CallbackReturnMessage,
    ports: readonly MessagePort[],
  ): void {
    const req = this.pendingCallbacks.get(data.reqId);
    if (!req) return;
    if (data.error) {
      req.reject(new Error(data.error));
    } else {
      try {
        req.resolve(
          reconstructStreamsFromPorts(
            data.result,
            ports,
            this.activeStreamCleanups,
          ),
        );
      } catch (error) {
        req.reject(error);
      }
    }
    this.pendingCallbacks.delete(data.reqId);
  }

  private handleAbortSignal(data: AbortSignalMessage): void {
    const controller = this.abortControllers.get(data.abortId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(data.abortId);
    }
  }

  private invokeApiMethod(
    data: CallMessage,
    usedAbortIds: string[],
  ): unknown {
    const args = this.deserializeArgs(data.args, usedAbortIds);
    if (data.type === "CALL_ROOT") {
      const call = invokeMethod(this.apiFactory, data.method, args);
      if (!call.found) throw new Error(`API method ${data.method} not found`);
      return call.value;
    }
    const instance = this.instanceRegistry.get(data.id);
    if (!instance) throw new Error("Instance not found or released");
    const call = invokeMethod(instance, data.method, args);
    if (!call.found) {
      throw new Error(`Method ${data.method} missing on instance`);
    }
    return call.value;
  }

  private async sendDatabaseSnapshot(
    result: DatabaseSnapshotTransfer,
    data: CallMessage,
    streamCleanups: (() => void)[],
  ): Promise<void> {
    await result.send((operations) => {
      const ports: MessagePort[] = [];
      for (let index = 0; index < operations.length; index++) {
        const operation = operations[index];
        if (operation[0] !== "rootNative") continue;
        if (operation[2] instanceof ReadableStream) {
          const stream = replaceStreamsWithPorts(
            operation[2],
            this.activeStreamCleanups,
          );
          streamCleanups.push(...stream.cleanups);
          const portIndex = ports.length;
          ports.push(...stream.ports);
          operations[index] = ["stream", operation[1], portIndex];
        } else {
          operations[index] = ["native", operation[1], operation[2]];
        }
      }
      const transfers = collectTransferables(operations, ports);
      try {
        this.iframe.contentWindow?.postMessage(
          {
            type: "DATABASE_PART",
            reqId: data.reqId,
            databaseOps: operations,
          },
          "*",
          transfers,
        );
      } catch (error) {
        throw new Error(
          "Failed to post message to iframe: " +
            describeError(error, "Unknown error"),
          { cause: error },
        );
      } finally {
        operations.length = 0;
        transfers.length = 0;
      }
    });
  }

  private rollbackStreamCleanups(streamCleanups: (() => void)[]): void {
    for (const cleanup of streamCleanups) {
      try {
        cleanup();
      } catch (error) {
        void error;
      }
    }
    streamCleanups.length = 0;
  }

  private postCallResponse(
    data: CallMessage,
    response: ResponseMessage,
    transferables: Transferable[],
    streamCleanups: (() => void)[],
  ): void {
    try {
      this.iframe.contentWindow?.postMessage(response, "*", transferables);
    } catch (error) {
      this.rollbackStreamCleanups(streamCleanups);
      try {
        this.iframe.contentWindow?.postMessage(
          {
            type: "RESPONSE",
            reqId: data.reqId,
            error:
              "Failed to post message to iframe: " +
              describeError(error, "Unknown error"),
          },
          "*",
        );
      } catch (ignored) {
        void ignored;
      }
      console.error("Failed to post message to iframe:", error);
    } finally {
      delete response.result;
      transferables.length = 0;
    }
  }

  private async handleCall(data: CallMessage): Promise<void> {
    const response: ResponseMessage = { type: "RESPONSE", reqId: data.reqId };
    const usedAbortIds: string[] = [];
    let transferables: Transferable[] = [];
    let streamCleanups: (() => void)[] = [];
    try {
      const snapshotHit = await tryResolveSnapshotHit(data);
      if (snapshotHit) {
        response.snapshotHit = snapshotHit;
        this.postCallResponse(data, response, [], []);
        return;
      }
      const result = await this.invokeApiMethod(data, usedAbortIds);
      if (result instanceof DatabaseSnapshotTransfer) {
        await this.sendDatabaseSnapshot(result, data, streamCleanups);
        response.databaseSnapshot = true;
      } else if (
        data.type === "CALL_ROOT" &&
        PLAIN_SNAPSHOT_METHODS.has(data.method)
      ) {
        response.result = result;
        response.snapshotStore = await resolveSnapshotStoreAfterInvoke(
          data,
          result,
        );
      } else {
        response.result = this.serialize(result);
        const stream = replaceStreamsWithPorts(
          response.result,
          this.activeStreamCleanups,
        );
        response.result = stream.result;
        streamCleanups = stream.cleanups;
        transferables = collectTransferables(response, stream.ports);
      }
    } catch (error) {
      this.rollbackStreamCleanups(streamCleanups);
      delete response.result;
      response.error = describeError(error, "Host execution error");
    } finally {
      for (const id of usedAbortIds) this.abortControllers.delete(id);
    }
    this.postCallResponse(data, response, transferables, streamCleanups);
  }

  private async dispatchMessage(event: MessageEvent): Promise<void> {
    if (event.source !== this.iframe.contentWindow) return;
    const data = parseRpcMessage(event.data);
    if (!data) return;
    if (data.type === "CALLBACK_RETURN") {
      this.handleCallbackReturn(data, event.ports);
      return;
    }
    if (data.type === "ABORT_SIGNAL") {
      this.handleAbortSignal(data);
      return;
    }
    if (data.type === "RELEASE_INSTANCE") {
      this.instanceRegistry.delete(data.id);
      return;
    }
    await this.handleCall(data);
  }

  public run(container: HTMLElement | HTMLIFrameElement, userCode: string) {
    this.setupIframe(container, userCode);
    this.messageHandlerRef = (event: MessageEvent) => {
      void this.dispatchMessage(event);
    };
    window.addEventListener("message", this.messageHandlerRef);
    return () => {
      this.terminate();
    };
  }

  public terminate(): void {
    if (this.messageHandlerRef) {
      window.removeEventListener("message", this.messageHandlerRef);
      this.messageHandlerRef = null;
    }
    try {
      this.iframe.remove();
    } catch (error) {
      void error;
    }
    this.closeActiveStreams();
    this.instanceRegistry.clear();
    this.pendingCallbacks.clear();
    this.abortControllers.clear();
    this.callbackWrapperCache.clear();
  }
}
