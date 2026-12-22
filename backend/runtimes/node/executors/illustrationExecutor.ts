import { randomUUID } from "node:crypto";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  isIllustrationBusy,
  needsIllustrationTags,
  prepareIllustrationRegeneration,
  retainIllustrationImageTags,
  resolveIllustrationSettings,
  illustrationSourceHash,
  summarizeIllustrationError,
  type Illustration,
  type IllustrationAction,
  type IllustrationJobResponse,
  type IllustrationMessage,
  type IllustrationOverrides,
  type IllustrationSettings,
  type IllustrationStatus,
  type IllustrationTagRequest,
  type IllustrationTarget,
} from "../../../../shared/protocol/src/illustration.ts";
import type { SettingFields } from "../../../../shared/protocol/domain/setting.ts";
import type { ISqlStorage } from "../../../../shared/storage/src/sqlStorage.ts";
import type {
  SqlCommit,
  SqlCommitResult,
} from "../../../../shared/protocol/src/sqlCommit.ts";
import {
  canUpdateIllustration,
  createIllustrationRunner,
  illustrationJobKey,
  type IllustrationRecord,
} from "../../../../shared/protocol/src/illustrationRunner.ts";
import {
  readIllustrationMessage,
  type IllustrationStorageReader,
} from "../../../../shared/protocol/src/illustrationStorage.ts";
import {
  executeImageGeneration,
  type ImageGenerationRuntime,
} from "../../../../shared/protocol/src/imageGeneration.ts";
import { loadImageGenerationSettings } from "./imageGenerationSettings.ts";
import { executorRouteGuards } from "./executorRouteGuards.ts";
import { parseIllustrationSettings } from "./illustrationSettings.ts";
import {
  parseTagRequest,
  runTagRequest,
  type TagRequestContext,
} from "./illustrationTagRequest.ts";

export { decodeIllustrationTagResponse } from "./illustrationTagResponse.ts";

// Include jobs still awaiting SQL acceptance so that chain cannot retain unlimited bodies.
const MAX_PENDING_JOBS = 8;
const MAX_PENDING_REQUEST_BYTES = 32 * 1024 * 1024;
const MAX_TAG_REQUEST_BYTES = 16 * 1024 * 1024;
const UPDATE_ATTEMPTS = 5;
const TARGET_ID_MAX_LENGTH = 256;

class IllustrationQueueFullError extends Error {
  constructor() {
    super("Illustration queue is full. Retry after pending jobs finish.");
  }
}

/** Character fields read by the illustration executor. 삽화 실행기가 읽는 캐릭터 필드. */
type IllustrationCharacter = {
  type: "character" | "group";
  illustration?: IllustrationOverrides;
  chats?: Array<{ id: string }>;
  image?: string;
};

type Storage = IllustrationStorageReader & {
  /**
   * Loads character metadata used to validate chat ownership and generation settings.
   * 채팅 소속 및 생성 설정 검증에 사용할 캐릭터 메타데이터를 읽는다.
   */
  loadCharacter(id: string): Promise<IllustrationCharacter>;
  /**
   * Reads a single setting without loading the full application database.
   * 앱 데이터베이스 전체를 읽지 않고 설정 항목 하나를 읽는다.
   */
  loadSettingKey<K extends keyof SettingFields>(
    key: K,
  ): Promise<SettingFields[K] | undefined>;
  /**
   * Reads the SQL revision used to reject stale message commits.
   * 오래된 메시지 저장을 거부하기 위한 SQL 리비전을 읽는다.
   */
  getStorageSyncSummary(): Promise<{ revision: number }>;
};

/**
 * Dependencies for server persistence and image transport.
 * 서버 저장소 및 이미지 전송 의존성.
 */
interface Dependencies {
  /** Resolves the currently active SQL storage backend. 현재 활성 SQL 저장소를 반환한다. */
  getStorage(): Storage;
  /**
   * Commits a revision-guarded mutation through the SQL notification path.
   * SQL 변경 알림 경로로 리비전 검증 변경을 저장한다.
   */
  commit(commit: SqlCommit): Promise<SqlCommitResult>;
  imageRuntime: ImageGenerationRuntime;
  /** Saves image data durably and returns its inlay ID. 이미지 데이터를 영구 저장하고 인레이 ID를 반환한다. */
  storeImage(data: string): Promise<string>;
  /** Removes a stored image when its message update is invalidated. 메시지 갱신이 무효화된 저장 이미지를 제거한다. */
  removeImage(id: string): Promise<void>;
  fetchImpl?: typeof fetch;
  onProgress?(target: IllustrationTarget): void;
}

