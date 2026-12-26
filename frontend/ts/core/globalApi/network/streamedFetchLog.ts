export interface FetchLogEntry {
  body: string;
  header: string;
  response: string;
  success: boolean;
  date: string;
  url: string;
  responseType?: string;
  chatId?: string;
  status?: number;
}

const MAX_RAW_FALLBACK_CHARS = 65536;
const MAX_NON_SSE_CHARS = 524288;

const BINARY_CONTENT_TYPE_PREFIXES = [
  "image/",
  "audio/",
  "video/",
  "font/",
];

const BINARY_CONTENT_TYPES = new Set([
  "application/octet-stream",
  "application/zip",
  "application/x-zip-compressed",
  "application/gzip",
  "application/x-gzip",
  "application/x-tar",
  "application/pdf",
  "application/wasm",
]);

export function isBinaryContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const mime = contentType.split(";")[0].trim().toLowerCase();
  if (!mime) return false;
  if (BINARY_CONTENT_TYPES.has(mime)) return true;
  return BINARY_CONTENT_TYPE_PREFIXES.some((prefix) => mime.startsWith(prefix));
}

function isEventStreamContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  return contentType.toLowerCase().includes("text/event-stream");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepClone<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = deepClone(v);
  }
  return out as T;
}

type SseFormat =
  | "unknown"
  | "openai_chat"
  | "openai_responses"
  | "anthropic"
  | "gemini";

class SseLogAccumulator {
  private format: SseFormat = "unknown";
  private matchedEventCount = 0;

  // OpenAI Chat Completions state
  private openaiChatMeta: Record<string, unknown> = {};
  private openaiChoices = new Map<
    number,
    {
      index: number;
      message: Record<string, unknown>;
      toolCalls: Map<number, Record<string, unknown>>;
      finish_reason?: unknown;
      extra: Record<string, unknown>;
    }
  >();

  // OpenAI Responses API state
  private responsesFinal: Record<string, unknown> | null = null;
  private responsesLatest: Record<string, unknown> | null = null;
  private responsesDeltaText = "";

  // Anthropic Messages API state
  private anthropicMessage: Record<string, unknown> | null = null;
  private anthropicBlocks = new Map<number, Record<string, unknown>>();

  // Gemini state
  private geminiMeta: Record<string, unknown> = {};
  private geminiCandidates = new Map<
    number,
    {
      index: number;
      role?: string;
      parts: Record<string, unknown>[];
      extra: Record<string, unknown>;
    }
  >();

  processDataPayload(payload: string): void {
    const trimmed = payload.trim();
    if (!trimmed || trimmed === "[DONE]") return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }

    if (!isPlainObject(parsed)) return;

    if (this.format === "unknown") {
      this.format = this.detectFormat(parsed);
    }

