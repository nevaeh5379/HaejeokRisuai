import {
  cleanIllustrationTags,
  retainIllustrationImageTags,
  describeIllustrationError,
  IllustrationQueue,
  validIllustration,
  normalizeIllustrationGenerationCount,
  type Illustration,
  type IllustrationMessage,
  type IllustrationTarget,
  type IllustrationErrorStage,
} from "./illustration.ts";

/**
 * Groups the latest message, its slot and active branch for a guarded transition.
 */
export interface IllustrationRecord {
  message: IllustrationMessage;
  item: Illustration;
  branchId?: string;
}

/**
 * Supplies platform-specific persistence, submodel, provider and asset operations.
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
  createImage(prompt: string, negativePrompt: string, target: IllustrationTarget): Promise<string>;
  storeImage(data: string): Promise<string>;
  removeImage(id: string): Promise<void>;
  summarizeError(error: unknown): string;
}

/**
 * Encodes all stable target IDs into an unambiguous queue/context key.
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
  failure?: { error: unknown };
};

interface ReadyBatchOptions {
  runtime: IllustrationRuntime;
  target: IllustrationTarget;
  record: IllustrationRecord;
  count: number;
  mode: "sequential" | "parallel";
}

interface RunContext {
  runtime: IllustrationRuntime;
  target: IllustrationTarget;
  version: number;
}

interface RunResources {
  storedId: string | undefined;
  stage: IllustrationErrorStage;
  failure: { error: unknown; stage: IllustrationErrorStage } | undefined;
}

function isRunStopped(state: { stopped: boolean }): boolean {
  return state.stopped;
}

function requireItemBatch(
  item: Illustration,
): NonNullable<Illustration["batch"]> {
  if (!item.batch) throw new Error("Illustration batch is missing");
  return item.batch;
}

function requireBatch(record: IllustrationRecord): NonNullable<Illustration["batch"]> {
  return requireItemBatch(record.item);
}

function requireEntry(record: IllustrationRecord, index: number) {
  const entry = requireBatch(record).entries.at(index);
  if (!entry) throw new Error("Illustration batch entry is missing");
  return entry;
}

async function* readyBatchEntries(options: ReadyBatchOptions): AsyncGenerator<ReadyEntry> {
  const { runtime, target, record, count, mode } = options;
  const indices = Array.from({ length: count }, (_, index) => index).filter(
    (index) => !requireBatch(record).entries[index]?.imageId,
  );
  if (mode === "sequential") {
    for (const index of indices) yield { index };
    return;
  }
  const ready: ReadyEntry[] = [];
  let next = 0;
  const state = { stopped: false };
  let wake = () => {};
  const worker = async () => {
    while (!state.stopped && next < indices.length) {
      const index = indices[next++];
      let result: ReadyEntry;
      try {
        const tags =
          requireBatch(record).entries[index]?.tags ??
          cleanIllustrationTags(await runtime.createTags(target, record));
        result = { index, tags };
      } catch (error) {
        result = { index, failure: { error } };
      }
      if (isRunStopped(state)) return;
      ready.push(result);
      wake();
      wake = () => {};
    }
  };
  const workers = Array.from({ length: Math.min(4, indices.length) }, worker);
  try {
    for (let completed = 0; completed < indices.length; completed++) {
      if (!ready.length) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      const result = ready.shift();
      if (result) yield result;
    }
  } finally {
    state.stopped = true;
    wake();
    await Promise.allSettled(workers);
  }
}

async function ensureBatch(
  context: RunContext,
): Promise<IllustrationRecord | null> {
  const record = await context.runtime.update(context.target, context.version, () => {});
  if (!record) return null;
  if (record.item.batch?.version === context.version) return record;
  const count = normalizeIllustrationGenerationCount(
    (await context.runtime.generationCount?.(context.target)) ??
      record.item.batch?.count ??
      1,
  );
  return context.runtime.update(context.target, context.version, ({ item }) => {
    retainIllustrationImageTags(item);
    const previous = item.batch?.entries ?? [
      { tags: item.tags, prompt: item.prompt, negativePrompt: item.negativePrompt },
    ];
    item.batch = {
      version: context.version,
      count,
      entries: Array.from({ length: count }, (_, index) => {
        const { tags, prompt, negativePrompt } = previous[index] ?? {};
        return { tags, prompt, negativePrompt };
      }),
    };
  });
}

async function setTagging(context: RunContext): Promise<boolean> {
  const record = await context.runtime.update(context.target, context.version, ({ item }) => {
    item.status = "tagging";
  });
  return record !== null;
}

async function ensureTags(
  context: RunContext,
  index: number,
  ready: ReadyEntry,
  record: IllustrationRecord,
): Promise<IllustrationRecord | null> {
  const entry = requireEntry(record, index);
  if (entry.tags) return record;
  if (!(await setTagging(context))) return null;
  const tags = cleanIllustrationTags(
    ready.tags ?? (await context.runtime.createTags(context.target, record)),
  );
  const prompts = await context.runtime.prompts(tags, context.target);
  return context.runtime.update(context.target, context.version, ({ item }) => {
    const batchEntry = requireItemBatch(item).entries[index];
    batchEntry.prompt = prompts.prompt;
    batchEntry.negativePrompt = prompts.negativePrompt;
    batchEntry.tags = tags;
  });
}

async function ensurePrompt(
  context: RunContext,
  index: number,
  record: IllustrationRecord,
  entry: { tags?: string; prompt?: string },
): Promise<IllustrationRecord | null> {
  if (entry.prompt) return record;
  const tags = entry.tags;
  if (!tags) throw new Error("Illustration entry has no tags");
  const prompts = await context.runtime.prompts(tags, context.target);
  return context.runtime.update(context.target, context.version, ({ item }) => {
    const batchEntry = requireItemBatch(item).entries[index];
    batchEntry.prompt = prompts.prompt;
    batchEntry.negativePrompt = prompts.negativePrompt;
  });
}

interface CompleteEntryOptions {
  context: RunContext;
  resources: RunResources;
  index: number;
  entry: { tags?: string; prompt?: string; negativePrompt?: string };
}

async function completeEntry(options: CompleteEntryOptions): Promise<void> {
  const { context, resources, index, entry } = options;
  const tags = entry.tags;
  const prompt = entry.prompt;
  if (!tags || !prompt) throw new Error("Illustration entry is incomplete");
  const record = await context.runtime.update(context.target, context.version, ({ item }) => {
    item.status = "generating";
    item.tags = tags;
    item.prompt = prompt;
    item.negativePrompt = entry.negativePrompt;
    delete item.error;
    delete item.errorDetails;
  });
  if (!record) return;
  resources.stage = "image";
  const data = await context.runtime.createImage(prompt, entry.negativePrompt ?? "", context.target);
  if (!(await context.runtime.update(context.target, context.version, () => {}))) return;
  resources.stage = "save";
  resources.storedId = await context.runtime.storeImage(data);
  const imageId = resources.storedId;
  const completed = await context.runtime.update(
    context.target,
    context.version,
    ({ message, item }) => {
      const token = `{{inlay::${imageId}}}`;
      item.imageIds = [
        ...new Set([
          ...(item.imageIds ?? []),
          ...(item.imageId ? [item.imageId] : []),
          imageId,
        ]),
      ];
      requireItemBatch(item).entries[index].imageId = imageId;
      const imageTags = item.imageTags ?? {};
      imageTags[imageId] = tags;
      item.imageTags = imageTags;
      message.data = message.data.replace(item.token, token);
      item.token = token;
      item.imageId = imageId;
    },
  );
  if (completed) resources.storedId = undefined;
}

async function processReady(
  context: RunContext,
  resources: RunResources,
  record: IllustrationRecord,
  ready: ReadyEntry,
): Promise<boolean> {
  const { index } = ready;
  resources.stage = "prepare";
  const current = await context.runtime.update(context.target, context.version, () => {});
  if (!current) return false;
  if (requireBatch(current).entries[index]?.imageId) return true;
  try {
    if (ready.failure) {
      resources.stage = "tags";
      throw ready.failure.error;
    }
    let prepared = await ensureTags(context, index, ready, current);
    if (!prepared) return false;
    let entry = requireEntry(prepared, index);
    prepared = await ensurePrompt(context, index, prepared, entry);
    if (!prepared) return false;
    entry = requireEntry(prepared, index);
    resources.stage = "image";
    await completeEntry({ context, resources, index, entry });
    return true;
  } catch (error) {
    resources.failure = { error, stage: resources.stage };
    return true;
  } finally {
    if (resources.storedId) {
      await context.runtime.removeImage(resources.storedId).catch(() => {});
      resources.storedId = undefined;
    }
  }
}

interface RunBatchOptions {
  context: RunContext;
  resources: RunResources;
  record: IllustrationRecord;
  count: number;
  mode: "sequential" | "parallel";
}

async function runBatch(options: RunBatchOptions): Promise<boolean> {
  const { context, resources, record, count, mode } = options;
  for await (const ready of readyBatchEntries({
    runtime: context.runtime,
    target: context.target,
    record,
    count,
    mode,
  })) {
    if (!(await processReady(context, resources, record, ready))) return false;
  }
  return true;
}

async function finalizeRun(
  context: RunContext,
  resources: RunResources,
): Promise<void> {
  await context.runtime.update(context.target, context.version, ({ item }) => {
    const failure = resources.failure;
    item.status = failure ? "failed" : "complete";
    if (failure) {
      item.error = context.runtime.summarizeError(failure.error);
      item.errorDetails = describeIllustrationError(failure.error, failure.stage);
    } else {
      delete item.error;
      delete item.errorDetails;
    }
  });
}

async function runVersion(
  context: RunContext,
  target: IllustrationTarget,
  version: number,
): Promise<void> {
  const resources: RunResources = { storedId: undefined, stage: "prepare", failure: undefined };
  try {
    const initial = await ensureBatch(context);
    if (!initial) return;
    const count = normalizeIllustrationGenerationCount(requireBatch(initial).count);
    const mode = (await context.runtime.tagRequestMode?.(context.target)) ?? "sequential";
    if (mode === "parallel" && !(await setTagging(context))) return;
    if (!(await runBatch({ context, resources, record: initial, count, mode }))) return;
    await finalizeRun(context, resources);
  } catch (error) {
    await context.runtime
      .update(context.target, version, ({ item }) => {
        item.status = "failed";
        item.error = context.runtime.summarizeError(error);
        item.errorDetails = describeIllustrationError(error, resources.stage);
      })
      .catch(() => {});
  } finally {
    if (resources.storedId) await context.runtime.removeImage(resources.storedId).catch(() => {});
  }
}

/**
 * Creates a serial tag-to-image runner shared by the app and Node adapters.
 */
export function createIllustrationRunner(runtime: IllustrationRuntime) {
  const queue = new IllustrationQueue();
  const run = (target: IllustrationTarget, version: number) =>
    queue.enqueue(`${illustrationJobKey(target)}:${version}`, () =>
      runVersion({ runtime, target, version }, target, version),
    );
  return {
    run,
    /**
     * Checks a specific version, or any pending version when omitted.
     */
    has: (target: IllustrationTarget, version?: number) =>
      version === undefined
        ? queue.hasPrefix(`${illustrationJobKey(target)}:`)
        : queue.has(`${illustrationJobKey(target)}:${version}`),
  };
}

/**
 * Validates a loaded record before either adapter changes state or applies a result.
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