/** Shared mutable state of one executor instance. 실행기 인스턴스의 공유 가변 상태. */
interface ExecutorContext {
  deps: Dependencies;
  runId: string;
  inputs: Map<string, IllustrationTagRequest | undefined>;
  accepting: Set<string>;
  pendingJobs: number;
  pendingRequestBytes: number;
  acceptance: Promise<unknown>;
}

/** Detached runner surface returned by the shared illustration runner. 공통 삽화 실행기가 반환하는 독립 실행기 표면. */
type NodeIllustrationRunner = ReturnType<typeof createIllustrationRunner>;

/** Pending-accounting handle shared by acceptance and the detached run. 접수와 독립 실행이 공유하는 대기 계산 핸들. */
interface AcceptanceRelease {
  release(): void;
  handedToRunner: boolean;
}

/** Route registration options. 라우트 등록 옵션. */
interface IllustrationRouteOptions {
  auth?: MiddlewareHandler;
  limiter?: MiddlewareHandler;
  jsonParser?: unknown;
}

/** Bound handlers consumed by the route registration. 라우트 등록이 사용하는 바인딩된 핸들러. */
interface IllustrationRouteHandlers {
  accept(raw: unknown): Promise<IllustrationJobResponse>;
  get(target: IllustrationTarget): Promise<IllustrationJobResponse>;
}

/** Reads a character with its chat ownership list. 캐릭터와 채팅 소속 목록을 읽는다. */
async function readCharacterView(storage: ISqlStorage, id: string) {
  const fields = await storage.character.read(
    id,
    "type",
    "illustration",
    "image",
  );
  const chatCount = await storage.chat.count(id);
  const chats =
    chatCount > 0
      ? await storage.chat.list(id, { offset: 0, limit: chatCount })
      : [];
  return {
    type: fields.type,
    illustration: fields.illustration,
    image: fields.image,
    chats: chats.map((chat) => ({ id: chat.id })),
  };
}

/**
 * Builds the minimal storage view the executor needs from full SQL storage.
 * Reads only two settings, one character, and that character's chat ownership.
 * 전체 SQL 저장소에서 실행기에 필요한 최소 저장소 뷰를 생성한다.
 * 설정 두 개, 캐릭터 하나, 해당 캐릭터의 채팅 소속만 읽는다.
 *
 * @param storage - Active SQL storage. 활성 SQL 저장소.
 * @returns Narrowed storage view. 축소된 저장소 뷰.
 */
export function createIllustrationStorageView(storage: ISqlStorage): Storage {
  return {
    loadChat: async (chatId: string, options?: { messageLimit?: number }) => {
      const chat = await storage.chat.read(chatId, "activeBranchId");
      const limit = Math.max(0, options?.messageLimit ?? 0);
      const page =
        limit === 0
          ? null
          : await storage.message.page(chatId, undefined, limit);
      return {
        activeBranchId: chat.activeBranchId,
        message: (page?.messages ?? []).map((message) => ({
          chatId: message.chatId,
          data: message.data,
          role: message.role,
          time: message.time,
        })),
      };
    },
    loadChatMessagePage: async (
      chatId: string,
      before: number | undefined,
      limit: number,
    ) => {
      const page = await storage.message.page(chatId, before, limit);
      return {
        messages: page.messages.map((message) => ({
          chatId: message.chatId,
          data: message.data,
          role: message.role,
          time: message.time,
        })),
        offset: page.offset,
        hasMore: page.hasMore,
      };
    },
    loadSettingKey: <K extends keyof SettingFields>(key: K) =>
      storage.setting.get(key),
    loadCharacter: (id: string) => readCharacterView(storage, id),
    getStorageSyncSummary: () =>
      Promise.resolve({ revision: storage.getRevision() }),
  };
}

/** Checks whether a string contains C0 control characters. 문자열에 C0 제어 문자가 포함되었는지 확인한다. */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) <= 31) return true;
  }
  return false;
}

const illustrationTargetEnvelopeSchema = z.object({
  characterId: z.unknown().optional(),
  chatId: z.unknown().optional(),
  messageId: z.unknown().optional(),
  illustrationId: z.unknown().optional(),
});