    switch (this.format) {
      case "openai_responses":
        this.applyOpenAIResponses(parsed);
        break;
      case "anthropic":
        this.applyAnthropic(parsed);
        break;
      case "gemini":
        this.applyGemini(parsed);
        break;
      case "openai_chat":
        this.applyOpenAIChat(parsed);
        break;
      default:
        break;
    }
  }

  private detectFormat(obj: Record<string, unknown>): SseFormat {
    const type = typeof obj.type === "string" ? obj.type : "";
    if (type.startsWith("response.")) {
      return "openai_responses";
    }
    if (
      type === "message_start" ||
      type === "content_block_start" ||
      type === "content_block_delta" ||
      type === "content_block_stop" ||
      type === "message_delta" ||
      type === "message_stop"
    ) {
      return "anthropic";
    }
    if (Array.isArray(obj.candidates) || isPlainObject(obj.usageMetadata)) {
      return "gemini";
    }
    if (
      Array.isArray(obj.choices) ||
      obj.object === "chat.completion.chunk" ||
      obj.object === "chat.completion"
    ) {
      return "openai_chat";
    }
    return "unknown";
  }

  private applyOpenAIResponses(obj: Record<string, unknown>): void {
    this.matchedEventCount++;
    const type = typeof obj.type === "string" ? obj.type : "";
    if (isPlainObject(obj.response)) {
      const cloned = deepClone(obj.response);
      this.responsesLatest = cloned;
      if (
        type === "response.completed" ||
        type === "response.incomplete" ||
        type === "response.failed"
      ) {
        this.responsesFinal = cloned;
      }
    } else if (
      type === "response.output_text.delta" &&
      typeof obj.delta === "string"
    ) {
      this.responsesDeltaText += obj.delta;
    }
  }

  private applyAnthropic(obj: Record<string, unknown>): void {
    this.matchedEventCount++;
    const type = typeof obj.type === "string" ? obj.type : "";
    if (type === "message_start" && isPlainObject(obj.message)) {
      this.anthropicMessage = deepClone(obj.message);
      if (Array.isArray(this.anthropicMessage.content)) {
        this.anthropicMessage.content.forEach((block, idx) => {
          if (isPlainObject(block)) {
            this.anthropicBlocks.set(idx, deepClone(block));
          }
        });
      }
      return;
    }

    if (type === "content_block_start" && isPlainObject(obj.content_block)) {
      const index = typeof obj.index === "number" ? obj.index : this.anthropicBlocks.size;
      this.anthropicBlocks.set(index, deepClone(obj.content_block));
      return;
    }

    if (type === "content_block_delta" && isPlainObject(obj.delta)) {
      const index = typeof obj.index === "number" ? obj.index : 0;
      const block = this.anthropicBlocks.get(index) ?? {};
      this.anthropicBlocks.set(index, block);
      const delta = obj.delta;
      if (delta.type === "text_delta" && typeof delta.text === "string") {
        block.type = block.type ?? "text";
        block.text = `${typeof block.text === "string" ? block.text : ""}${delta.text}`;
      } else if (
        delta.type === "thinking_delta" &&
        typeof delta.thinking === "string"
      ) {
        block.type = block.type ?? "thinking";
        block.thinking = `${typeof block.thinking === "string" ? block.thinking : ""}${delta.thinking}`;
      } else if (
        delta.type === "signature_delta" &&
        typeof delta.signature === "string"
      ) {
        block.signature = `${typeof block.signature === "string" ? block.signature : ""}${delta.signature}`;
      } else if (
        delta.type === "input_json_delta" &&
        typeof delta.partial_json === "string"
      ) {
        block._partial_json = `${typeof block._partial_json === "string" ? block._partial_json : ""}${delta.partial_json}`;
      }
      return;
    }

    if (type === "message_delta") {
      if (!this.anthropicMessage) {
        this.anthropicMessage = {};
      }
      if (isPlainObject(obj.delta)) {
        for (const [k, v] of Object.entries(obj.delta)) {
          if (v !== undefined) {
            this.anthropicMessage[k] = deepClone(v);
          }
        }
      }
      if (isPlainObject(obj.usage)) {
        const existingUsage = isPlainObject(this.anthropicMessage.usage)
          ? this.anthropicMessage.usage
          : {};
        this.anthropicMessage.usage = {
          ...existingUsage,
          ...deepClone(obj.usage),
        };
      }
    }
  }

  private applyGemini(obj: Record<string, unknown>): void {
    this.matchedEventCount++;
    for (const [k, v] of Object.entries(obj)) {
      if (k === "candidates" || v === undefined || v === null) continue;
      this.geminiMeta[k] = deepClone(v);
    }

    if (!Array.isArray(obj.candidates)) return;
    for (const rawCandidate of obj.candidates) {
      if (!isPlainObject(rawCandidate)) continue;
      const index =
        typeof rawCandidate.index === "number" ? rawCandidate.index : 0;
      let candidate = this.geminiCandidates.get(index);
      if (!candidate) {
        candidate = { index, parts: [], extra: {} };
        this.geminiCandidates.set(index, candidate);
      }

      for (const [k, v] of Object.entries(rawCandidate)) {
        if (k === "content" || k === "index" || v === undefined || v === null) {
          continue;
        }
        candidate.extra[k] = deepClone(v);
      }

      if (isPlainObject(rawCandidate.content)) {
        if (typeof rawCandidate.content.role === "string") {
          candidate.role = rawCandidate.content.role;
        }
        if (Array.isArray(rawCandidate.content.parts)) {
          for (const rawPart of rawCandidate.content.parts) {
            if (!isPlainObject(rawPart)) continue;
            const part = deepClone(rawPart);
            const last = candidate.parts[candidate.parts.length - 1];
            const isSimpleTextPart =
              typeof part.text === "string" &&
              Object.keys(part).every((key) => key === "text" || key === "thought");
            const lastIsMatchingTextPart =
              last !== undefined &&
              typeof last.text === "string" &&
              Object.keys(last).every((key) => key === "text" || key === "thought") &&
              Boolean(last.thought) === Boolean(part.thought);

            if (isSimpleTextPart && lastIsMatchingTextPart) {
              last.text = `${last.text as string}${part.text as string}`;
            } else {
              candidate.parts.push(part);
            }
          }
        }
      }
    }
  }

  private applyOpenAIChat(obj: Record<string, unknown>): void {
    this.matchedEventCount++;
    for (const [k, v] of Object.entries(obj)) {
      if (k === "choices" || v === undefined || v === null) continue;
      this.openaiChatMeta[k] = deepClone(v);
    }

    if (!Array.isArray(obj.choices)) return;
    for (const rawChoice of obj.choices) {
      if (!isPlainObject(rawChoice)) continue;
      const index = typeof rawChoice.index === "number" ? rawChoice.index : 0;
      let choice = this.openaiChoices.get(index);
      if (!choice) {
        choice = {
          index,
          message: {},
          toolCalls: new Map(),
          extra: {},
        };
        this.openaiChoices.set(index, choice);
      }

      for (const [k, v] of Object.entries(rawChoice)) {
        if (k === "delta" || k === "index" || v === undefined || v === null) {
          continue;
        }
        if (k === "finish_reason") {
          choice.finish_reason = v;
        } else if (k === "message" && isPlainObject(v)) {
          choice.message = { ...choice.message, ...deepClone(v) };
        } else {
          choice.extra[k] = deepClone(v);
        }
      }

      if (!isPlainObject(rawChoice.delta)) continue;
      const delta = rawChoice.delta;
      for (const [k, v] of Object.entries(delta)) {
        if (v === undefined || v === null) continue;
        if (k === "role" && typeof v === "string") {
          choice.message.role = v;
        } else if (
          (k === "content" ||
            k === "reasoning_content" ||
            k === "reasoning" ||
            k === "refusal") &&
          typeof v === "string"
        ) {
          choice.message[k] = `${typeof choice.message[k] === "string" ? choice.message[k] : ""}${v}`;
        } else if (k === "tool_calls" && Array.isArray(v)) {
          for (const rawTc of v) {
            if (!isPlainObject(rawTc)) continue;
            const tcIndex =
              typeof rawTc.index === "number"
                ? rawTc.index
                : choice.toolCalls.size;
            const tc = choice.toolCalls.get(tcIndex) ?? {};
            choice.toolCalls.set(tcIndex, tc);
            for (const [tk, tv] of Object.entries(rawTc)) {
              if (tv === undefined || tv === null || tk === "index") continue;
              if (tk === "function" && isPlainObject(tv)) {
                const fn = isPlainObject(tc.function) ? tc.function : {};
                tc.function = fn;
                if (typeof tv.name === "string") {
                  fn.name = `${typeof fn.name === "string" ? fn.name : ""}${tv.name}`;
                }
                if (typeof tv.arguments === "string") {
                  fn.arguments = `${typeof fn.arguments === "string" ? fn.arguments : ""}${tv.arguments}`;
                }
              } else {
                tc[tk] = deepClone(tv);
              }
            }
          }
        } else {
          choice.message[k] = deepClone(v);
        }
      }
    }
  }

  toJSONString(): string | null {
    if (this.matchedEventCount === 0) return null;

    if (this.format === "openai_responses") {
      if (this.responsesFinal) {
        return JSON.stringify(this.responsesFinal, null, 2);
      }
      if (this.responsesLatest) {
        const out = deepClone(this.responsesLatest);
        if (this.responsesDeltaText && !out.output_text) {
          out.output_text = this.responsesDeltaText;
        }
        return JSON.stringify(out, null, 2);
      }
      return null;
    }

    if (this.format === "anthropic") {
      if (!this.anthropicMessage && this.anthropicBlocks.size === 0) {
        return null;
      }
      const msg: Record<string, unknown> = this.anthropicMessage
        ? deepClone(this.anthropicMessage)
        : {};
      if (this.anthropicBlocks.size > 0) {
        msg.content = [...this.anthropicBlocks.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, block]) => {
            const finalized = deepClone(block);
            if (typeof finalized._partial_json === "string") {
              try {
                finalized.input = JSON.parse(finalized._partial_json);
              } catch {
                finalized.input = finalized._partial_json;
              }
              delete finalized._partial_json;
            }
            return finalized;
          });
      }
      return JSON.stringify(msg, null, 2);
    }

    if (this.format === "gemini") {
      const out: Record<string, unknown> = {};
      if (this.geminiCandidates.size > 0) {
        out.candidates = [...this.geminiCandidates.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, c]) => ({
            ...(c.parts.length > 0 || c.role
              ? {
                  content: {
                    ...(c.role ? { role: c.role } : {}),
                    parts: c.parts,
                  },
                }
              : {}),
            ...c.extra,
            index: c.index,
          }));
      }
      for (const [k, v] of Object.entries(this.geminiMeta)) {
        out[k] = v;
      }
      return JSON.stringify(out, null, 2);
    }

    if (this.format === "openai_chat") {
      const out: Record<string, unknown> = { ...this.openaiChatMeta };
      if (this.openaiChoices.size > 0) {
        out.choices = [...this.openaiChoices.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, c]) => {
            const message = deepClone(c.message);
            if (c.toolCalls.size > 0) {
              message.tool_calls = [...c.toolCalls.entries()]
                .sort((a, b) => a[0] - b[0])
                .map(([, tc]) => deepClone(tc));
            }
            return {
              index: c.index,
              message,
              ...(c.finish_reason !== undefined
                ? { finish_reason: c.finish_reason }
                : {}),
              ...c.extra,
            };
          });
      }
      return JSON.stringify(out, null, 2);
    }

    return null;
  }
}

