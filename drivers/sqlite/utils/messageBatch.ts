import { z } from "zod";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import type { JsonObject, SqlBindValue } from "../../../shared/protocol/json.ts";
import {
  executeStatements,
  queryRows,
  type ISqliteExecutor,
  type SqliteBatchStatement,
} from "../adapters/executor.ts";
import {
  ensureChatBranchGraph,
  type UpsertMessageInput,
} from "./conversation.ts";

const MAX_IN_CLAUSE_IDS = 200;

const MESSAGE_UPSERT_SQL = `INSERT INTO messages (chat_id, id, position, role, content_text, sent_time, sender_name, model, input_tokens, output_tokens, data_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(chat_id, id) DO UPDATE SET
       position = excluded.position,
       role = excluded.role,
       content_text = excluded.content_text,
       sent_time = excluded.sent_time,
       sender_name = excluded.sender_name,
       model = excluded.model,
       input_tokens = excluded.input_tokens,
       output_tokens = excluded.output_tokens,
       data_json = excluded.data_json,
       updated_at = excluded.updated_at`;

const CHAT_TIME_UPDATE_SQL = `UPDATE chats SET last_message_time = MAX(COALESCE(last_message_time, 0), ?), updated_at = ?
     WHERE id = ?`;

const BRANCH_LINK_INSERT_SQL = `INSERT OR IGNORE INTO message_branch_links (chat_id, message_id, parent_message_id, origin_branch_id)
     VALUES (?, ?, ?, ?)`;

const BRANCH_HEAD_UPDATE_SQL = `UPDATE chat_branches SET head_message_id = ? WHERE chat_id = ? AND id = ?`;

const messageIdRowSchema = z.object({ message_id: z.string() });
const headMessageIdRowSchema = z.object({
  head_message_id: z.string().nullable(),
});

/**
 * Per-chat branch state cached across one batched message upsert call.
 * 단일 배치 메시지 upsert 호출 동안 캐시되는 채팅별 브랜치 상태.
 */
interface ChatBranchState {
  branchId: string;
  headId: string | null;
  headChanged: boolean;
  linkedIds: Set<string>;
}

/**
 * Extracts generation telemetry columns from a message's `generationInfo`.
 * 메시지의 `generationInfo`에서 생성 통계 컬럼 값을 추출한다.
 *
 * @param generation - Parsed `generationInfo` object or null. 파싱된 `generationInfo` 객체 또는 null.
 * @returns Tuple of model, input tokens, and output tokens. 모델·입력 토큰·출력 토큰 튜플.
 */
function generationValues(generation: JsonObject | null): SqlBindValue[] {
  return [
    typeof generation?.model === "string" ? generation.model : null,
    typeof generation?.inputTokens === "number"
      ? generation.inputTokens
      : null,
    typeof generation?.outputTokens === "number"
      ? generation.outputTokens
      : null,
  ];
}

/**
 * Builds the positional SQL bind array for one message upsert row.
 * 단일 메시지 upsert 행의 위치 기반 SQL 바인드 배열을 생성한다.
 *
 * @param input - Message upsert payload. 메시지 upsert 페이로드.
 * @param now - Timestamp applied to `updated_at`. `updated_at`에 기록할 타임스탬프.
 * @returns Positional SQL bind values. 위치 기반 SQL 바인드 값 배열.
 */
function messageInsertValues(
  input: UpsertMessageInput,
  now: number,
): SqlBindValue[] {
  const generation = parseJsonObject(input.message.generationInfo);
  const { chatId, messageId, position, message } = input;
  return [
    chatId,
    messageId,
    position,
    message.role === "user" ? "user" : "char",
    typeof message.data === "string" ? message.data : null,
    typeof message.time === "number" ? message.time : null,
    typeof message.name === "string" ? message.name : null,
    ...generationValues(generation),
    JSON.stringify({ ...message, chatId: messageId }),
    now,
  ];
}

/**
 * Groups incoming message IDs by chat ID to minimize branch-table lookups.
 * 브랜치 테이블 조회를 최소화하기 위해 수신 메시지 ID를 채팅 ID별로 묶는다.
 *
 * @param inputs - Message upsert inputs. 메시지 upsert 입력 목록.
 * @returns Map from chat ID to message ID list. 채팅 ID별 메시지 ID 목록 맵.
 */
function groupMessageIdsByChat(
  inputs: readonly UpsertMessageInput[],
): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const input of inputs) {
    const existing = grouped.get(input.chatId);
    if (existing) {
      existing.push(input.messageId);
    } else {
      grouped.set(input.chatId, [input.messageId]);
    }
  }
  return grouped;
}

/**
 * Loads existing message branch link IDs for one chat in bounded IN clauses.
 * 제한된 IN 절 청크로 단일 채팅의 기존 메시지 브랜치 링크 ID 집합을 조회한다.
 *
 * @param tx - Active transactional SQLite executor. 활성 트랜잭션 SQLite 실행기.
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param messageIds - Candidate message IDs to check. 확인할 메시지 ID 목록.
 * @returns Set of already-linked message IDs. 이미 링크된 메시지 ID 집합.
 */