const illustrationJobInputSchema = illustrationTargetEnvelopeSchema.extend({
  version: z.unknown().optional(),
  action: z.unknown().optional(),
  tagRequest: z.unknown().optional(),
  selectedImageId: z.string().optional().catch(undefined),
});

const retryBodySchema = z.object({
  action: z.unknown().optional(),
});

/** Validates a target identifier field value. 대상 식별자 필드 값을 검증한다. */
function validateTargetField(value: unknown, key: string): string {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > TARGET_ID_MAX_LENGTH ||
    hasControlCharacter(value)
  ) {
    throw new TypeError(`Invalid ${key}`);
  }
  return value;
}

/**
 * Validates target IDs at the HTTP boundary and copies accepted fields.
 * HTTP 입력의 대상 ID를 검증하고 허용된 필드만 복사한다.
 */
function normalizeTarget(value: unknown): IllustrationTarget {
  const parsed = illustrationTargetEnvelopeSchema.safeParse(value);
  if (!parsed.success) {
    throw new TypeError("Invalid illustration target");
  }
  return {
    characterId: validateTargetField(parsed.data.characterId, "characterId"),
    chatId: validateTargetField(parsed.data.chatId, "chatId"),
    messageId: validateTargetField(parsed.data.messageId, "messageId"),
    illustrationId: validateTargetField(
      parsed.data.illustrationId,
      "illustrationId",
    ),
  };
}

/** Guarded slot transition inputs. 검증된 슬롯 전환 입력. */
interface UpdateOptions {
  target: IllustrationTarget;
  version: number;
  change: (record: IllustrationRecord) => void;
  interrupt: boolean;
}

/** Result of one guarded update attempt. 검증된 갱신 시도 한 번의 결과. */
type UpdateOutcome =
  | { kind: "record"; record: IllustrationRecord }
  | { kind: "missing" }
  | { kind: "retry" };

/** State prepared by one guarded update attempt. 검증된 갱신 시도가 준비한 상태. */
interface PreparedSlotUpdate {
  target: IllustrationTarget;
  located: { position: number };
  record: IllustrationRecord;
  previous: { imageId?: string; status: IllustrationStatus };
}

/** Checks whether a commit failure carries a usable current revision. 커밋 실패에 사용 가능한 현재 리비전이 있는지 확인한다. */
function isRevisionConflict(error: unknown): boolean {
  if (!(error instanceof Error) || !("currentRevision" in error)) return false;
  return Number.isSafeInteger(error.currentRevision);
}

/** Builds the message payload for an illustration commit without the chat key. 채팅 키를 제외한 삽화 커밋 메시지 페이로드를 생성한다. */
function illustrationMessageData(message: IllustrationMessage): {
  role: IllustrationMessage["role"];
  data: string;
  illustrations?: Illustration[];
} {
  const data: {
    role: IllustrationMessage["role"];
    data: string;
    illustrations?: Illustration[];
  } = { role: message.role, data: message.data };
  if (message.illustrations !== undefined) {
    data.illustrations = message.illustrations;
  }
  return data;
}

/** Builds the revision-guarded commit for a slot transition. 슬롯 전환용 리비전 검증 커밋을 생성한다. */
function buildIllustrationCommit(
  target: IllustrationTarget,
  revision: number,
  located: { position: number },
  record: IllustrationRecord,
): SqlCommit {
  return {
    baseRevision: revision,
    action: "illustration",
    root: { upserts: [], deletes: [] },
    characters: [],
    chats: [],
    chatManifests: [],
    messages: [
      {
        id: target.messageId,
        chatId: target.chatId,
        position: located.position,
        data: illustrationMessageData(record.message),
      },
    ],
    messageManifests: [],
  };
}

/** Notifies progress only when the image or a non-busy status changes. 이미지 또는 비바쁨 상태가 변경된 경우에만 진행률을 알린다. */
function notifyIllustrationProgress(
  deps: Dependencies,
  target: IllustrationTarget,
  item: Illustration,
  previous: { imageId?: string; status: IllustrationStatus },
): void {
  const imageChanged = item.imageId !== previous.imageId;
  const statusChanged =
    item.status !== previous.status && !isIllustrationBusy(item.status);
  if (!imageChanged && !statusChanged) return;
  try {
    deps.onProgress?.(target);
  } catch (error) {
    console.warn("Illustration progress notification failed", error);
  }
}

