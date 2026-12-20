import { randomUUID } from "node:crypto";
import type { Hono, MiddlewareHandler } from "hono";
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
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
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

/** Character fields the illustration executor reads. 삽화 실행기가 읽는 캐릭터 필드입니다. */
type IllustrationCharacter = {
  type: "character" | "group";
  illustration?: IllustrationOverrides;
  chats?: Array<{ id: string }>;
  image?: string;
};

type Storage = IllustrationStorageReader & {
  /**
   * Loads character metadata used to validate chat ownership and generation settings.
   *
   * 한국어: 채팅 소속·생성 설정 검증에 사용할 캐릭터 메타데이터를 읽는 함수.
   */
  loadCharacter(id: string): Promise<IllustrationCharacter>;
  /**
   * Reads one setting without retaining the full application database.
   *
   * 한국어: 앱 데이터베이스 전체를 보관하지 않고 설정 한 항목을 읽는 함수.
   */
  loadSettingKey<K extends keyof SettingFields>(
    key: K,
  ): Promise<SettingFields[K] | undefined>;
  /**
   * Reads the SQL revision used to reject stale message commits.
   *
   * 한국어: 오래된 메시지 저장을 거부하기 위한 SQL 리비전을 읽는 함수.
   */
  getStorageSyncSummary(): Promise<{ revision: number }>;
};

/**
 * Injects server persistence and image transport.
 *
 * 한국어: 서버 저장·이미지 전송을 주입하는 의존성 계약.
 */
