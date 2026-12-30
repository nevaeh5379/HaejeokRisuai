import { z } from "zod";
import { isNodeServer } from "../../core/platform";
import {
  clearDurableModelJobDetached,
  shouldRecoverDurableModelJob,
} from "../../network/durableModelJobs";
import { notifyChatResponse } from "../../chat/chatNotifications";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { loadChatMessages } from "../../storage/sql/messagePersistence";
import { getNodeServerProxyAuth } from "../../storage/files/nodeStorage";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { DurableModelJobRecord } from "../../../../shared/protocol/modelJobs.ts";
import { setRemoteChatGeneration } from "../chat/runtimeState";

export type { DurableModelJobRecord } from "../../../../shared/protocol/modelJobs.ts";

const modelJobStatusSchema = z.enum(["running", "done", "failed", "aborted"]);

const durableModelJobSchema = z.strictObject({
  id: z.string(),
  chatId: z.string(),
  generationId: z.string().nullable(),
  protocol: z.string(),
  model: z.string().nullable(),
  speakerId: z.string().nullable(),
  targetOrigin: z.string().optional(),
  streaming: z.boolean(),
  recoverable: z.boolean(),
  status: modelJobStatusSchema,
  upstreamStatus: z.number().nullable(),
  contentType: z.string().nullable().optional(),
  error: z.string().nullable(),
  createdAt: z.number(),
  endedAt: z.number().nullable().optional(),
  bytes: z.number().optional(),
  claimed: z.boolean().optional(),
  sourceClientId: z.string().nullable().optional(),
});

const modelJobListSchema = z.strictObject({
  jobs: z.array(durableModelJobSchema),
});

const providerTextPartSchema = z.union([
  z.string(),
  z.null(),
  z.strictObject({ text: z.string().optional() }),
]);

const providerTextSchema = z.union([
  z.string(),
  z.array(providerTextPartSchema),
]);

type ProviderText = z.infer<typeof providerTextSchema>;
type DecodedProviderText = { text: string; reasoning: string };

const openAiMessageSchema = z.strictObject({
  content: providerTextSchema.nullish(),
  reasoning_content: providerTextSchema.nullish(),
  reasoning: providerTextSchema.nullish(),
  thinking: providerTextSchema.nullish(),
});

const openAiChoiceSchema = z.strictObject({
  message: openAiMessageSchema.optional(),
  delta: openAiMessageSchema.optional(),
  text: providerTextSchema.nullish(),
});

const openAiResponseSchema = z.strictObject({
  choices: z.array(openAiChoiceSchema).optional(),
});

const responsesPartSchema = z.strictObject({
  type: z.string().optional(),
  text: providerTextSchema.nullish(),
  summary: providerTextSchema.nullish(),
});

const responsesItemSchema = z.strictObject({
  content: z.array(responsesPartSchema).optional(),
});

const responsesResponseSchema = z.strictObject({
  type: z.string().optional(),
  delta: providerTextSchema.nullish(),
  output_text: providerTextSchema.nullish(),
  output: z.array(responsesItemSchema).optional(),
  response: z
    .strictObject({ output: z.array(responsesItemSchema).optional() })
    .optional(),
});

const anthropicBlockSchema = z.strictObject({
  type: z.string().optional(),
  text: providerTextSchema.nullish(),
  thinking: providerTextSchema.nullish(),
});

const anthropicResponseSchema = z.strictObject({
  type: z.string().optional(),
  delta: anthropicBlockSchema.optional(),
  content: z.array(anthropicBlockSchema).optional(),
});

const geminiPartSchema = z.strictObject({
  text: z.string().optional(),
  thought: z.boolean().optional(),
});

const geminiCandidateSchema = z.strictObject({
  content: z
    .strictObject({ parts: z.array(geminiPartSchema).optional() })
    .optional(),
});

const geminiResponseSchema = z.strictObject({
  candidates: z.array(geminiCandidateSchema).optional(),
});

/**
 * Converts a validated provider text field into a string.
 * 검증된 공급자 텍스트 필드를 문자열로 변환함.
 *
 * @param value - Validated provider text value. 검증된 공급자 텍스트 값.
 * @returns Concatenated text content. 연결된 텍스트 내용.
 */