export class StreamedFetchLogCollector {
  private readonly explicitSse: boolean;
  private detectedSse = false;
  private sseLineBuffer = "";
  private sseDataLines: string[] = [];
  private readonly sseAccumulator = new SseLogAccumulator();
  private rawText = "";
  private rawTruncated = false;

  constructor(contentType: string | null) {
    this.explicitSse = isEventStreamContentType(contentType);
    this.detectedSse = this.explicitSse;
  }

  push(chunk: string): void {
    if (!chunk) return;

    const rawLimit = this.detectedSse
      ? MAX_RAW_FALLBACK_CHARS
      : MAX_NON_SSE_CHARS;
    if (this.rawText.length < rawLimit) {
      const remaining = rawLimit - this.rawText.length;
      if (chunk.length <= remaining) {
        this.rawText += chunk;
      } else {
        this.rawText += chunk.slice(0, remaining);
        this.rawTruncated = true;
      }
    } else {
      this.rawTruncated = true;
    }

    if (!this.detectedSse) {
      const trimmedStart = this.rawText.trimStart();
      if (
        trimmedStart.startsWith("data:") ||
        trimmedStart.startsWith("event:")
      ) {
        this.detectedSse = true;
        this.feedSseText(this.rawText);
        return;
      }
      return;
    }

    this.feedSseText(chunk);
  }