interface Dependencies {
  /**
   * Resolves the currently active SQL storage backend.
   *
   * 한국어: 현재 활성 SQL 저장소를 찾는 함수.
   */
  getStorage(): Storage;
  /**
   * Commits a revision-guarded mutation through the existing SQL notification path.
   *
   * 한국어: 기존 SQL 변경 알림 경로로 리비전 검증 변경을 저장하는 함수.
   */
  commit(commit: SqlCommit): Promise<SqlCommitResult>;
  imageRuntime: ImageGenerationRuntime;
  /**
   * Saves image data durably and returns its inlay ID.
   *
   * 한국어: 이미지 데이터를 영구 저장하고 인레이 ID를 반환하는 함수.
   */
  storeImage(data: string): Promise<string>;
  /**
   * Removes a newly stored image when its message update is invalidated.
   *
   * 한국어: 메시지 갱신이 무효화된 새 그림을 제거하는 함수.
   */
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

/**
 * Reads one character with its chat ownership list.
 * 캐릭터 하나와 그 채팅 소속 목록을 읽는 함수.
 *
 * @param storage - Active SQL storage. 활성 SQL 저장소.
 * @param id - Character identifier. 캐릭터 식별자.
 * @returns Character metadata with chat ids. 채팅 id를 포함한 캐릭터 메타데이터.
 */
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
 *
 * The executor only reads two settings, one character, and the chat ownership of
 * that character, so the whole application database never leaves the caller.
 * 실행기가 필요로 하는 최소 저장소 뷰를 전체 SQL 저장소에서 만듭니다. 실행기는 설정
 * 두 개, 캐릭터 하나, 그 캐릭터의 채팅 소속만 읽으므로 애플리케이션 데이터베이스
 * 전체가 호출자 밖으로 나가지 않습니다.
 *
 * @param storage - Active SQL storage. 활성 SQL 저장소입니다.
 * @returns The narrowed storage view. 좁혀진 저장소 뷰입니다.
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

/**
 * Checks whether a string contains C0 control characters.
 * 문자열에 C0 제어 문자가 포함되었는지 확인하는 함수.
 *
 * @param value - Identifier candidate. 식별자 후보.
 * @returns True when any control character is present. 제어 문자가 하나라도 있으면 true.
 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) <= 31) return true;
  }
  return false;
}

/**
 * Reads and validates one target identifier field.
 * 대상 식별자 필드 하나를 읽어 검증하는 함수.
 *
 * @param source - Untrusted request object. 신뢰할 수 없는 요청 객체.
 * @param key - Identifier field name. 식별자 필드 이름.
 * @returns The validated identifier. 검증된 식별자.
 * @throws For missing, oversized or control-character-containing IDs. / 누락·길이 초과·제어 문자 포함 ID.
 */
function readTargetField(source: object, key: string): string {
  const value = objectProperty(source, key);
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
 * Validates all target IDs at the HTTP boundary and copies only accepted fields.
 *
 * 한국어: HTTP 입력의 대상 ID를 검증하고 허용된 필드만 복사하는 함수.
 *
 * @throws For missing, oversized or control-character-containing IDs. / 누락·길이 초과·제어 문자 포함 ID 입력 시.
 */
function normalizeTarget(value: unknown): IllustrationTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Invalid illustration target");
  }
  return {
    characterId: readTargetField(value, "characterId"),
    chatId: readTargetField(value, "chatId"),
    messageId: readTargetField(value, "messageId"),
    illustrationId: readTargetField(value, "illustrationId"),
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

/**
 * Checks whether a commit failure carries a usable current revision.
 * 커밋 실패가 사용 가능한 현재 리비전을 포함하는지 확인하는 함수.
 *
 * @param error - Caught commit failure. 캐치된 커밋 실패.
 * @returns True when the conflict can be retried. 충돌 시 재시도 가능하면 true.
 */
function isRevisionConflict(error: unknown): boolean {
  if (!(error instanceof Error) || !("currentRevision" in error)) return false;
  return Number.isSafeInteger(error.currentRevision);
}

/**
 * Builds the message payload of an illustration commit without the chat key.
 * 채팅 키를 제외한 삽화 커밋의 메시지 페이로드를 만드는 함수.
 *
 * @param message - Located illustration message. 위치가 확인된 삽화 메시지.
 * @returns Serializable message payload. 직렬화 가능한 메시지 페이로드.
 */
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

/**
 * Builds the revision-guarded commit for one slot transition.
 * 슬롯 전환 하나의 리비전 검증 커밋을 만드는 함수.
 *
 * @param target - Stable slot identifiers. 안정적인 삽화 대상 ID.
 * @param revision - Base revision read before the change. 변경 전 읽은 기준 리비전.
 * @param located - Located message with position. 위치가 확인된 메시지.
 * @param record - Changed record. 변경이 적용된 레코드.
 * @returns The SQL commit payload. SQL 커밋 페이로드.
 */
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

/**
 * Notifies progress only when the image or a non-busy status changed.
 * 그림 또는 비바쁨 상태가 변경된 때만 진행을 알림하는 함수.
 *
 * @param deps - Executor dependencies. 실행기 의존성.
 * @param target - Stable slot identifiers. 안정적인 삽화 대상 ID.
 * @param item - Updated illustration slot. 갱신된 삽화 슬롯.
 * @param previous - Image and status captured before the change. 변경 전 캡처한 그림·상태.
 */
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

/**
 * Locates the slot and applies the change, without committing.
 * 슬롯을 찾고 커밋 없이 변경을 적용하는 함수.
 *
 * @param deps - Executor dependencies. 실행기 의존성.
 * @param options - Transition inputs. 전환 입력.
 * @returns Prepared state, or null when the slot is missing or invalid. 준비된 상태 또는 슬롯 누락·무효화 시 null.
 */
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

/**
 * Applies one guarded slot transition attempt.
 * 검증된 슬롯 전환 시도 하나를 적용하는 함수.
 *
 * @param deps - Executor dependencies. 실행기 의존성.
 * @param options - Transition inputs. 전환 입력.
 * @param attempt - Zero-based retry index. 0부터 시작하는 재시도 인덱스.
 * @returns The outcome for the caller loop. 호출자 루프를 위한 결과.
 */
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
 *
 * 한국어: 삽화 상태 변경을 다시 읽어 저장하고 SQL 리비전 충돌 시 최대 5회 시도하는 함수.
 *
 * @param deps - Executor dependencies. 실행기 의존성.
 * @param options - Transition inputs. 전환 입력.
 * @returns Updated record, or null if missing or invalidated. 갱신 정보 또는 대상 누락·무효화 시 null.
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
 * Checks character/chat ownership and resolves current global/character illustration settings.
 *
 * 한국어: 캐릭터·채팅 소속을 검증하고 현재 범용·캐릭터 삽화 설정을 합치는 함수.
 *
 * @throws For deleted targets or unsupported group chats. / 삭제된 대상 또는 지원하지 않는 그룹 채팅인 경우.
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

/**
 * Reads the selected image id for regeneration from untrusted input.
 * 신뢰할 수 없는 입력에서 재생성할 선택 이미지 id를 읽는 함수.
 *
 * @param value - Untrusted request object. 신뢰할 수 없는 요청 객체.
 * @returns The selected id, or undefined. 선택 id 또는 undefined.
 */
function parseSelectedImageId(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const selected = objectProperty(value, "selectedImageId");
  return typeof selected === "string" ? selected : undefined;
}

/** Parsed job input fields. 파싱된 잡 입력 필드. */
interface ParsedJobInput {
  source: object;
  target: IllustrationTarget;
  version: number;
  action?: IllustrationAction;
}

/**
 * Validates the action discriminator of an acceptance request.
 * 접수 요청의 액션 판별자를 검증하는 함수.
 *
 * @param value - Raw action field. 원시 액션 필드.
 * @returns The action, or undefined when absent. 액션 또는 없으면 undefined.
 * @throws For unknown actions. / 알 수 없는 액션 시.
 */
function parseJobAction(value: unknown): IllustrationAction | undefined {
  if (value === undefined) return undefined;
  if (value === "retry" || value === "regenerate" || value === "rewrite") {
    return value;
  }
  throw new TypeError("Invalid illustration action");
}

/**
 * Validates target, version and action of an acceptance request.
 * 접수 요청의 대상·버전·액션을 검증하는 함수.
 *
 * @param raw - Untrusted request body. 신뢰할 수 없는 요청 본문.
 * @returns Validated job input. 검증된 잡 입력.
 */
function parseIllustrationJobInput(raw: unknown): ParsedJobInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("Invalid illustration target");
  }
  const target = normalizeTarget(raw);
  const version = objectProperty(raw, "version");
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  ) {
    throw new TypeError("Invalid illustration version");
  }
  return {
    source: raw,
    target,
    version,
    action: parseJobAction(objectProperty(raw, "action")),
  };
}