/** Locates the slot and applies the change without committing. 슬롯을 찾아 커밋 없이 변경을 적용한다. */
async function prepareSlotUpdate(
  deps: Dependencies,
  options: UpdateOptions,
): Promise<PreparedSlotUpdate | null> {
  const { target, version, change, interrupt } = options;
  const located = await readIllustrationMessage(deps.getStorage(), target);
  if (!located) return null;
  const item = located.message.illustrations?.find(
    (entry) => entry.id === target.illustrationId,
  );
  if (!item || item.version !== version) return null;
  const record: IllustrationRecord = { ...located, item };
  if (!interrupt && !canUpdateIllustration(record, version)) return null;
  const previous = { imageId: item.imageId, status: item.status };
  change(record);
  item.progress = (item.progress ?? 0) + 1;
  return { target, located, record, previous };
}

/** Applies a single guarded slot transition attempt. 검증된 슬롯 전환 시도를 한 번 적용한다. */
async function attemptUpdate(
  deps: Dependencies,
  options: UpdateOptions,
  attempt: number,
): Promise<UpdateOutcome> {
  const storage = deps.getStorage();
  const { revision } = await storage.getStorageSyncSummary();
  const prepared = await prepareSlotUpdate(deps, options);
  if (!prepared) return { kind: "missing" };
  try {
    await deps.commit(
      buildIllustrationCommit(
        prepared.target,
        revision,
        prepared.located,
        prepared.record,
      ),
    );
    notifyIllustrationProgress(
      deps,
      prepared.target,
      prepared.record.item,
      prepared.previous,
    );
    return { kind: "record", record: prepared.record };
  } catch (error) {
    if (!isRevisionConflict(error) || attempt === UPDATE_ATTEMPTS - 1) {
      throw error;
    }
    return { kind: "retry" };
  }
}

/**
 * Reloads and commits a slot transition, retrying up to five times on SQL revision conflicts.
 * 삽화 상태 변경을 다시 읽어 저장하며 SQL 리비전 충돌 시 최대 5회 재시도한다.
 */
async function updateIllustration(
  deps: Dependencies,
  options: UpdateOptions,
): Promise<IllustrationRecord | null> {
  for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt++) {
    const outcome = await attemptUpdate(deps, options, attempt);
    if (outcome.kind === "record") return outcome.record;
    if (outcome.kind === "missing") return null;
  }
  return null;
}

/**
 * Checks character/chat ownership and merges global and character illustration settings.
 * 캐릭터 및 채팅 소속을 검증하고 범용/캐릭터 삽화 설정을 병합한다.
 */
async function resolveIllustrationContext(
  deps: Dependencies,
  target: IllustrationTarget,
): Promise<{
  char: IllustrationCharacter;
  illustration: IllustrationSettings;
}> {
  const storage = deps.getStorage();
  if ((await storage.loadSettingKey("useChatIllustrations")) !== true) {
    throw new TypeError("Chat illustrations are disabled");
  }
  const char = await storage.loadCharacter(target.characterId);
  if (
    char.type === "group" ||
    !char.chats?.some((entry) => entry.id === target.chatId)
  ) {
    throw new TypeError("The illustration character or chat was removed");
  }
  return {
    char,
    illustration: resolveIllustrationSettings(
      parseIllustrationSettings(await storage.loadSettingKey("illustration")),
      char.illustration,
    ),
  };
}

/** Parsed job input fields. 파싱된 잡 입력 필드. */
interface ParsedJobInput {
  target: IllustrationTarget;
  version: number;
  action?: IllustrationAction;
  tagRequest: unknown;
  selectedImageId?: string;
}

/** Validates the action discriminator of an acceptance request. 접수 요청의 액션 판별자를 검증한다. */
function parseJobAction(value: unknown): IllustrationAction | undefined {
  if (value === undefined) return undefined;
  if (value === "retry" || value === "regenerate" || value === "rewrite") {
    return value;
  }
  throw new TypeError("Invalid illustration action");
}

/** Validates target, version, and action of an acceptance request. 접수 요청의 대상, 버전, 액션을 검증한다. */
function parseIllustrationJobInput(raw: unknown): ParsedJobInput {
  const parsed = illustrationJobInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TypeError("Invalid illustration target");
  }
  const target = normalizeTarget(raw);
  const version = parsed.data.version;
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  ) {
    throw new TypeError("Invalid illustration version");
  }
  return {
    target,
    version,
    action: parseJobAction(parsed.data.action),
    tagRequest: parsed.data.tagRequest,
    selectedImageId: parsed.data.selectedImageId,
  };
}

