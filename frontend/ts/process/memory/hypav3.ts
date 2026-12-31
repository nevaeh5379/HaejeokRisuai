import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { ChatFields as Chat } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { ChatTokenizer } from "src/ts/tokenizer/tokenizer";
import {
  tryRunNodeHypaV3Memory,
  type HypaGenerationContext,
  type NodeHypaV3Request,
} from "./nodeHypaMemory";
import {
  getCurrentHypaV3Preset,
  logPrefix,
  readPresetFields,
  type HypaV3FlowOptions,
  type HypaV3Result,
} from "./hypav3Shared";
import { hypaMemoryV3Main } from "./hypav3Main";
import { hypaMemoryV3MainExp } from "./hypav3MainExp";

export { createHypaV3Preset } from "./hypav3Preset";
export type {
  HypaV3Preset,
  HypaV3Settings,
} from "@risuai/protocol/domain/hypav3Preset.ts";
export {
  summarize,
  getCurrentHypaV3Preset,
  normalizeScores,
} from "./hypav3Shared";
export type { HypaV3Result } from "./hypav3Shared";

type HypaMemoryV3Args = [
  chats: OpenAIChat[],
  currentTokens: number,
  maxContextTokens: number,
  room: Chat,
  char: character | groupChat,
  tokenizer: ChatTokenizer,
  context?: HypaGenerationContext,
];

interface NodeV3Db {
  hypaModel: string | undefined;
  supaMemoryKey: string | undefined;
  hypaCustomSettings:
    | { url?: string; key?: string; model?: string }
    | undefined;
  voyageApiKey: string | undefined;
}

function buildNodeV3Request(options: {
  chats: OpenAIChat[];
  currentTokens: number;
  maxContextTokens: number;
  room: Chat;
  char: character | groupChat;
  db: NodeV3Db;
  maxResponse: number;
  settings: import("@risuai/protocol/domain/hypav3Preset.ts").HypaV3Settings;
}): NodeHypaV3Request {
  const { chats, currentTokens, maxContextTokens, room, char, db } = options;
  return {
    mode: "v3",
    chats,
    currentTokens,
    maxContextTokens,
    room: { id: room.id, hypaV3Data: room.hypaV3Data },
    character: { id: char.chaId, name: char.name, type: char.type },
    config: {
      maxResponse: options.maxResponse,
      hypaModel: db.hypaModel,
      supaMemoryKey: db.supaMemoryKey,
      customEmbedding: {
        url: db.hypaCustomSettings?.url ?? "",
        key: db.hypaCustomSettings?.key ?? "",
        model: db.hypaCustomSettings?.model ?? "",
      },
      voyageApiKey: db.voyageApiKey ?? "",
      v3Settings: options.settings,
    },
  };
}

/**
 * Delegates the HypaV3 run to the Node backend when supported, returning the
 * delegated result or null when the browser must handle it.
 * 지원될 경우 HypaV3 실행을 Node 백엔드에 위임하고, 위임된 결과 또는
 * 브라우저가 처리해야 함을 나타내는 null을 반환함.
 */
async function tryNodeHypaV3(
  options: HypaV3FlowOptions,
): Promise<HypaV3Result | null> {
  const { chats, currentTokens, maxContextTokens, room, char, tokenizer, context } =
    options;
  const sql = await getSqlStorage();
  const [dbSettings, preset] = await Promise.all([
    sql.setting.getMany([
      "hypaModel",
      "supaMemoryKey",
      "hypaCustomSettings",
      "voyageApiKey",
    ]),
    readPresetFields(["maxResponse"], sql),
  ]);
  const db: NodeV3Db = {
    hypaModel: dbSettings.hypaModel,
    supaMemoryKey: dbSettings.supaMemoryKey,
    hypaCustomSettings: dbSettings.hypaCustomSettings,
    voyageApiKey: dbSettings.voyageApiKey,
  };
  const settings = (await getCurrentHypaV3Preset()).settings;
  const nodeResult = await tryRunNodeHypaV3Memory(
    buildNodeV3Request({
      chats,
      currentTokens,
      maxContextTokens,
      room,
      char,
      db,
      maxResponse: preset?.maxResponse ?? 500,
      settings,
    }),
    tokenizer,
    context,
  );

  return nodeResult.handled ? nodeResult.result : null;
}

/**
 * Wraps unexpected HypaV3 failures with the flow log prefix, preserving the
 * original error as the cause.
 * 예기치 않은 HypaV3 실패를 흐름 로그 접두어로 감싸고 원래 오류를 원인으로
 * 보존함.
 */
function wrapHypaV3Error(error: unknown): never {
  if (error instanceof Error) {
    // Standard Error instance
    error.message = `${logPrefix} ${error.message}`;
    throw error;
  }

  // Fallback for non-Error object
  let errorMessage: string;

  try {
    errorMessage = JSON.stringify(error);
  } catch {
    errorMessage = String(error);
  }

  throw new Error(`${logPrefix} ${errorMessage}`, { cause: error });
}

export async function hypaMemoryV3(
  ...args: HypaMemoryV3Args
): Promise<HypaV3Result> {
  const [
    chats,
    currentTokens,
    maxContextTokens,
    room,
    char,
    tokenizer,
    context = {},
  ] = args;
  const settings = (await getCurrentHypaV3Preset()).settings;
  const options: HypaV3FlowOptions = {
    chats,
    currentTokens,
    maxContextTokens,
    room,
    char,
    tokenizer,
    context,
  };

  try {
    const nodeResult = await tryNodeHypaV3(options);
    if (nodeResult) return nodeResult;

    if (settings.useExperimentalImpl) {
      console.log(logPrefix, "Using experimental implementation.");

      return await hypaMemoryV3MainExp(options);
    }

    return await hypaMemoryV3Main(options);
  } catch (error) {
    wrapHypaV3Error(error);
  }
}