  private feedSseText(text: string): void {
    this.sseLineBuffer += text;
    let newlineIndex = this.sseLineBuffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const rawLine = this.sseLineBuffer.slice(0, newlineIndex);
      this.sseLineBuffer = this.sseLineBuffer.slice(newlineIndex + 1);
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      this.processSseLine(line);
      newlineIndex = this.sseLineBuffer.indexOf("\n");
    }
  }

  private processSseLine(line: string): void {
    if (line === "") {
      this.flushSseEvent();
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    if (line.startsWith("data:")) {
      const value = line.slice(5);
      this.sseDataLines.push(value.startsWith(" ") ? value.slice(1) : value);
    }
  }

  private flushSseEvent(): void {
    if (this.sseDataLines.length === 0) return;
    const payload = this.sseDataLines.join("\n");
    this.sseDataLines = [];
    this.sseAccumulator.processDataPayload(payload);
  }

  finish(): string {
    if (this.detectedSse) {
      if (this.sseLineBuffer.length > 0) {
        const line = this.sseLineBuffer.endsWith("\r")
          ? this.sseLineBuffer.slice(0, -1)
          : this.sseLineBuffer;
        this.sseLineBuffer = "";
        this.processSseLine(line);
      }
      this.flushSseEvent();

      const formatted = this.sseAccumulator.toJSONString();
      if (formatted !== null) {
        return formatted;
      }
    }

    const trimmed = this.rawText.trim();
    if (!this.rawTruncated && trimmed.startsWith("{") || (!this.rawTruncated && trimmed.startsWith("["))) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        // Not valid JSON; return raw text as-is.
      }
    }

    if (this.rawTruncated) {
      return `${this.rawText}\n... [truncated]`;
    }
    return this.rawText;
  }
}

export function pipeFetchLogStream(
  entry: FetchLogEntry,
  readableStream: ReadableStream<Uint8Array>,
  contentType: string | null = null,
): ReadableStream<Uint8Array> {
  const [logStream, consumerStream] = readableStream.tee();
  const collector = new StreamedFetchLogCollector(contentType);

  (async () => {
    const reader = logStream.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          collector.push(decoder.decode(value, { stream: true }));
        }
      }
      collector.push(decoder.decode());
      entry.response = collector.finish();
    } catch (err) {
      const partial = collector.finish();
      entry.response =
        partial || (err instanceof Error ? err.message : String(err));
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // no-op
      }
    }
  })();

  return consumerStream;
}

export function attachFetchLogToResponse(
  entry: FetchLogEntry | null,
  response: Response,
): Response {
  if (!entry) return response;

  entry.status = response.status;
  entry.success = response.ok;

  if (!response.body || [101, 204, 205, 304].includes(response.status)) {
    entry.response = "";
    return response;
  }

  const contentType = response.headers.get("content-type");
  if (isBinaryContentType(contentType)) {
    entry.response = `[Binary response: ${contentType}]`;
    return response;
  }

  const pipedBody = pipeFetchLogStream(entry, response.body, contentType);
  return new Response(pipedBody, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });
}