/** Finds the currently persisted slot item for a target. 대상의 현재 저장된 슬롯 항목을 찾는다. */
async function findExistingSlot(
  deps: Dependencies,
  target: IllustrationTarget,
): Promise<Illustration | undefined> {
  const existing = await readIllustrationMessage(deps.getStorage(), target);
  return existing?.message.illustrations?.find(
    (entry) => entry.id === target.illustrationId,
  );
}

/** Fields shared by the acceptance transition. 접수 전환이 공유하는 필드. */
interface AcceptanceActionOptions {
  action?: IllustrationAction;
  illustration: IllustrationSettings;
  selectedImageId?: string;
}

/** Applies the user action part of an acceptance transition. 접수 전환의 사용자 액션을 적용한다. */
function applyAcceptanceAction(
  item: Illustration,
  message: IllustrationMessage,
  branchId: string | undefined,
  options: AcceptanceActionOptions,
): void {
  if (!message.data.includes(item.token)) {
    throw new TypeError("Illustration position was removed");
  }
  if (options.action === "regenerate") {
    prepareIllustrationRegeneration(
      item,
      options.selectedImageId,
      options.illustration.generationCount,
    );
  }
  item.version++;
  if (options.action === "retry" && item.batch) {
    item.batch.version = item.version;
  }
  item.branchId = branchId;
  item.sourceHash = illustrationSourceHash(message);
  if (options.action === "rewrite") {
    retainIllustrationImageTags(item);
    delete item.batch;
    delete item.tags;
    delete item.prompt;
    delete item.negativePrompt;
  }
}

/** Builds the record change applied when an acceptance succeeds. 접수 성공 시 적용할 레코드 변경 콜백을 생성한다. */
function buildAcceptanceChange(
  runId: string,
  options: AcceptanceActionOptions & {
    request?: IllustrationTagRequest;
  },
): (record: IllustrationRecord) => void {
  return ({ item, message, branchId }) => {
    if (item.executor !== "server") {
      throw new TypeError("Illustration is assigned to the app executor");
    }
    if (options.action && !isIllustrationBusy(item.status)) {
      applyAcceptanceAction(item, message, branchId, options);
    }
    if (
      needsIllustrationTags(
        item,
        options.illustration.generationCount,
        options.action,
      ) &&
      !options.request
    ) {
      throw new TypeError("A prepared submodel request is required");
    }
    item.runId = runId;
    item.status = "queued";
    delete item.error;
    delete item.errorDetails;
  };
}

/** Runs a serialized acceptance after queue gates pass. 큐 관문을 통과한 직렬화 접수를 실행한다. */
async function runAcceptance(
  context: ExecutorContext,
  runner: NodeIllustrationRunner,
  raw: unknown,
  accounting: AcceptanceRelease,
): Promise<IllustrationJobResponse> {
  const input = parseIllustrationJobInput(raw);
  const target = input.target;
  if (runner.has(target, input.version)) {
    return getIllustrationJob(context, runner, target);
  }
  const { illustration } = await resolveIllustrationContext(
    context.deps,
    target,
  );
  const existingItem = await findExistingSlot(context.deps, target);
  if (
    existingItem?.version === input.version &&
    !input.action &&
    (existingItem.status === "complete" || existingItem.status === "failed")
  ) {
    return { runId: context.runId, illustration: existingItem };
  }
  const request = parseTagRequest(input.tagRequest);
  const key = illustrationJobKey(target);
  context.accepting.add(key);
  let record: IllustrationRecord | null;
  try {
    record = await updateIllustration(context.deps, {
      target,
      version: input.version,
      change: buildAcceptanceChange(context.runId, {
        action: input.action,
        illustration,
        selectedImageId: input.selectedImageId,
        request,
      }),
      interrupt: Boolean(input.action),
    });
  } catch (error) {
    context.accepting.delete(key);
    throw error;
  }
  context.accepting.delete(key);
  if (!record) {
    throw new TypeError(
      "Illustration was edited, deleted or switched to another branch",
    );
  }
  const jobKey = `${illustrationJobKey(target)}:${record.item.version}`;
  context.inputs.set(jobKey, request);
  accounting.handedToRunner = true;
  void runner.run(target, record.item.version).finally(() => {
    context.inputs.delete(jobKey);
    accounting.release();
  });
  return { runId: context.runId, illustration: record.item };
}