/**
 * Finds the currently persisted slot item for a target.
 * 대상의 현재 저장된 슬롯 항목을 찾는 함수.
 *
 * @param deps - Executor dependencies. 실행기 의존성.
 * @param target - Stable slot identifiers. 안정적인 삽화 대상 ID.
 * @returns The persisted slot item, if any. 저장된 슬롯 항목 또는 없음.
 */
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

/**
 * Applies the user action part of an acceptance transition.
 * 접수 전환의 사용자 액션 부분을 적용하는 함수.
 *
 * @param item - Persisted slot item. 저장된 슬롯 항목.
 * @param message - Located message. 위치가 확인된 메시지.
 * @param branchId - Active branch identifier. 활성 분기 식별자.
 * @param options - Action inputs. 액션 입력.
 */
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

/**
 * Builds the record change applied when an acceptance succeeds.
 * 접수가 성공할 때 적용되는 레코드 변경을 만드는 함수.
 *
 * @param runId - Process identity to stamp. 각인할 프로세스 식별자.
 * @param options - Action and tag-request context. 액션·태그 요청 문맥.
 * @returns The guarded change callback. 검증된 변경 콜백.
 */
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
    Object.assign(item, { runId, status: "queued" });
    delete item.error;
    delete item.errorDetails;
  };
}

/**
 * Runs one serialized acceptance after the queue gates passed.
 * 큐 관문을 통과한 직렬화 접수를 하나 실행하는 함수.
 *
 * @param context - Executor state. 실행기 상태.
 * @param runner - Detached job runner. 독립 잡 실행기.
 * @param raw - Submitted request body. 제출된 요청 본문.
 * @param accounting - Pending-slot accounting. 대기 슬롯 계산.
 * @returns Accepted persisted state. 접수된 저장 상태.
 * @throws For invalid inputs and invalidated slots. / 잘못된 입력·무효화된 슬롯 시.
 */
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
  const request = parseTagRequest(objectProperty(input.source, "tagRequest"));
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
        selectedImageId: parseSelectedImageId(input.source),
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
 * Serializes request acceptance, validates inputs and starts detached versioned work.
 *
 * 한국어: 요청 접수를 순차 처리하고 입력 검증 후 독립적인 버전별 작업을 시작하는 함수.
 *
 * @param context - Executor state. 실행기 상태.
 * @param runner - Detached job runner. 독립 잡 실행기.
 * @param raw - Submitted target, version, action and optional prepared tag request. / 요청 대상·버전·조작·선택적 준비 태그 요청.
 * @returns Accepted persisted state without waiting for generation completion. / 생성 완료를 기다리지 않는 접수 상태 응답.
 * @remarks
 * Repeated initial submissions reuse existing terminal/pending work. Validates headers,
 * body and request size; forces nonstreaming tags and releases transient requests after completion.
 * 한국어: 반복된 최초 접수는 기존 완료·실패·대기 작업을 재사용.
 * 헤더·본문·요청 크기 검증 후 비스트리밍 태그 작성으로 고정하고 종료 후 임시 요청을 해제.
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
 *
 * 한국어: 저장된 작업 상태를 반환하고 현재 프로세스에 없는 서버 작업을 중단 상태로 표시하는 함수.
 *
 * @param context - Executor state. 실행기 상태.
 * @param runner - Detached job runner. 독립 잡 실행기.
 * @param target - Stable slot identifiers. 안정적인 삽화 대상 ID.
 * @returns Job state response. 작업 상태 응답.
 * @throws When the slot is missing. / 슬롯이 없을 시.
 * @remarks
 * Does not restart jobs after a server restart; retries require an explicit action.
 * 한국어: 서버 재시작 후 자동 재시작 없이 명시적 재시도를 기다리는 방식.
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

