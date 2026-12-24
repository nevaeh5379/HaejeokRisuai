import type {
  Message,
  groupChat,
  StreamingDisplayOptimizationMode,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { trimUntilPunctuation } from "../../util/util";
import {
  prepareScriptExecutionContext,
  processScriptFull,
  type ScriptExecutionContext,
} from "../scripts/scripts";
import { recordChatGenerationText } from "./generationStats";

export interface StreamDisplayOptions {
  reader: ReadableStreamDefaultReader<{ [key: string]: string }>;
  abortSignal: AbortSignal;
  selectedChar: number;
  selectedChat: number;
  nowChatroom: character | groupChat;
  characterId: string;
  chatId: string;
  messages: Message[];
  msgIndex: number;
  prefix: string;
  reformatContent: (data: string) => string;
  performanceMode: StreamingDisplayOptimizationMode;
  generationId: string;
  onModelComplete?: () => void;
}

export async function processStreamingRerollValues(
  options: StreamDisplayOptions,
  values: string[],
  currentProcessedValue: string,
) {
  const sql = await getSqlStorage();
  const removeIncompleteResponse =
    (await sql.setting.get("removeIncompleteResponse")) ?? false;
  const processedValues = [currentProcessedValue];
  const scriptContext =
    values.length > 1
      ? await prepareScriptExecutionContext(options.nowChatroom, {
          characterId: options.characterId,
          chatId: options.chatId,
        })
      : undefined;
  for (const value of values.slice(1)) {
    let result = value;
    if (removeIncompleteResponse) {
      result = trimUntilPunctuation(result);
    }

    const processed = await processScriptFull(
      options.nowChatroom,
      options.reformatContent(options.prefix + result),
      "editoutput",
      options.msgIndex,
      {},
      {
        characterId: options.characterId,
        chatId: options.chatId,
      },
      scriptContext,
    );
    processedValues.push(processed.data);
  }
  return processedValues;
}

const STREAM_PERSIST_MIN_INTERVAL_MS = 400;

interface StreamDisplayState {
  result: string;
  emoChanged: boolean;
  lastResponseChunk: Record<string, string>;
  streamAborted: boolean;
  receivedResult: boolean;
  pendingResult: string | null;
  flushError: unknown;
  removeIncompleteResponse: boolean;
  scriptContext?: ScriptExecutionContext;
  lastPersistedAt: number;
}

function targetMessage(options: StreamDisplayOptions): Message | undefined {
  return options.messages[options.msgIndex];
}

async function persistTargetMessage(
  options: StreamDisplayOptions,
  state?: StreamDisplayState,
  force = true,
) {
  const message = targetMessage(options);
  if (!message) return;
  const now = Date.now();
  if (
    !force &&
    state &&
    now - state.lastPersistedAt < STREAM_PERSIST_MIN_INTERVAL_MS
  ) {
    return;
  }
  const sql = await getSqlStorage();
  await sql.message.save(options.chatId, {
    ...message,
    position: options.msgIndex,
  });
  if (state) state.lastPersistedAt = Date.now();
}

async function writeDisplayResult(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
  result: string,
  deferPostProcessing: boolean,
) {
  const message = targetMessage(options);
  if (!message) return;
  if (deferPostProcessing) {
    message.data = options.reformatContent(options.prefix + result);
  } else {
    const processed = await processScriptFull(
      options.nowChatroom,
      options.reformatContent(options.prefix + result),
      "editoutput",
      options.msgIndex,
      {},
      {
        characterId: options.characterId,
        chatId: options.chatId,
      },
      state.scriptContext,
    );
    message.data = processed.data;
    state.emoChanged = processed.emoChanged;
  }
  await persistTargetMessage(options, state, false);
}

interface FlushRuntime {
  timer: ReturnType<typeof setTimeout> | null;
  frame: number | null;
  promise: Promise<void> | null;
  queued: boolean;
}

function isFlushQueued(runtime: FlushRuntime): boolean {
  return runtime.queued;
}

function hasPendingResult(state: StreamDisplayState): boolean {
  return state.pendingResult !== null;
}

function clearFlushSchedule(runtime: FlushRuntime) {
  if (runtime.timer !== null) clearTimeout(runtime.timer);
  if (runtime.frame !== null) cancelAnimationFrame(runtime.frame);
  runtime.timer = null;
  runtime.frame = null;
}

function flushPendingResults(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
  runtime: FlushRuntime,
  deferPostProcessing: boolean,
) {
  clearFlushSchedule(runtime);
  if (runtime.promise) {
    runtime.queued = true;
    return runtime.promise;
  }

  runtime.promise = (async () => {
    do {
      runtime.queued = false;
      const next = state.pendingResult;
      state.pendingResult = null;
      if (next !== null) {
        await writeDisplayResult(options, state, next, deferPostProcessing);
      }
    } while (isFlushQueued(runtime) || hasPendingResult(state));
  })().finally(() => {
    runtime.promise = null;
  });
  return runtime.promise;
}

function scheduleDisplayFlush(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
  runtime: FlushRuntime,
  flush: () => Promise<void>,
) {
  if (runtime.timer !== null || runtime.frame !== null) return;
  runtime.timer = setTimeout(() => {
    runtime.timer = null;
    runtime.frame = requestAnimationFrame(() => {
      runtime.frame = null;
      void flush().catch((error) => {
        state.flushError ??= error;
        void options.reader.cancel().catch(() => {});
      });
    });
  }, 125);
}

function createFlushController(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
  deferPostProcessing: boolean,
) {
  const runtime: FlushRuntime = {
    timer: null,
    frame: null,
    promise: null,
    queued: false,
  };
  const flush = () =>
    flushPendingResults(options, state, runtime, deferPostProcessing);
  const schedule = () => scheduleDisplayFlush(options, state, runtime, flush);
  return { flush, schedule };
}

function normalizeChunk(
  value: Record<string, string>,
  removeIncompleteResponse: boolean,
) {
  let result = value[Object.keys(value)[0]] || "";
  if (removeIncompleteResponse) {
    result = trimUntilPunctuation(result);
  }

  return result;
}

async function readNextStreamingChunk(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
) {
  try {
    return await options.reader.read();
  } catch (error) {
    if (options.abortSignal.aborted || state.streamAborted) {
      state.streamAborted = true;
      return null;
    }
    throw error;
  }
}

interface StreamingChunkControls {
  coalesceDisplay: boolean;
  deferPostProcessing: boolean;
  scheduleFlush: () => void;
}

async function applyStreamingChunk(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
  value: Record<string, string>,
  controls: StreamingChunkControls,
) {
  state.receivedResult = true;
  state.lastResponseChunk = value;
  state.result = normalizeChunk(value, state.removeIncompleteResponse);
  recordChatGenerationText(options.generationId, state.result);
  if (controls.coalesceDisplay) {
    state.pendingResult = state.result;
    controls.scheduleFlush();
    return;
  }
  await writeDisplayResult(
    options,
    state,
    state.result,
    controls.deferPostProcessing,
  );
}

async function readStreamingChunks(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
  controls: StreamingChunkControls,
) {
  while (!state.streamAborted) {
    const read = await readNextStreamingChunk(options, state);
    if (!read) break;
    if (read.value) {
      await applyStreamingChunk(options, state, read.value, controls);
    }

    if (read.done) break;
  }
}

async function applyFinalPostProcessing(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
) {
  const message = targetMessage(options);
  if (!message) return;
  const processed = await processScriptFull(
    options.nowChatroom,
    options.reformatContent(options.prefix + state.result),
    "editoutput",
    options.msgIndex,
    {},
    {
      characterId: options.characterId,
      chatId: options.chatId,
    },
    state.scriptContext,
  );
  message.data = processed.data;
  state.emoChanged = processed.emoChanged;
  await persistTargetMessage(options, state, true);
}

interface StreamingFinishOptions {
  coalesceDisplay: boolean;
  deferPostProcessing: boolean;
  flush: () => Promise<void>;
}

function throwStreamingError(error: unknown): never {
  if (error instanceof Error) throw error;
  throw new Error(String(error));
}

async function finishStreamingDisplay(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
  finish: StreamingFinishOptions,
) {
  const aborted = options.abortSignal.aborted || state.streamAborted;
  if (aborted) {
    if (state.pendingResult !== null) {
      const target = targetMessage(options);
      if (target) {
        target.data = options.reformatContent(
          options.prefix + state.pendingResult,
        );
      }
      state.pendingResult = null;
      await persistTargetMessage(options, state, true);
    }
    state.scriptContext = undefined;
    return;
  }
  if (finish.coalesceDisplay) {
    try {
      await finish.flush();
    } catch (error) {
      state.flushError ??= error;
    }
  }

  if (state.flushError !== null) throwStreamingError(state.flushError);
  if (finish.deferPostProcessing && state.receivedResult) {
    await applyFinalPostProcessing(options, state);
  } else if (state.receivedResult) {
    await persistTargetMessage(options, state, true);
  }
  state.scriptContext = undefined;
}

async function resetStreamingState(options: StreamDisplayOptions): Promise<void> {
  try {
    if (options.chatId) {
      const sql = await getSqlStorage();
      await sql.chat.update(options.chatId, {
        isStreaming: false,
        activeStreamingDisplayOptimizationMode: undefined,
      });
    }
  } finally {
    void options.reader.cancel().catch(() => {});
  }
}

function createStreamDisplayState(
  options: StreamDisplayOptions,
  removeIncompleteResponse: boolean,
  scriptContext?: ScriptExecutionContext,
): StreamDisplayState {
  return {
    result: "",
    emoChanged: false,
    lastResponseChunk: {},
    streamAborted: options.abortSignal.aborted,
    receivedResult: false,
    pendingResult: null,
    flushError: null,
    removeIncompleteResponse,
    scriptContext,
    lastPersistedAt: 0,
  };
}

function createAbortReader(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
) {
  return () => {
    state.streamAborted = true;
    void options.reader.cancel().catch(() => {});
  };
}

async function collectStreamingResult(
  options: StreamDisplayOptions,
  state: StreamDisplayState,
  aborted: boolean,
) {
  const rerolls = aborted
    ? []
    : await processStreamingRerollValues(
        options,
        Object.values(state.lastResponseChunk),
        targetMessage(options)?.data ?? "",
      );
  return {
    result: state.result,
    emoChanged: state.emoChanged,
    lastResponseChunk: state.lastResponseChunk,
    rerolls,
    aborted,
  };
}

export async function consumeStreamingDisplay(options: StreamDisplayOptions) {
  const sql = await getSqlStorage();
  const [removeIncompleteResponse, scriptContext] = await Promise.all([
    sql.setting.get("removeIncompleteResponse").then((v) => v ?? false),
    prepareScriptExecutionContext(options.nowChatroom, {
      characterId: options.characterId,
      chatId: options.chatId,
    }),
  ]);
  const state = createStreamDisplayState(
    options,
    removeIncompleteResponse,
    scriptContext,
  );
  const deferPostProcessing = options.performanceMode === "strong";
  const coalesceDisplay = options.performanceMode !== "off";
  const controller = createFlushController(options, state, deferPostProcessing);
  const abortReader = createAbortReader(options, state);
  const controls: StreamingChunkControls = {
    coalesceDisplay,
    deferPostProcessing,
    scheduleFlush: controller.schedule,
  };

  options.abortSignal.addEventListener("abort", abortReader, { once: true });
  try {
    await readStreamingChunks(options, state, controls);
    if (!state.streamAborted && !options.abortSignal.aborted)
    // Final display scripts and output triggers may call auxiliary models.
    // They belong to post-processing, after the main response has ended.
    {
      options.onModelComplete?.();
    }
  } finally {
    options.abortSignal.removeEventListener("abort", abortReader);
    try {
      await finishStreamingDisplay(options, state, {
        coalesceDisplay,
        deferPostProcessing,
        flush: controller.flush,
      });
    } finally {
      await resetStreamingState(options);
    }
  }

  const aborted = state.streamAborted || options.abortSignal.aborted;
  return await collectStreamingResult(options, state, aborted);
}
