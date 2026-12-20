import { isNodeServer } from "../../core/platform";
import {
  clearDurableModelJobDetached,
  shouldRecoverDurableModelJob,
} from "../../network/durableModelJobs";
import { notifyChatResponse } from "../../chat/chatNotifications";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { saveChatMessage } from "../../storage/sql/messagePersistence";
import { getNodeServerProxyAuth } from "../../storage/files/nodeStorage";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { DurableModelJobRecord } from "../../../../shared/protocol/modelJobs.ts";
import { setRemoteChatGeneration } from "../chat/runtimeState";

export type { DurableModelJobRecord } from "../../../../shared/protocol/modelJobs.ts";

async function authHeaders(): Promise<Record<string, string>> {
  return { "risu-auth": await getNodeServerProxyAuth() };
}

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) =>
      typeof part === "string"
        ? part
        : typeof part?.text === "string"
          ? part.text
          : "",
    )
    .join("");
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

function decodeOpenAIJson(value: any): { text: string; reasoning: string } {
  const choice = value?.choices?.[0];
  const message = choice?.message ?? choice?.delta ?? {};
  const text = asText(message.content) || asText(choice?.text);
  const reasoning =
    asText(message.reasoning_content) ||
    asText(message.reasoning) ||
    asText(message.thinking);
  return { text, reasoning };
}

function decodeResponsesJson(value: any): { text: string; reasoning: string } {
  if (value?.type === "response.output_text.delta") {
    return { text: asText(value.delta), reasoning: "" };
  }

  if (
    value?.type === "response.reasoning_summary_text.delta" ||
    value?.type === "response.reasoning_text.delta"
  ) {
    return { text: "", reasoning: asText(value.delta) };
  }

  let text = asText(value?.output_text);
  let reasoning = "";
  for (const item of value?.output ?? value?.response?.output ?? []) {
    for (const part of item?.content ?? []) {
      if (part?.type === "output_text") text += asText(part.text);
      else if (String(part?.type ?? "").includes("reasoning")) {
        reasoning += asText(part.text ?? part.summary);
      }
    }
  }

  return { text, reasoning };
}

function decodeAnthropicJson(value: any): { text: string; reasoning: string } {
  if (value?.type === "content_block_delta") {
    if (value?.delta?.type === "text_delta") {
      return { text: asText(value.delta.text), reasoning: "" };
    }

    if (value?.delta?.type === "thinking_delta") {
      return { text: "", reasoning: asText(value.delta.thinking) };
    }
  }
  let text = "";
  let reasoning = "";
  for (const part of value?.content ?? []) {
    if (part?.type === "text") text += asText(part.text);
    else if (part?.type === "thinking") reasoning += asText(part.thinking);
  }

  return { text, reasoning };
}

function decodeGeminiJson(value: any): { text: string; reasoning: string } {
  let text = "";
  let reasoning = "";
  const candidates = Array.isArray(value?.candidates) ? value.candidates : [];
  for (const candidate of candidates) {
    for (const part of candidate?.content?.parts ?? []) {
      if (typeof part?.text !== "string") continue;
      if (part.thought) reasoning += part.text;
      else text += part.text;
    }
  }

  return { text, reasoning };
}

export function decodeDurableModelJob(
  protocol: string | null | undefined,
  raw: string,
  streaming: boolean,
): string {
  const decoder =
    protocol === "anthropic"
      ? decodeAnthropicJson
      : protocol === "gemini"
        ? decodeGeminiJson
        : protocol === "openai-responses"
          ? decodeResponsesJson
          : decodeOpenAIJson;
  let text = "";
  let reasoning = "";
  const values: any[] = [];
  if (streaming) {
    for (const payload of ssePayloads(raw)) {
      try {
        values.push(JSON.parse(payload));
      } catch {
        // Ignore keepalive/non-JSON stream frames.
      }
    }
  } else {
    try {
      values.push(JSON.parse(raw));
    } catch {
      return raw;
    }
  }

  for (const value of values) {
    const decoded = decoder(value);
    text += decoded.text;
    reasoning += decoded.reasoning;
  }
  return withReasoning(reasoning, text);
}

async function listJobs(
  filter: "active" | "unclaimed",
): Promise<DurableModelJobRecord[]> {
  try {
    const response = await fetch(`/api/model-jobs?${filter}=1`, {
      headers: await authHeaders(),
    });
    if (!response.ok) return [];
    const parsed = await response.json();
    return Array.isArray(parsed?.jobs) ? parsed.jobs : [];
  } catch {
    return [];
  }
}