/**
 * Serializes request acceptance, validates inputs, and starts detached versioned work.
 * Repeated initial submissions reuse existing terminal/pending work; tag requests run non-streaming and are released after completion.
 * 요청 접수를 순차 처리하고 입력을 검증한 뒤 독립적인 버전별 작업을 시작한다.
 * 반복된 최초 접수는 기존 완료/실패/대기 작업을 재사용하며, 태그 요청은 비스트리밍으로 실행하고 종료 후 해제한다.
 */
function acceptIllustrationJob(
  context: ExecutorContext,
  runner: NodeIllustrationRunner,
  raw: unknown,
): Promise<IllustrationJobResponse> {
  let requestBytes: number;
  try {
    if (context.pendingJobs >= MAX_PENDING_JOBS) {
      throw new IllustrationQueueFullError();
    }
    requestBytes = Buffer.byteLength(JSON.stringify(raw));
    if (requestBytes > MAX_TAG_REQUEST_BYTES + 4096) {
      throw new TypeError("Illustration request exceeds 16 MiB");
    }
    if (
      context.pendingRequestBytes + requestBytes >
      MAX_PENDING_REQUEST_BYTES
    ) {
      throw new IllustrationQueueFullError();
    }
  } catch (error) {
    return Promise.reject(error);
  }
  context.pendingJobs++;
  context.pendingRequestBytes += requestBytes;
  const accounting: AcceptanceRelease = {
    handedToRunner: false,
    release: () => {
      context.pendingJobs--;
      context.pendingRequestBytes -= requestBytes;
    },
  };
  const task = context.acceptance
    .catch(() => {})
    .then(() => runAcceptance(context, runner, raw, accounting))
    .finally(() => {
      if (!accounting.handedToRunner) accounting.release();
    });
  context.acceptance = task.catch(() => {});
  return task;
}

/**
 * Returns persisted job state and marks server work absent from this process as interrupted.
 * Does not restart jobs after a server restart; retries require an explicit action.
 * 저장된 작업 상태를 반환하고 현재 프로세스에 없는 서버 작업을 중단 상태로 표시한다.
 * 서버 재시작 후 자동 재시작하지 않으며 명시적 재시도를 기다린다.
 */
async function getIllustrationJob(
  context: ExecutorContext,
  runner: NodeIllustrationRunner,
  target: IllustrationTarget,
): Promise<IllustrationJobResponse> {
  const located = await readIllustrationMessage(
    context.deps.getStorage(),
    target,
  );
  let item = located?.message.illustrations?.find(
    (entry) => entry.id === target.illustrationId,
  );
  if (!item) throw new TypeError("Illustration not found");
  if (
    item.executor === "server" &&
    isIllustrationBusy(item.status) &&
    !runner.has(target, item.version) &&
    !context.accepting.has(illustrationJobKey(target))
  ) {
    const interrupted = await updateIllustration(context.deps, {
      target,
      version: item.version,
      change: ({ item: slot }) => {
        slot.status = "interrupted";
        slot.error = "Server illustration interrupted. Retry to continue.";
        delete slot.errorDetails;
      },
      interrupt: true,
    });
    item = interrupted?.item ?? item;
  }
  return { runId: context.runId, illustration: item };
}

/** Forces the retry action on a retry-route body. retry 라우트 본문에 retry 액션을 설정한다. */
function withRetryAction(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { action: "retry" };
  }
  const parsed = retryBodySchema.safeParse(body);
  const action = parsed.success ? parsed.data.action : undefined;
  return { ...body, action: action ?? "retry" };
}

/** Maps a caught acceptance error to a client message. 접수 오류를 클라이언트 메시지로 매핑한다. */
function illustrationErrorMessage(error: unknown): string {
  if (
    error instanceof TypeError ||
    error instanceof IllustrationQueueFullError
  ) {
    return error.message;
  }
  return "Unable to start the illustration";
}

/** Maps a caught acceptance error to its HTTP status. 접수 오류의 HTTP 상태 코드를 결정한다. */
function illustrationErrorStatus(error: unknown): 400 | 429 | 500 {
  if (error instanceof IllustrationQueueFullError) return 429;
  if (error instanceof TypeError) return 400;
  return 500;
}

