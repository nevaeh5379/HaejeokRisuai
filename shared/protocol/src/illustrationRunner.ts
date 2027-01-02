import { toBoundaryError } from "../boundaries/error.ts";
import {
  cleanIllustrationTags,
  collectIllustrationImageIds,
  describeIllustrationError,
  IllustrationQueue,
  normalizeIllustrationGenerationCount,
  retainIllustrationImageTags,
  validIllustration,
  type Illustration,
  type IllustrationBatchEntry,
  type IllustrationErrorStage,
  type IllustrationMessage,
  type IllustrationTarget,
} from "./illustration.ts";

/**
 * Groups the latest message, its slot and active branch for a guarded transition.
 *
 * 한국어: 검증된 상태 전환을 위해 최신 메시지, 삽화 자리, 활성 분기를 묶는 레코드.
 */
export interface IllustrationRecord {
  message: IllustrationMessage;
  item: Illustration;
  branchId?: string;
}

/**
 * Supplies platform-specific persistence, submodel, provider and asset operations.
 *
 * 한국어: 플랫폼별 저장, 보조 모델, 이미지 생성기, 자산 저장 동작을 제공하는 런타임 계약.
 */
export interface IllustrationRuntime {
  generationCount?(target: IllustrationTarget): Promise<number>;
  tagRequestMode?(
    target: IllustrationTarget,
  ): Promise<"sequential" | "parallel">;
  update(
    target: IllustrationTarget,
    version: number,
    change: (record: IllustrationRecord) => void,
  ): Promise<IllustrationRecord | null>;
  createTags(
    target: IllustrationTarget,
    record: IllustrationRecord,
  ): Promise<string>;
  prompts(
    tags: string,
    target: IllustrationTarget,
  ): Promise<{ prompt: string; negativePrompt: string }>;
  createImage(
    prompt: string,
    negativePrompt: string,
    target: IllustrationTarget,
  ): Promise<string>;
  storeImage(data: string): Promise<string>;
  removeImage(id: string): Promise<void>;
  summarizeError(error: Error): string;
}

/**
 * Encodes all stable target IDs into an unambiguous queue/context key.
 *
 * 한국어: 안정적인 대상 ID 4개를 모호하지 않은 큐·문맥 키로 직렬화하는 함수.
 */
export function illustrationJobKey(target: IllustrationTarget): string {
  return JSON.stringify([
    target.characterId,
    target.chatId,
    target.messageId,
    target.illustrationId,
  ]);
}

type ReadyEntry = {
  index: number;
  tags?: string;
  failure?: { error: Error };
};

interface RunContext {
  runtime: IllustrationRuntime;
  target: IllustrationTarget;
  version: number;
}

interface RunResources {
  storedId?: string;
  stage: IllustrationErrorStage;
  failure?: { error: Error; stage: IllustrationErrorStage };
}

function getBatch(item: Illustration): NonNullable<Illustration["batch"]> {
  if (!item.batch) throw new Error("Illustration batch is missing");
  return item.batch;
}

function getBatchEntry(
  item: Illustration,
  index: number,
): IllustrationBatchEntry {
  const entry = getBatch(item).entries.at(index);
  if (!entry) throw new Error("Illustration batch entry is missing");
  return entry;
}

async function* yieldReadyEntries(
  context: RunContext,
  record: IllustrationRecord,
  count: number,
  mode: "sequential" | "parallel",
): AsyncGenerator<ReadyEntry> {
  const batch = getBatch(record.item);
  const indices = Array.from({ length: count }, (_, i) => i).filter(
    (i) => !batch.entries[i]?.imageId,
  );
  if (mode === "sequential") {
    for (const index of indices) yield { index };
    return;
  }

  const ready: ReadyEntry[] = [];
  let next = 0;
  let stopped = false;
  let wake = () => {};
  const isStopped = () => stopped;

  const worker = async () => {
    while (!isStopped() && next < indices.length) {
      const index = indices[next++];
      let result: ReadyEntry;
      try {
        const tags =
          batch.entries[index]?.tags ??
          cleanIllustrationTags(
            await context.runtime.createTags(context.target, record),
          );
        result = { index, tags };
      } catch (error) {
        result = { index, failure: { error: toBoundaryError(error) } };
      }
      if (isStopped()) return;
      ready.push(result);
      wake();
      wake = () => {};
    }
  };

  const workers = Array.from({ length: Math.min(4, indices.length) }, worker);
  try {
    for (let done = 0; done < indices.length; done++) {
      if (!ready.length) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      const nextReady = ready.shift();
      if (nextReady) yield nextReady;
    }
  } finally {
    stopped = true;
    wake();
    await Promise.allSettled(workers);
  }
}

