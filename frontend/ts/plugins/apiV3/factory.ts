import { DatabaseSnapshotTransfer } from "./databaseSnapshot.svelte";
import { GUEST_BRIDGE_SCRIPT } from "./guestBridge";
import {
  collectTransferables,
  replaceStreamsWithPorts,
  reconstructStreamsFromPorts,
} from "./streamBridge";
import {
  abortSignalRefSchema,
  callbackRefSchema,
  createRandomId,
  describeError,
  execResultSchema,
  incomingRpcMessageSchema,
  readRpcRecordEntries,
  remoteRefSchema,
  rpcPayloadSchema,
  type AbortSignalMessage,
  type CallbackFunction,
  type CallbackReturnMessage,
  type CallMessage,
  type DeserializedRpcRecord,
  type DeserializedRpcValue,
  type InvokeCallbackMessage,
  type PendingCallback,
  type ResponseMessage,
  type RpcPayload,
} from "./rpcTypes";
import {
  extractRemoteInstance,
  type HostCallOutcome,
  type RemoteInstance,
  type ResolvedHostCall,
} from "../boundaries/rpc";
import { invokeRemoteInstanceMethod } from "./remoteDispatch";
import { invokeRootMethod } from "./rootDispatch";
import type { PluginV3Api } from "./v3.svelte";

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
  private apiFactory: PluginV3Api;
  private nonce = crypto.randomUUID();
  private csp = `connect-src 'none'; script-src 'nonce-${this.nonce}' 'wasm-unsafe-eval'; frame-src 'none'; object-src 'none'; style-src * 'unsafe-inline'; default-src 'none'; img-src * data: blob:; font-src * data: blob:; media-src * data: blob:; base-uri 'none';`;

  private instanceRegistry = new Map<string, RemoteInstance>();
  private abortControllers = new Map<string, AbortController>();
  private messageHandlerRef: ((event: MessageEvent) => void) | null = null;
  private callbackWrapperCache = new Map<string, CallbackFunction>();

  private pendingCallbacks = new Map<string, PendingCallback>();

  // Teardown hooks for streams bridged over MessagePort. MessagePort has no
  // 'close' event in stable browsers, so without these the other side of an
  // active stream would wait forever once the iframe is gone.
  private activeStreamCleanups = new Set<() => void>();

  constructor(apiFactory: PluginV3Api) {
    this.apiFactory = apiFactory;
  }

  public executeInIframe(code: string): Promise<RpcPayload | undefined> {
    return new Promise((resolve, reject) => {
      const reqId = createRandomId("exec_");
      const handler = (event: MessageEvent) => {
        if (event.source !== this.iframe.contentWindow) return;
        const parsed = execResultSchema.safeParse(event.data);
        if (!parsed.success || parsed.data.reqId !== reqId) return;
        window.removeEventListener("message", handler);
        if (parsed.data.error) reject(new Error(parsed.data.error));
        else resolve(parsed.data.result);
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

  private serializeOutcome(outcome: ResolvedHostCall): ResponseMessage["result"] {
    if (outcome.kind === "remote") {
      const id = createRandomId("ref_");
      this.instanceRegistry.set(id, outcome.instance);
      return { __type: "REMOTE_REF" as const, id };
    }
    if (outcome.kind === "response") {
      const val = outcome.response;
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
    if (outcome.kind === "stream") {
      return {
        __type: "CALLBACK_STREAMS" as const,
        __specialType: "none" as const,
        value: outcome.stream,
      };
    }
    if (outcome.kind === "payload") {
      return outcome.payload;
    }
    return undefined;
  }

  private sanitizeCallbackArg(arg: DeserializedRpcValue): RpcPayload {
    if (arg instanceof AbortSignal) {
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
    const remoteInstance = extractRemoteInstance(arg);
    if (remoteInstance) {
      const id = createRandomId("ref_");
      this.instanceRegistry.set(id, remoteInstance);
      return { __type: "REMOTE_REF" as const, id };
    }
    return rpcPayloadSchema.parse(arg);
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
        const transferables = collectTransferables(message.args);
        this.iframe.contentWindow?.postMessage(message, "*", transferables); // NOSONAR — sandboxed srcdoc iframe has opaque null origin; "*" is the only valid targetOrigin
      });
    };
    this.callbackWrapperCache.set(refId, wrapper);
    return wrapper;
  }

  private abortRefReplacement(
    value: RpcPayload,
    usedAbortIds: string[] | undefined,
  ): { handled: boolean; value: DeserializedRpcValue } {
    const abortRef = abortSignalRefSchema.safeParse(value);
    if (!abortRef.success) return { handled: false, value };
    const controller = new AbortController();
    if (abortRef.data.aborted) controller.abort();
    else this.abortControllers.set(abortRef.data.abortId, controller);
    usedAbortIds?.push(abortRef.data.abortId);
    return { handled: true, value: controller.signal };
  }

  private convertAbortRefsInPlainObject(
    arg: RpcPayload,
    usedAbortIds: string[] | undefined,
  ): DeserializedRpcValue {
    const entries = readRpcRecordEntries(arg);
    if (!entries) return arg;
    let out: DeserializedRpcRecord | null = null;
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
    arg: RpcPayload,
    usedAbortIds: string[] | undefined,
  ): DeserializedRpcValue {
    const callbackRef = callbackRefSchema.safeParse(arg);
    if (callbackRef.success) return this.resolveCallbackRef(callbackRef.data.id);
    const remoteRef = remoteRefSchema.safeParse(arg);
    if (remoteRef.success) {
      const instance = this.instanceRegistry.get(remoteRef.data.id);
      if (instance) return instance;
    }
    return this.convertAbortRefsInPlainObject(arg, usedAbortIds);
  }

  private deserializeArgs(
    args: readonly RpcPayload[],
    usedAbortIds?: string[],
  ): DeserializedRpcValue[] {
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
        req.reject(
          error instanceof Error
            ? error
            : new Error(describeError(error, "Callback error")),
        );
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
  ): () => Promise<ResolvedHostCall> {
    const args = this.deserializeArgs(data.args ?? [], usedAbortIds);
    let call: HostCallOutcome;
    if (data.type === "CALL_ROOT") {
      call = invokeRootMethod(this.apiFactory, data.method, args);
      if (!call.found) throw new Error(`API method ${data.method} not found`);
      return call.resolve;
    }
    const instance = this.instanceRegistry.get(data.id);
    if (!instance) throw new Error("Instance not found or released");
    call = invokeRemoteInstanceMethod(instance, data.method, args);
    if (!call.found) {
      throw new Error(`Method ${data.method} missing on instance`);
    }
    return call.resolve;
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
      const resolve = this.invokeApiMethod(data, usedAbortIds);
      const outcome = await resolve();
      if (outcome.kind === "snapshot") {
        await this.sendDatabaseSnapshot(outcome.transfer, data, streamCleanups);
        response.databaseSnapshot = true;
      } else {
        response.result = this.serializeOutcome(outcome);
        const stream = replaceStreamsWithPorts(
          response.result,
          this.activeStreamCleanups,
        );
        response.result = stream.result;
        streamCleanups = stream.cleanups;
        transferables = collectTransferables(response.result, stream.ports);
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
    const parsed = incomingRpcMessageSchema.safeParse(event.data);
    if (!parsed.success) return;
    const data = parsed.data;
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