/**
 * Registers authenticated create, retry, and query routes.
 * Accepted POST requests return HTTP 202 and internal errors map to generic messages.
 * 인증이 적용된 생성, 재시도, 조회 라우트를 등록한다.
 * 접수된 POST 요청은 HTTP 202를 반환하며 내부 오류는 일반 메시지로 대체한다.
 */
function registerIllustrationRoutes(
  app: Hono,
  options: IllustrationRouteOptions,
  handlers: IllustrationRouteHandlers,
): void {
  const guards = executorRouteGuards(options.auth, options.limiter);
  for (const route of [
    "/api/illustrations/jobs",
    "/api/illustrations/jobs/retry",
  ]) {
    if (guards.length) app.use(route, ...guards);
    app.post(route, async (c) => {
      try {
        const body = await c.req.json().catch(() => undefined);
        const input = route.endsWith("/retry")
          ? withRetryAction(body)
          : body;
        return c.json(await handlers.accept(input), 202);
      } catch (error) {
        return c.json(
          { error: illustrationErrorMessage(error) },
          illustrationErrorStatus(error),
        );
      }
    });
  }

  if (guards.length) app.use("/api/illustrations/jobs", ...guards);
  app.get("/api/illustrations/jobs", async (c) => {
    try {
      return c.json(await handlers.get(normalizeTarget(c.req.query())));
    } catch (error) {
      return c.json(
        { error: "Illustration not found or unavailable" },
        error instanceof TypeError ? 404 : 500,
      );
    }
  });
}

/** Builds the shared runner wiring for an executor instance. 실행기 인스턴스의 공통 실행기 배선을 구성한다. */
function createNodeIllustrationRunner(
  deps: Dependencies,
  tagRequests: TagRequestContext,
): NodeIllustrationRunner {
  return createIllustrationRunner({
    update: (target, version, change) =>
      updateIllustration(deps, { target, version, change, interrupt: false }),
    generationCount: async (target) =>
      (await resolveIllustrationContext(deps, target)).illustration
        .generationCount,
    tagRequestMode: async (target) =>
      (await resolveIllustrationContext(deps, target)).illustration
        .tagRequestMode,
    createTags: (target, record) => runTagRequest(tagRequests, target, record),
    prompts: async (tags, target) => {
      const { illustration } = await resolveIllustrationContext(deps, target);
      return {
        prompt: [illustration.basePrompt, tags].filter(Boolean).join(", "),
        negativePrompt: illustration.negativePrompt,
      };
    },
    createImage: async (prompt, negative, target) => {
      const { char } = await resolveIllustrationContext(deps, target);
      const imageSettings = await loadImageGenerationSettings(
        deps.getStorage(),
      );
      const image = await executeImageGeneration(
        imageSettings,
        deps.imageRuntime,
        prompt,
        char,
        negative,
      );
      if (!image) throw new Error("The image provider returned no image");
      return image;
    },
    storeImage: deps.storeImage,
    removeImage: deps.removeImage,
    summarizeError: summarizeIllustrationError,
  });
}

/**
 * Creates a detached server illustration queue independent of the main chat job lock.
 * Accepted jobs outlive client disconnects; prepared requests stay in memory only until completion.
 * 메인 채팅 작업 잠금과 독립적으로 실행되는 서버 삽화 큐를 생성한다.
 * 접수된 작업은 클라이언트 연결 종료 후에도 계속되며, 준비 요청은 종료 시까지 메모리에만 보관한다.
 */
export function createNodeIllustrationExecutor(deps: Dependencies) {
  const context: ExecutorContext = {
    deps,
    runId: randomUUID(),
    inputs: new Map<string, IllustrationTagRequest | undefined>(),
    accepting: new Set<string>(),
    pendingJobs: 0,
    pendingRequestBytes: 0,
    acceptance: Promise.resolve(),
  };
  const tagRequests: TagRequestContext = {
    fetchImpl: deps.fetchImpl,
    inputs: context.inputs,
  };
  const runner = createNodeIllustrationRunner(deps, tagRequests);
  const accept = (raw: unknown) =>
    acceptIllustrationJob(context, runner, raw);
  const get = (target: IllustrationTarget) =>
    getIllustrationJob(context, runner, target);
  return {
    accept,
    get,
    registerRoutes: (app: Hono, options: IllustrationRouteOptions = {}) =>
      registerIllustrationRoutes(app, options, { accept, get }),
    runId: context.runId,
    has: runner.has,
  };
}