async function initializeBatch(
  context: RunContext,
): Promise<IllustrationRecord | null> {
  const requestedCount = await context.runtime.generationCount?.(
    context.target,
  );
  return context.runtime.update(context.target, context.version, ({ item }) => {
    if (item.batch?.version === context.version) return;
    const count = normalizeIllustrationGenerationCount(
      requestedCount ?? item.batch?.count ?? 1,
    );
    retainIllustrationImageTags(item);
    const previous = item.batch?.entries ?? [
      {
        tags: item.tags,
        prompt: item.prompt,
        negativePrompt: item.negativePrompt,
      },
    ];
    item.batch = {
      version: context.version,
      count,
      entries: Array.from({ length: count }, (_, i) => {
        const { tags, prompt, negativePrompt } = previous[i] ?? {};
        return { tags, prompt, negativePrompt };
      }),
    };
  });
}

async function resolveEntryPrompt(
  context: RunContext,
  index: number,
  ready: ReadyEntry,
  current: IllustrationRecord,
): Promise<IllustrationBatchEntry | null> {
  const entry = getBatchEntry(current.item, index);
  let tags = entry.tags;
  if (!tags) {
    const marked = await context.runtime.update(
      context.target,
      context.version,
      ({ item }) => {
        item.status = "tagging";
      },
    );
    if (!marked) return null;
    tags = cleanIllustrationTags(
      ready.tags ?? (await context.runtime.createTags(context.target, current)),
    );
  }
  if (entry.prompt) return { ...entry, tags };
  const prompts = await context.runtime.prompts(tags, context.target);
  const updated = await context.runtime.update(
    context.target,
    context.version,
    ({ item }) => {
      const targetEntry = getBatchEntry(item, index);
      targetEntry.tags = tags;
      targetEntry.prompt = prompts.prompt;
      targetEntry.negativePrompt = prompts.negativePrompt;
    },
  );
  return updated ? getBatchEntry(updated.item, index) : null;
}

async function generateAndStoreEntry(
  context: RunContext,
  resources: RunResources,
  index: number,
  entry: IllustrationBatchEntry,
): Promise<void> {
  const { tags, prompt } = entry;
  if (!tags || !prompt) throw new Error("Illustration entry is incomplete");
  const marked = await context.runtime.update(
    context.target,
    context.version,
    ({ item }) => {
      item.status = "generating";
      item.tags = tags;
      item.prompt = prompt;
      item.negativePrompt = entry.negativePrompt;
      delete item.error;
      delete item.errorDetails;
    },
  );
  if (!marked) return;

  resources.stage = "image";
  const data = await context.runtime.createImage(
    prompt,
    entry.negativePrompt ?? "",
    context.target,
  );
  if (!(await context.runtime.update(context.target, context.version, () => {}))) {
    return;
  }

  resources.stage = "save";
  const imageId = await context.runtime.storeImage(data);
  resources.storedId = imageId;
  const completed = await context.runtime.update(
    context.target,
    context.version,
    ({ message, item }) => {
      const token = `{{inlay::${imageId}}}`;
      item.imageIds = collectIllustrationImageIds({
        imageIds: [...collectIllustrationImageIds(item), imageId],
      });
      getBatchEntry(item, index).imageId = imageId;
      item.imageTags = { ...item.imageTags, [imageId]: tags };
      message.data = message.data.replace(item.token, token);
      item.token = token;
      item.imageId = imageId;
    },
  );
  if (completed) resources.storedId = undefined;
}