function asText(value: ProviderText | null | undefined): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  let text = "";
  for (const part of value) {
    if (typeof part === "string") text += part;
    else if (part?.text) text += part.text;
  }
  return text;
}

/**
 * Decodes an OpenAI-shaped response object.
 * OpenAI 형태의 응답 객체를 디코딩함.
 *
 * @param value - Parsed provider JSON value. 해석된 공급자 JSON 값.
 * @returns Decoded text and reasoning. 디코딩된 텍스트와 추론.
 */
function decodeOpenAIJson(value: unknown): DecodedProviderText {
  const parsed = openAiResponseSchema.safeParse(value);
  if (!parsed.success) return { text: "", reasoning: "" };
  const choice = parsed.data.choices?.[0];
  if (!choice) return { text: "", reasoning: "" };
  const message = choice.message ?? choice.delta ?? {};
  const text = asText(message.content) || asText(choice.text);
  const reasoning =
    asText(message.reasoning_content) ||
    asText(message.reasoning) ||
    asText(message.thinking);
  return { text, reasoning };
}

/**
 * Decodes a Responses API delta event when present.
 * Responses API 델타 이벤트가 있으면 디코딩함.
 *
 * @param data - Validated Responses API payload. 검증된 Responses API 페이로드.
 * @returns Decoded delta, or null when the payload is not a delta. 디코딩된 델타, 델타가 아니면 null.
 */
function decodeResponsesDelta(
  data: z.infer<typeof responsesResponseSchema>,
): DecodedProviderText | null {
  if (data.type === "response.output_text.delta") {
    return { text: asText(data.delta), reasoning: "" };
  }
  if (
    data.type === "response.reasoning_summary_text.delta" ||
    data.type === "response.reasoning_text.delta"
  ) {
    return { text: "", reasoning: asText(data.delta) };
  }
  return null;
}

/**
 * Decodes output items from a Responses API payload.
 * Responses API 페이로드의 출력 항목을 디코딩함.
 *
 * @param output - Validated output items. 검증된 출력 항목.
 * @returns Aggregated text and reasoning. 집계된 텍스트와 추론.
 */
function decodeResponsesOutput(
  output: Array<z.infer<typeof responsesItemSchema>>,
): DecodedProviderText {
  let text = "";
  let reasoning = "";
  for (const item of output) {
    for (const part of item.content ?? []) {
      if (part.type === "output_text") {
        text += asText(part.text);
      } else if ((part.type ?? "").includes("reasoning")) {
        reasoning += asText(part.text ?? part.summary);
      }
    }
  }
  return { text, reasoning };
}

/**
 * Decodes a Responses API response object.
 * Responses API 응답 객체를 디코딩함.
 *
 * @param value - Parsed provider JSON value. 해석된 공급자 JSON 값.
 * @returns Decoded text and reasoning. 디코딩된 텍스트와 추론.
 */
function decodeResponsesJson(value: unknown): DecodedProviderText {
  const parsed = responsesResponseSchema.safeParse(value);
  if (!parsed.success) return { text: "", reasoning: "" };
  const delta = decodeResponsesDelta(parsed.data);
  if (delta) return delta;
  const output = parsed.data.output ?? parsed.data.response?.output ?? [];
  const decoded = decodeResponsesOutput(output);
  return {
    text: asText(parsed.data.output_text) + decoded.text,
    reasoning: decoded.reasoning,
  };
}

/**
 * Decodes a list of Anthropic content blocks.
 * Anthropic 콘텐츠 블록 목록을 디코딩함.
 *
 * @param content - Validated content blocks. 검증된 콘텐츠 블록.
 * @returns Aggregated text and reasoning. 집계된 텍스트와 추론.
 */
function decodeAnthropicContent(
  content: Array<z.infer<typeof anthropicBlockSchema>>,
): DecodedProviderText {
  let text = "";
  let reasoning = "";
  for (const part of content) {
    if (part.type === "text") text += asText(part.text);
    else if (part.type === "thinking") reasoning += asText(part.thinking);
  }
  return { text, reasoning };
}

/**
 * Decodes an Anthropic response object.
 * Anthropic 응답 객체를 디코딩함.
 *
 * @param value - Parsed provider JSON value. 해석된 공급자 JSON 값.
 * @returns Decoded text and reasoning. 디코딩된 텍스트와 추론.
 */
