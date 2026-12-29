import type {
  Illustration,
  IllustrationContext,
  IllustrationMessage,
  IllustrationSettings,
  IllustrationTarget,
} from "@risuai/protocol/src/illustration.ts";
import { readIllustrationHistory } from "@risuai/protocol/src/illustrationStorage.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { getPersonaPrompt } from "../../util/util";
import { risuChatParser } from "../scripts/scripts";
import { safeStructuredClone } from "../../util/polyfill";
import { z } from "zod";

export interface IllustrationContextRequest {
  storage: ISqlStorage;
  target: IllustrationTarget;
  char: CharacterFields | character;
  chat: ChatFields;
  message: IllustrationMessage;
  item: Illustration;
  position: number;
  settings: IllustrationSettings;
}

type ChatTarget = { characterId: string; chatId: string };
type ContextParser = (text: string) => string;

interface MemoryCandidate {
  chatMemos: string[];
  text: string;
}

/** Validates legacy cumulative supa-memory summaries at the cache boundary. */
const legacySummarySchema = z.array(
  z.looseObject({ id: z.string(), supa: z.string() }),
);

/**
 * Normalizes a portable illustration message into a domain {@link Message} for read-only lore scanning.
 * 읽기 전용 로어 스캔을 위해 플랫폼 공통 삽화 메시지를 도메인 {@link Message}로 정규화함.
 *
 * @param source - Illustration message record. 삽화 메시지 레코드.
 * @param fallbackId - Identifier used when the record has no legacy chatId. 레코드에 기존 chatId가 없을 때 사용할 식별자.
 * @returns Normalized domain message. 정규화된 도메인 메시지.
 */
function toDomainMessage(
  source: IllustrationMessage,
  fallbackId: string,
): Message {
  const { id, ...rest } = source;
  return {
    id: id ?? fallbackId,
    disabled: false,
    otherUser: false,
    isComment: false,
    ...rest,
  };
}

async function buildLorebookContext(
  request: IllustrationContextRequest,
  chatTarget: ChatTarget,
  parse: ContextParser,
): Promise<string> {
  const { storage, target, char, chat, message, item, position, settings } =
    request;
  const globalSettings = await storage.setting.getMany([
    "loreBookDepth",
    "globalChatVariables",
  ]);
  const scanDepth = Math.max(
    settings.recentMessages,
    char.loreSettings?.scanDepth ?? globalSettings.loreBookDepth ?? 5,
  );
  const history = await readIllustrationHistory(
    {
      loadChat: async (chatId) => {
        const chatRow = await storage.chat.read(chatId, "activeBranchId");
        return chatRow.activeBranchId === undefined
          ? {}
          : { activeBranchId: chatRow.activeBranchId };
      },
      loadChatMessagePage: storage.message.page,
    },
    target.chatId,
    position,
    scanDepth,
  );
  const scene: Message = toDomainMessage(
    {
      ...message,
      data: message.data.slice(0, message.data.indexOf(item.token)),
    },
    target.messageId,
  );
  const { loadLoreBookV3Prompt } = await import("../lorebook/lorebook.svelte");
  const lore = await loadLoreBookV3Prompt(chatTarget, {
    chat: {
      ...chat,
      message: [
        ...history.map((entry, idx) =>
          toDomainMessage(entry, `${target.chatId}:history:${idx}`),
        ),
        scene,
      ],
    },
    moduleIds: chat.modules,
    chatVariables: safeStructuredClone(
      globalSettings.globalChatVariables ?? {},
    ),
    readOnly: true,
  });
  return lore.actives.map((l) => parse(l.prompt)).join("\n\n");
}

function appendLegacySummaries(
  candidates: MemoryCandidate[],
  supa: string[],
): void {
  let legacy: unknown;
  try {
    legacy = JSON.parse(supa.slice(1).join("\n"));
  } catch {
    // A malformed old cache must not trigger memory regeneration.
    return;
  }
  const parsed = legacySummarySchema.safeParse(legacy);
  if (!parsed.success) return;
  for (const summary of parsed.data) {
    candidates.push({ chatMemos: [summary.id], text: summary.supa });
  }
}

async function collectPrecedingChatIds(
  storage: ISqlStorage,
  chatId: string,
  position: number,
  needed: Set<string>,
): Promise<Set<string>> {
  const preceding = new Set<string>();
  let before = position;
  while (needed.size && before > 0) {
    const page = await storage.message.page(chatId, before, 50);
    for (const m of page.messages) {
      if (m.id && needed.delete(m.id)) preceding.add(m.id);
    }
    if (!page.hasMore || page.offset >= before) break;
    before = page.offset;
  }
  return preceding;
}