/**
 * Forces the retry action on a retry-route body without assertions.
 * 단언 없이 retry 라우트 본문에 retry 액션을 강제하는 함수.
 *
 * @param body - Untrusted request body. 신뢰할 수 없는 요청 본문.
 * @returns Body with a defaulted retry action. retry 액션이 기본값으로 채워진 본문.
 */
function withRetryAction(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { action: "retry" };
  }
  const action = objectProperty(body, "action");
  return { ...body, action: action ?? "retry" };
}

/**
 * Maps a caught acceptance error onto a safe client message.
 * 캐치된 접수 오류를 안전한 클라이언트 메시지로 바꾸는 함수.
 *
 * @param error - Caught error. 캐치된 오류.
 * @returns Client-safe message. 클라이언트 안전 메시지.
 */
function illustrationErrorMessage(error: unknown): string {
  if (
    error instanceof TypeError ||
    error instanceof IllustrationQueueFullError
  ) {
    return error.message;
  }
  return "Unable to start the illustration";
}

/**
 * Maps a caught acceptance error onto its HTTP status.
 * 캐치된 접수 오류의 HTTP 상태를 결정하는 함수.
 *
 * @param error - Caught error. 캐치된 오류.
 * @returns Response status code. 응답 상태 코드.
 */
function illustrationErrorStatus(error: unknown): 400 | 429 | 500 {
  if (error instanceof IllustrationQueueFullError) return 429;
  if (error instanceof TypeError) return 400;
  return 500;
}

/**
 * Registers authenticated create/retry/query routes with caller-provided request guards.
 *
 * 한국어: 전달받은 요청 보호 미들웨어와 인증으로 삽화 생성·재시도·조회 라우트를 등록하는 함수.
 *
 * @param app - Hono application receiving the routes. / 라우트를 등록할 Hono 앱.
 * @param options - Auth, limiter and parser options. / 인증·제한·파서 옵션.
 * @param handlers - Bound accept/get handlers. / 바인딩된 accept/get 핸들러.
 * @remarks
 * Uses the supplied authentication, optional limiter and JSON parser. Accepted POST requests
 * return HTTP 202; untrusted internal errors are replaced by safe messages.
 * 한국어: 전달한 인증·선택적 요청 제한·JSON 파서를 사용.
 * 접수된 POST 요청은 HTTP 202를 반환하고 내부 오류 내용은 안전한 안내로 대체.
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

/**
 * Builds the shared runner wiring for one executor instance.
 * 실행기 인스턴스 하나의 공통 실행기 배선을 만드는 함수.
 *
 * @param deps - Executor dependencies. 실행기 의존성.
 * @param tagRequests - Tag-request transport state. 태그 요청 전송 상태.
 * @returns The detached runner. 독립 실행기.
 */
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
 *
 * 한국어: 메인 채팅 작업 잠금과 독립적으로 실행되는 서버 삽화 큐를 만드는 함수.
 *
 * @param deps - SQL, transport and asset storage adapters. / SQL·전송·자산 저장 어댑터.
 * @returns Job acceptance, state queries, route registration and pending-job checks. / 작업 접수·상태 조회·라우트 등록·대기 작업 조회 기능.
 * @remarks
 * Accepted jobs outlive the client connection. Prepared requests, including credentials, stay in RAM
 * only until completion; persisted metadata contains progress and results, not those requests.
 * 한국어: 접수 작업은 클라이언트 연결 종료 후에도 계속 진행.
 * 인증 정보를 포함한 준비 요청은 종료까지 메모리에만 보관하며 저장 메타데이터에는 상태·결과만 기록.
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