async function getJob(jobId: string): Promise<DurableModelJobRecord | null> {
  try {
    const response = await fetch(
      `/api/model-jobs/${encodeURIComponent(jobId)}`,
      {
        headers: await authHeaders(),
      },
    );
    return response.ok ? await response.json() : null;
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
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
    onProgress(raw);
  }
  raw += decoder.decode();
  onProgress(raw);
  return raw;
}

type LocatedChat = {
  characterIndex: number;
  chatIndex: number;
};

const remotePreviewGenerationIds = new Set<string>();
const pendingPreviewTexts = new Map<string, string>();
const previewFlushes = new Set<string>();

/**
 * Schedules a serialized recovered-preview write for a running remote job.
 * 실행 중인 원격 작업의 복구 미리보기 쓰기를 순차적으로 예약합니다.
 *
 * @param job - Remote job being recovered. 복구 중인 원격 작업입니다.
 * @param text - Latest decoded preview text. 최신으로 디코딩된 미리보기 텍스트입니다.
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
      while (true) {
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
  const messages = await sql.message.list(chatId, { mode: "full" });
  const existing = messages.find(
    (message) =>
      message?.chatId === generationId ||
      message?.generationInfo?.generationId === generationId,
  );
  if (existing) {
    if ((existing.data?.length ?? 0) <= text.length) {
      existing.data = text;
      existing.generationInfo ??= {};
      existing.generationInfo.generationId = generationId;
      if (job.model) existing.generationInfo.model = job.model;
      await saveChatMessage(chatId, existing);
    }
  } else {
    const message: Message = {
      role: "char",
      data: text,
      time: Date.now(),
      chatId: generationId,
      generationInfo: {
        generationId,
        model: job.model ?? undefined,
      },
    };
    if (job.speakerId) message.saying = job.speakerId;
    await saveChatMessage(chatId, message);
    remotePreviewGenerationIds.add(generationId);
  }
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
    await sql.message.delete(job.chatId, generationId);
  } catch (error) {
    console.warn("[ModelJobRecovery] preview cleanup failed", job.id, error);
  }
}

async function slotRecoveredText(
  job: DurableModelJobRecord,
  text: string,
): Promise<void> {
  if (!job.generationId || !text.trim()) return;
  pendingPreviewTexts.delete(job.id);
  const storage = await getSqlStorage();
  const messages = await storage.message.list(job.chatId, { mode: "full" });
  const existing = messages.find(
    (message) =>
      message?.chatId === job.generationId ||
      message?.generationInfo?.generationId === job.generationId,
  );

  if (existing) {
    const wasPreview = remotePreviewGenerationIds.delete(job.generationId);
    const changed = (existing.data?.length ?? 0) < text.length;
    if (changed) existing.data = text;
    existing.generationInfo ??= {};
    existing.generationInfo.generationId = job.generationId;
    if (job.model) existing.generationInfo.model = job.model;
    if (wasPreview || changed) {
      await saveChatMessage(job.chatId, existing);
    }
  } else {
    const message: Message = {
      role: "char",
      data: text,
      time: Date.now(),
      chatId: job.generationId,
      generationInfo: {
        generationId: job.generationId,
        model: job.model ?? undefined,
      },
    };
    if (job.speakerId) message.saying = job.speakerId;
    await saveChatMessage(job.chatId, message);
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
    if (terminal.status === "done") {
      // The local pipeline may have died while the page was backgrounded;
      // surfacing the alarm here covers reconnects the realtime SSE missed.
      if (document.visibilityState !== "visible") {
        void notifyChatResponse({
          chatId: terminal.chatId,
          // The SW records the server push under the job's generationId, so
          // the dedupe key must use that id — not the job id.
          dedupeKey: `model-job:${terminal.generationId || terminal.id}`,
        });
      }

      const text = decodeDurableModelJob(
        terminal.protocol,
        raw,
        terminal.streaming === true,
      );
      if (text.trim()) await slotRecoveredText(terminal, text);
      else await claimJob(terminal.id);
    } else if (terminal.status === "failed") {
      await clearRecoveredPreview(terminal);
      console.warn(
        "[ModelJobRecovery] background generation failed",
        terminal.id,
        terminal.error,
      );
      await claimJob(terminal.id);
    } else if (terminal.status === "aborted") await clearRecoveredPreview(terminal);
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