async function loadLinkedMessageIds(
  tx: ISqliteExecutor,
  chatId: string,
  messageIds: readonly string[],
): Promise<Set<string>> {
  const linkedIds = new Set<string>();
  const uniqueIds = [...new Set(messageIds)];
  for (let offset = 0; offset < uniqueIds.length; offset += MAX_IN_CLAUSE_IDS) {
    const chunk = uniqueIds.slice(offset, offset + MAX_IN_CLAUSE_IDS);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await queryRows(
      tx,
      messageIdRowSchema,
      `SELECT message_id FROM message_branch_links WHERE chat_id = ? AND message_id IN (${placeholders})`,
      [chatId, ...chunk],
    );
    for (const row of rows) linkedIds.add(row.message_id);
  }
  return linkedIds;
}

/**
 * Initializes cached branch state once per chat present in the batch.
 * 배치에 포함된 채팅마다 브랜치 상태를 1회씩 초기화해 캐시한다.
 *
 * @param tx - Active transactional SQLite executor. 활성 트랜잭션 SQLite 실행기.
 * @param groupedIds - Message IDs grouped by chat ID. 채팅 ID별로 묶인 메시지 ID 맵.
 * @returns Map of initialized chat branch states. 초기화된 채팅 브랜치 상태 맵.
 */
async function loadChatBranchStates(
  tx: ISqliteExecutor,
  groupedIds: Map<string, string[]>,
): Promise<Map<string, ChatBranchState>> {
  const states = new Map<string, ChatBranchState>();
  for (const [chatId, messageIds] of groupedIds.entries()) {
    const branchId = await ensureChatBranchGraph(tx, chatId);
    if (!branchId) continue;
    const branches = await queryRows(
      tx,
      headMessageIdRowSchema,
      "SELECT head_message_id FROM chat_branches WHERE chat_id = ? AND id = ?",
      [chatId, branchId],
    );
    const linkedIds = await loadLinkedMessageIds(tx, chatId, messageIds);
    states.set(chatId, {
      branchId,
      headId: branches.at(0)?.head_message_id ?? null,
      headChanged: false,
      linkedIds,
    });
  }
  return states;
}

/**
 * Appends trailing branch-head and chat last-message-time update statements.
 * 브랜치 헤드 및 채팅 최근 메시지 시각 갱신 문장을 배치 끝에 추가한다.
 *
 * @param statements - Target statement buffer. 대상 문장 버퍼.
 * @param states - Per-chat branch states. 채팅별 브랜치 상태 맵.
 * @param maxTimes - Maximum message timestamp observed per chat. 채팅별 최대 메시지 시각 맵.
 * @param now - Timestamp applied to `updated_at`. `updated_at`에 기록할 타임스탬프.
 */
function appendTrailingUpdates(
  statements: SqliteBatchStatement[],
  states: Map<string, ChatBranchState>,
  maxTimes: Map<string, number>,
  now: number,
): void {
  for (const [chatId, state] of states.entries()) {
    if (!state.headChanged) continue;
    statements.push({
      sql: BRANCH_HEAD_UPDATE_SQL,
      params: [state.headId, chatId, state.branchId],
    });
  }
  for (const [chatId, maxTime] of maxTimes.entries()) {
    statements.push({
      sql: CHAT_TIME_UPDATE_SQL,
      params: [maxTime, now, chatId],
    });
  }
}

/**
 * Upserts a batch of messages in one transaction while caching branch lookups
 * per chat and dispatching writes through `executeStatements`.
 * 채팅별 브랜치 조회를 캐시하고 `executeStatements`로 쓰기를 묶어 단일 트랜잭션에서
 * 메시지 배치를 upsert한다.
 *
 * @param tx - Active transactional SQLite executor. 활성 트랜잭션 SQLite 실행기.
 * @param inputs - Ordered message upsert inputs. 순서대로 처리할 메시지 upsert 입력 목록.
 */
export async function upsertMessagesBatchInTrx(
  tx: ISqliteExecutor,
  inputs: readonly UpsertMessageInput[],
): Promise<void> {
  if (inputs.length === 0) return;
  const now = Date.now();
  const groupedIds = groupMessageIdsByChat(inputs);
  const states = await loadChatBranchStates(tx, groupedIds);
  const maxTimes = new Map<string, number>();
  const statements: SqliteBatchStatement[] = [];

  for (const input of inputs) {
    statements.push({
      sql: MESSAGE_UPSERT_SQL,
      params: messageInsertValues(input, now),
    });
    const sentTime = input.message.time;
    if (typeof sentTime === "number") {
      const previous = maxTimes.get(input.chatId);
      if (previous === undefined || sentTime > previous) {
        maxTimes.set(input.chatId, sentTime);
      }
    }
    const state = states.get(input.chatId);
    if (!state || state.linkedIds.has(input.messageId)) continue;
    statements.push({
      sql: BRANCH_LINK_INSERT_SQL,
      params: [input.chatId, input.messageId, state.headId, state.branchId],
    });
    state.linkedIds.add(input.messageId);
    state.headId = input.messageId;
    state.headChanged = true;
  }

  appendTrailingUpdates(statements, states, maxTimes, now);
  await executeStatements(tx, statements);
}