function decodeAnthropicJson(value: unknown): DecodedProviderText {
  const parsed = anthropicResponseSchema.safeParse(value);
  if (!parsed.success) return { text: "", reasoning: "" };
  const data = parsed.data;
  if (data.type === "content_block_delta") {
    if (data.delta?.type === "text_delta") {
      return { text: asText(data.delta.text), reasoning: "" };
    }
    if (data.delta?.type === "thinking_delta") {
      return { text: "", reasoning: asText(data.delta.thinking) };
    }
  }
  return decodeAnthropicContent(data.content ?? []);
}

/**
 * Decodes a Gemini response object.
 * Gemini 응답 객체를 디코딩함.
 *
 * @param value - Parsed provider JSON value. 해석된 공급자 JSON 값.
 * @returns Decoded text and reasoning. 디코딩된 텍스트와 추론.
 */
function decodeGeminiJson(value: unknown): DecodedProviderText {
  const parsed = geminiResponseSchema.safeParse(value);
  if (!parsed.success) return { text: "", reasoning: "" };
  let text = "";
  let reasoning = "";
  for (const candidate of parsed.data.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      if (typeof part.text !== "string") continue;
      if (part.thought) reasoning += part.text;
      else text += part.text;
    }
  }
  return { text, reasoning };
}

/**
 * Selects the provider decoder for a durable job protocol name.
 * 영구 작업 프로토콜 이름에 맞는 공급자 디코더를 선택함.
 *
 * @param protocol - Stored protocol name. 저장된 프로토콜 이름.
 * @returns Decoder function for the protocol. 프로토콜용 디코더 함수.
 */
function selectDecoder(
  protocol: string | null | undefined,
): (value: unknown) => DecodedProviderText {
  switch (protocol) {
    case "anthropic":
      return decodeAnthropicJson;
    case "gemini":
      return decodeGeminiJson;
    case "openai-responses":
      return decodeResponsesJson;
    default:
      return decodeOpenAIJson;
  }
}

/**
 * Parses a JSON payload into an unknown value without throwing.
 * 예외 없이 JSON 페이로드를 unknown 값으로 해석함.
 *
 * @param raw - Raw JSON text. 원본 JSON 텍스트.
 * @returns Parse result with success flag. 성공 플래그가 포함된 파싱 결과.
 */