async function processEntry(
  context: RunContext,
  resources: RunResources,
  ready: ReadyEntry,
): Promise<boolean> {
  resources.stage = "prepare";
  const current = await context.runtime.update(
    context.target,
    context.version,
    () => {},
  );
  if (!current) return false;
  if (getBatch(current.item).entries[ready.index]?.imageId) return true;
  try {
    if (ready.failure) {
      resources.stage = "tags";
      throw ready.failure.error;
    }
    const entry = await resolveEntryPrompt(context, ready.index, ready, current);
    if (!entry) return false;
    resources.stage = "image";
    await generateAndStoreEntry(context, resources, ready.index, entry);
    return true;
  } catch (error) {
    resources.failure = { error: toBoundaryError(error), stage: resources.stage };
    return true;
  } finally {
    if (resources.storedId) {
      await context.runtime.removeImage(resources.storedId).catch(() => {});
      resources.storedId = undefined;
    }
  }
}

async function runVersion(context: RunContext): Promise<void> {
  const resources: RunResources = { stage: "prepare" };
  try {
    const initial = await initializeBatch(context);
    if (!initial) return;
    const count = normalizeIllustrationGenerationCount(
      getBatch(initial.item).count,
    );
    const mode =
      (await context.runtime.tagRequestMode?.(context.target)) ?? "sequential";
    if (mode === "parallel") {
      const marked = await context.runtime.update(
        context.target,
        context.version,
        ({ item }) => {
          item.status = "tagging";
        },
      );
      if (!marked) return;
    }
    for await (const ready of yieldReadyEntries(context, initial, count, mode)) {
      if (!(await processEntry(context, resources, ready))) return;
    }
    await context.runtime.update(context.target, context.version, ({ item }) => {
      const failure = resources.failure;
      item.status = failure ? "failed" : "complete";
      if (failure) {
        item.error = context.runtime.summarizeError(failure.error);
        item.errorDetails = describeIllustrationError(
          failure.error,
          failure.stage,
        );
      } else {
        delete item.error;
        delete item.errorDetails;
      }
    });
  } catch (error) {
    const normalized = toBoundaryError(error);
    await context.runtime
      .update(context.target, context.version, ({ item }) => {
        item.status = "failed";
        item.error = context.runtime.summarizeError(normalized);
        item.errorDetails = describeIllustrationError(normalized, resources.stage);
      })
      .catch(() => {});
  } finally {
    if (resources.storedId) {
      await context.runtime.removeImage(resources.storedId).catch(() => {});
    }
  }
}

/**
 * Creates a serial tag-to-image runner shared by the app and Node adapters.
 *
 * 한국어: 앱과 Node 어댑터가 공유하는 순차 태그-이미지 실행기를 생성하는 함수.
 */
export function createIllustrationRunner(runtime: IllustrationRuntime) {
  const queue = new IllustrationQueue();
  return {
    run: (target: IllustrationTarget, version: number) =>
      queue.enqueue(`${illustrationJobKey(target)}:${version}`, () =>
        runVersion({ runtime, target, version }),
      ),
    /**
     * Checks a specific version, or any pending version when omitted.
     *
     * 한국어: 특정 버전 또는 생략 시 대기 중인 모든 버전을 확인하는 함수.
     */
    has: (target: IllustrationTarget, version?: number) =>
      version === undefined
        ? queue.hasPrefix(`${illustrationJobKey(target)}:`)
        : queue.has(`${illustrationJobKey(target)}:${version}`),
  };
}

/**
 * Validates a loaded record before either adapter changes state or applies a result.
 *
 * 한국어: 어댑터가 상태를 변경하거나 결과를 반영하기 전에 레코드 유효성을 검증하는 함수.
 */
export function canUpdateIllustration(
  record: IllustrationRecord,
  version: number,
): boolean {
  return validIllustration(
    record.message,
    record.item,
    record.branchId,
    version,
  );
}