function resolveMemoryText(
  candidates: MemoryCandidate[],
  preceding: Set<string>,
  supa: string[],
): string {
  const memory = candidates
    .filter(
      (c) =>
        c.chatMemos.length && c.chatMemos.every((id) => preceding.has(id)),
    )
    .map((c) => c.text)
    .join("\n\n");
  if (!memory && supa[0] && preceding.has(supa[0])) {
    return supa.slice(1).join("\n");
  }
  return memory;
}

function readMemoryCandidates(
  metadata: Pick<ChatFields, "hypaV3Data" | "hypaV2Data"> | null,
): MemoryCandidate[] {
  return [
    ...(metadata?.hypaV3Data?.summaries ?? []).map((summary) => ({
      chatMemos: summary.chatMemos.flatMap((id) => (id === null ? [] : [id])),
      text: summary.text,
    })),
    ...(metadata?.hypaV2Data?.mainChunks ?? []).map((chunk) => ({
      chatMemos: chunk.chatMemos.flatMap((id) => (id === null ? [] : [id])),
      text: chunk.text,
    })),
  ];
}

function collectNeededIds(
  candidates: MemoryCandidate[],
  supa: string[],
): Set<string> {
  const needed = new Set(candidates.flatMap((c) => c.chatMemos));
  if (supa[0] && !supa[0].startsWith("hypa:")) needed.add(supa[0]);
  return needed;
}

async function buildMemoryContext(
  request: IllustrationContextRequest,
): Promise<string> {
  const { storage, target, position } = request;
  const metadata = await storage.chat
    .read(target.chatId, "hypaV3Data", "hypaV2Data", "supaMemoryData")
    .catch(() => null);
  const supa = metadata?.supaMemoryData?.split("\n") ?? [];
  const candidates = readMemoryCandidates(metadata);
  // Older HypaMemory keeps cumulative summaries keyed by their last message.
  if (supa[0]?.startsWith("hypa:")) {
    appendLegacySummaries(candidates, supa);
  }
  const needed = collectNeededIds(candidates, supa);
  const preceding = await collectPrecedingChatIds(
    storage,
    target.chatId,
    position,
    needed,
  );
  return resolveMemoryText(candidates, preceding, supa);
}

/**
 * Reconstructs optional context for an explicit tag rewrite at a historical illustration slot.
 *
 * 한국어: 과거 삽화 자리의 명시적 태그 재작성을 위해 선택한 문맥을 재구성하는 함수.
 *
 * @param request - Storage, stable targets, character/chat state and settings. / 저장소·안정적 대상·캐릭터/채팅 상태·설정.
 * @returns Selected descriptions, read-only lore and eligible cached memory. / 선택한 설명·읽기 전용 로어·사용 가능한 캐시 메모리.
 * @remarks
 * Lore scanning uses only history and the answer prefix; cached summaries must precede the answer.
 * Does not update lore activation flags or run a memory summarizer.
 * 한국어: 이전 대화·표식 직전 답변만으로 로어를 조회하고 답변 이전 메시지에 해당하는 캐시 요약만 사용.
 * 로어 활성화 상태 변경과 메모리 요약 생성은 실행하지 않는 방식.
 */
export async function currentIllustrationContext(
  request: IllustrationContextRequest,
): Promise<IllustrationContext> {
  const { settings, char, target } = request;
  const chatTarget: ChatTarget = {
    characterId: target.characterId,
    chatId: target.chatId,
  };
  /**
   * Expands chat placeholders using the explicit character/chat target.
   *
   * 한국어: 명시한 캐릭터·채팅 대상으로 문맥 텍스트의 치환 구문을 해석하는 함수.
   */
  const parse: ContextParser = (text: string) =>
    risuChatParser(text, { chara: char, chatTarget });
  const context: IllustrationContext = {
    description: settings.includeDescription
      ? parse(
          [char.desc, char.personality, char.scenario]
            .filter(Boolean)
            .join("\n\n"),
        )
      : undefined,
    persona: settings.includePersona
      ? parse(await getPersonaPrompt(chatTarget))
      : undefined,
  };
  if (settings.includeLorebook) {
    context.lorebook = await buildLorebookContext(request, chatTarget, parse);
  }
  if (settings.includeMemory) {
    context.memory = await buildMemoryContext(request);
  }
  return context;
}