function parseJsonUnknown(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    const value: unknown = JSON.parse(raw);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

function withReasoning(reasoning: string, text: string): string {
  return reasoning.trim()
    ? `<Thoughts>\n${reasoning.trim()}\n</Thoughts>\n\n${text}`
    : text;
}

function ssePayloads(raw: string): string[] {
  const payloads: string[] = [];
  let dataLines: string[] = [];
  const flush = () => {
    if (dataLines.length > 0) payloads.push(dataLines.join("\n"));
    dataLines = [];
  };
  for (const line of raw.replaceAll("\r\n", "\n").split("\n")) {
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  flush();
  return payloads.filter((value) => value && value !== "[DONE]");
}

export function decodeDurableModelJob(
  protocol: string | null | undefined,
  raw: string,
  streaming: boolean,
): string {
  const decoder = selectDecoder(protocol);
  let text = "";
  let reasoning = "";

  if (!streaming) {
    const parsed = parseJsonUnknown(raw);
    if (!parsed.ok) return raw;
    const decoded = decoder(parsed.value);
    return withReasoning(decoded.reasoning, decoded.text);
  }

  for (const payload of ssePayloads(raw)) {
    const parsed = parseJsonUnknown(payload);
    if (!parsed.ok) continue;
    const decoded = decoder(parsed.value);
    text += decoded.text;
    reasoning += decoded.reasoning;
  }
  return withReasoning(reasoning, text);
}

async function authHeaders(): Promise<Record<string, string>> {
  return { "risu-auth": await getNodeServerProxyAuth() };
}

async function listJobs(
  filter: "active" | "unclaimed",
): Promise<DurableModelJobRecord[]> {
  try {
    const response = await fetch(`/api/model-jobs?${filter}=1`, {
      headers: await authHeaders(),
    });
    if (!response.ok) return [];
    const raw: unknown = await response.json();
    const parsed = modelJobListSchema.safeParse(raw);
    return parsed.success ? parsed.data.jobs : [];
  } catch {
    return [];
  }
}

async function getJob(jobId: string): Promise<DurableModelJobRecord | null> {
  try {
    const response = await fetch(
      `/api/model-jobs/${encodeURIComponent(jobId)}`,
      { headers: await authHeaders() },
    );
    if (!response.ok) return null;
    const raw: unknown = await response.json();
    const parsed = durableModelJobSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function claimJob(jobId: string): Promise<void> {
  try {
    await fetch(`/api/model-jobs/${encodeURIComponent(jobId)}/claim`, {
      method: "POST",
      headers: await authHeaders(),
    });
  } catch {
    // A missed claim only causes another idempotent recovery attempt later.
  }
}

async function readJournal(
  job: DurableModelJobRecord,
  onProgress?: (raw: string) => void,
): Promise<string> {
  const response = await fetch(
    `/api/model-jobs/${encodeURIComponent(job.id)}/stream`,
    { headers: await authHeaders() },
  );
  if (!response.ok) {
    throw new Error(`Model job journal unavailable (${response.status})`);
  }
  if (!onProgress || !response.body) return await response.text();

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
    onProgress(raw);
  }
  raw += decoder.decode();
  onProgress(raw);
  return raw;
}

const remotePreviewGenerationIds = new Set<string>();
const pendingPreviewTexts = new Map<string, string>();
const previewFlushes = new Set<string>();

/**
 * Locates an existing recovered message for a generation.
 * 생성에 대한 기존 복구 메시지를 찾음.
 *
 * @param messages - Messages in the target chat. 대상 채팅의 메시지.
 * @param generationId - Generation identifier. 생성 식별자.
 * @returns Matching message, or undefined when absent. 일치하는 메시지, 없으면 undefined.
 */
function findRecoveredMessage(
  messages: readonly Message[],
  generationId: string,
): Message | undefined {
  for (const message of messages) {
    if (
      message.chatId === generationId ||
      message.generationInfo.generationId === generationId
    ) {
      return message;
    }
  }
  return undefined;
}

/**
 * Builds a new recovered char message for a remote job.
 * 원격 작업을 위한 새 복구 캐릭터 메시지를 생성함.
 *
 * @param job - Remote model job. 원격 모델 작업.
 * @param generationId - Generation identifier. 생성 식별자.
 * @param text - Recovered message text. 복구된 메시지 텍스트.
 * @returns New message ready for persistence. 저장 준비가 된 새 메시지.
 */
function createRecoveredMessage(
  job: DurableModelJobRecord,
  generationId: string,
  text: string,
): Message {
  return {
    chatId: generationId,
    illustrations: [],
    role: "char",
    data: text,
    saying: job.speakerId ?? "",
    time: Date.now(),
    generationInfo: {
      generationId,
      model: job.model ?? undefined,
    },
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
  };
}

/**
 * Schedules a serialized recovered-preview write for a running remote job.
 * 실행 중인 원격 작업의 복구 미리보기 쓰기를 순차적으로 예약함.
 *
 * @param job - Remote job being recovered. 복구 중인 원격 작업.
 * @param text - Latest decoded preview text. 최신으로 디코딩된 미리보기 텍스트.
 */
function schedulePreviewRecoveredText(
  job: DurableModelJobRecord,
  text: string,
): void {
  if (!job.generationId || !text.trim()) return;
  pendingPreviewTexts.set(job.id, text);
  if (previewFlushes.has(job.id)) return;
  previewFlushes.add(job.id);
  void (async () => {
    try {
      for (;;) {
        const latest = pendingPreviewTexts.get(job.id);
        if (latest === undefined) break;
        pendingPreviewTexts.delete(job.id);
        await previewRecoveredText(job, latest);
      }
    } catch (error) {
      console.warn("[ModelJobRecovery] preview write failed", job.id, error);
      pendingPreviewTexts.delete(job.id);
    } finally {
      previewFlushes.delete(job.id);
    }
  })();
}

async function previewRecoveredText(
  job: DurableModelJobRecord,
  text: string,
): Promise<void> {
  const generationId = job.generationId;
  if (!generationId || !text.trim()) return;
  const chatId = activeSelection.chatId;
  if (!chatId || chatId !== job.chatId) return;
  const sql = await getSqlStorage();
  const messages = await loadChatMessages(sql, chatId);
  const existing = findRecoveredMessage(messages, generationId);
  if (!existing) {
    await sql.message.create(
      chatId,
      createRecoveredMessage(job, generationId, text),
    );
    remotePreviewGenerationIds.add(generationId);
    return;
  }
  if (existing.data.length > text.length) return;
  existing.data = text;
  existing.generationInfo.generationId = generationId;
  if (job.model) existing.generationInfo.model = job.model;
  await sql.message.update(existing.chatId, {
    data: existing.data,
    generationInfo: existing.generationInfo,
  });
}

async function clearRecoveredPreview(
  job: DurableModelJobRecord,
): Promise<void> {
  const generationId = job.generationId;
  if (!generationId || !remotePreviewGenerationIds.delete(generationId)) {
    return;
  }
  pendingPreviewTexts.delete(job.id);
  if (activeSelection.chatId !== job.chatId) return;
  try {
    const sql = await getSqlStorage();
    await sql.message.delete(generationId);
  } catch (error) {
    console.warn("[ModelJobRecovery] preview cleanup failed", job.id, error);
  }
}

/**
 * Updates an existing recovered message during final slotting.
 * 최종 슬롯 배치 중 기존 복구 메시지를 갱신함.
 *
 * @param job - Remote job being finalized. 마무리 중인 원격 작업.
 * @param existing - Existing chat message. 기존 채팅 메시지.
 * @param generationId - Generation identifier. 생성 식별자.
 * @param text - Final recovered text. 최종 복구 텍스트.
 */
async function updateRecoveredSlotMessage(
  job: DurableModelJobRecord,
  existing: Message,
  generationId: string,
  text: string,
): Promise<void> {
  const wasPreview = remotePreviewGenerationIds.delete(generationId);
  const changed = existing.data.length < text.length;
  if (changed) existing.data = text;
  existing.generationInfo.generationId = generationId;
  if (job.model) existing.generationInfo.model = job.model;
  if (wasPreview || changed) {
    const sql = await getSqlStorage();
    await sql.message.update(existing.chatId, {
      data: existing.data,
      generationInfo: existing.generationInfo,
    });
  }
}

async function slotRecoveredText(
  job: DurableModelJobRecord,
  text: string,
): Promise<void> {
  const generationId = job.generationId;
  if (!generationId || !text.trim()) return;
  pendingPreviewTexts.delete(job.id);
  const storage = await getSqlStorage();
  const messages = await loadChatMessages(storage, job.chatId);
  const existing = findRecoveredMessage(messages, generationId);

  if (existing) {
    await updateRecoveredSlotMessage(job, existing, generationId, text);
  } else {
    await storage.message.create(
      job.chatId,
      createRecoveredMessage(job, generationId, text),
    );
  }
  await claimJob(job.id);
}

async function recoverTerminalJob(job: DurableModelJobRecord): Promise<void> {
  if (job.status === "failed") {
    await clearRecoveredPreview(job);
    console.warn("[ModelJobRecovery] generation failed", job.id, job.error);
    await claimJob(job.id);
    return;
  }
  if (job.status !== "done") return;
  if (
    job.upstreamStatus == null ||
    job.upstreamStatus < 200 ||
    job.upstreamStatus >= 300
  ) {
    console.warn(
      "[ModelJobRecovery] upstream returned",
      job.upstreamStatus,
      job.id,
    );
    await claimJob(job.id);
    return;
  }
  const raw = await readJournal(job);
  const text = decodeDurableModelJob(job.protocol, raw, job.streaming === true);
  if (!text.trim()) {
    console.warn("[ModelJobRecovery] recovered response was empty", job.id);
    await claimJob(job.id);
    return;
  }
  await slotRecoveredText(job, text);
}

/**
 * Notifies the user when a recovered job finishes while the page is hidden.
 * 페이지가 숨겨진 동안 복구된 작업이 완료되면 사용자에게 알림.
 *
 * @param terminal - Terminal remote job. 종료 상태의 원격 작업.
 */
function notifyHiddenCompletedJob(terminal: DurableModelJobRecord): void {
  if (document.visibilityState === "visible") return;
  void notifyChatResponse({
    chatId: terminal.chatId,
    dedupeKey: `model-job:${terminal.generationId || terminal.id}`,
  });
}

/**
 * Applies the terminal state of an active remote job recovery attempt.
 * 활성 원격 작업 복구 시도의 종료 상태를 적용함.
 *
 * @param terminal - Terminal remote job. 종료 상태의 원격 작업.
 * @param raw - Raw journal contents read during recovery. 복구 중 읽은 원본 저널 내용.
 */
async function applyActiveTerminal(
  terminal: DurableModelJobRecord,
  raw: string,
): Promise<void> {
  if (terminal.status === "done") {
    notifyHiddenCompletedJob(terminal);
    const text = decodeDurableModelJob(
      terminal.protocol,
      raw,
      terminal.streaming === true,
    );
    if (text.trim()) await slotRecoveredText(terminal, text);
    else await claimJob(terminal.id);
    return;
  }
  if (terminal.status === "failed") {
    await clearRecoveredPreview(terminal);
    console.warn(
      "[ModelJobRecovery] background generation failed",
      terminal.id,
      terminal.error,
    );
    await claimJob(terminal.id);
    return;
  }
  if (terminal.status === "aborted") await clearRecoveredPreview(terminal);
}

const attachedJobs = new Set<string>();
let recoveryInFlight: Promise<void> | null = null;
let recoveryTriggersInstalled = false;

async function recoverActiveJob(job: DurableModelJobRecord): Promise<void> {
  if (attachedJobs.has(job.id) || !shouldRecoverDurableModelJob(job)) return;
  attachedJobs.add(job.id);
  let reachedTerminalState = false;
  try {
    // The stream endpoint replays the journal from byte zero and then tails it
    // until the server-side upstream request becomes terminal.
    let lastPreviewAt = 0;
    const raw = await readJournal(job, (partialRaw) => {
      const now = Date.now();
      if (now - lastPreviewAt < 50) return;
      lastPreviewAt = now;
      const partialText = decodeDurableModelJob(
        job.protocol,
        partialRaw,
        job.streaming === true,
      );
      schedulePreviewRecoveredText(job, partialText);
    });
    const terminal = await getJob(job.id);
    if (!terminal) return;
    reachedTerminalState = terminal.status !== "running";
    await applyActiveTerminal(terminal, raw);
  } catch (error) {
    console.warn(
      "[ModelJobRecovery] active job reattach failed",
      job.id,
      error,
    );
  } finally {
    attachedJobs.delete(job.id);
    if (reachedTerminalState) {
      clearDurableModelJobDetached(job.id);
      setRemoteChatGeneration(job.chatId, false, "model-job:" + job.id);
    }
  }
}

async function runRecovery(): Promise<void> {
  if (!isNodeServer) return;
  const [unclaimed, active] = await Promise.all([
    listJobs("unclaimed"),
    listJobs("active"),
  ]);
  for (const job of unclaimed) {
    if (!shouldRecoverDurableModelJob(job)) continue;
    setRemoteChatGeneration(job.chatId, false, "model-job:" + job.id);
    try {
      await recoverTerminalJob(job);
      clearDurableModelJobDetached(job.id);
    } catch (error) {
      console.warn(
        "[ModelJobRecovery] terminal recovery failed",
        job.id,
        error,
      );
    }
  }
  for (const job of active) {
    if (!shouldRecoverDurableModelJob(job)) continue;
    setRemoteChatGeneration(job.chatId, true, "model-job:" + job.id);
    void recoverActiveJob(job);
  }
}

export async function recoverDurableModelJobs(): Promise<void> {
  if (!isNodeServer) return;
  if (recoveryInFlight) return recoveryInFlight;
  recoveryInFlight = runRecovery().finally(() => {
    recoveryInFlight = null;
  });
  return recoveryInFlight;
}

export function initDurableModelJobRecovery(): void {
  if (!isNodeServer || recoveryTriggersInstalled) return;
  recoveryTriggersInstalled = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void recoverDurableModelJobs();
  });
  window.addEventListener("online", () => {
    void recoverDurableModelJobs();
  });
  void recoverDurableModelJobs();
}
