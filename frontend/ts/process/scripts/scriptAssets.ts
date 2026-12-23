import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { assetRegex } from "../../parser/parser.svelte";
import type { CharacterRuntimeFields } from "../../character/characterParseFields";
import type { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { getModuleAssets } from "../modules/modules";
import { HypaProcesser } from "../memory/hypamemory";
import type { ScriptMode, ScriptRunState } from "./scriptExecution";

type ScriptStorage = Awaited<ReturnType<typeof getSqlStorage>>;

type ScriptCharacter = CharacterRuntimeFields;

export type ModuleRoom =
  | Pick<CharacterFields, "modules">
  | character
  | groupChat
  | undefined;

const bestMatchCache = new Map<string, string>();

export function clearBestMatchCache(): void {
  bestMatchCache.clear();
}

function readAdditionalAssets(
  char: ScriptCharacter,
): [string, string, string][] | null {
  if (char.type !== "character") return null;
  const assets: [string, string, string][] | undefined =
    "additionalAssets" in char ? char.additionalAssets : undefined;
  if (!assets || assets.length === 0) return null;
  return assets;
}

function createAssetProcesserLoader(
  assetNames: string[],
  chaId: string,
): () => Promise<HypaProcesser> {
  let processer: HypaProcesser | null = null;
  return async () => {
    if (processer) return processer;
    const created = new HypaProcesser(
      "auto",
      undefined,
      chaId ? `dynamic-assets:${chaId}` : undefined,
    );
    processer = created;
    const serverReady = await created.prepareServerTextIndex(assetNames);
    if (!serverReady) await created.addText(assetNames);
    return created;
  };
}

function rememberAssetMatch(cacheKey: string, bestMatch: string): void {
  bestMatchCache.set(cacheKey, bestMatch);
  if (bestMatchCache.size <= 128) return;
  const oldest = bestMatchCache.keys().next().value;
  if (oldest !== undefined) bestMatchCache.delete(oldest);
}

type AssetMatchContext = {
  state: ScriptRunState;
  assetNameSet: Set<string>;
  getProcesser: () => Promise<HypaProcesser>;
};

async function processAssetMatch(
  match: RegExpMatchArray,
  context: AssetMatchContext,
): Promise<void> {
  const type = match[1];
  const assetName = match[2];
  if (type === "emotion" || type === "source") return;
  const cacheKey = context.state.char.chaId + "::" + assetName;
  const cached = bestMatchCache.get(cacheKey);
  if (cached !== undefined) {
    context.state.data = context.state.data.replaceAll(
      match[0],
      `{{${type}::${cached}}}`,
    );
    return;
  }
  if (context.assetNameSet.has(assetName)) return;
  const searched = await (
    await context.getProcesser()
  ).similaritySearch(assetName, 1);
  const bestMatch = searched.at(0);
  if (!bestMatch) return;
  context.state.data = context.state.data.replaceAll(
    match[0],
    `{{${type}::${bestMatch}}}`,
  );
  rememberAssetMatch(cacheKey, bestMatch);
}

export type DynamicAssetStageInput = {
  char: ScriptCharacter;
  state: ScriptRunState;
  mode: ScriptMode;
  moduleRoom: ModuleRoom;
  moduleChat?: Pick<ChatFields, "modules" | "bindedPersona">;
  preloadedModuleAssets?: [string, string, string][];
  sql: ScriptStorage;
};

/**
 * Returns preloaded module assets when provided, otherwise reads them from
 * the active module chat.
 * 사전 로드된 모듈 에셋이 있으면 반환하고, 없으면 활성 모듈 채팅에서 읽는다.
 *
 * @param input - Dynamic asset stage input. 동적 에셋 단계 입력값.
 * @returns Module asset tuples. 모듈 에셋 튜플 목록.
 */
async function resolveStageModuleAssets(
  input: DynamicAssetStageInput,
): Promise<[string, string, string][]> {
  if (input.preloadedModuleAssets !== undefined) {
    return input.preloadedModuleAssets;
  }
  if (!input.moduleChat) return [];
  return getModuleAssets(input.moduleRoom, undefined, input.moduleChat);
}

export async function applyDynamicAssetStage(
  input: DynamicAssetStageInput,
): Promise<{ data: string; earlyReturn: boolean }> {
  const additionalAssets = readAdditionalAssets(input.char);
  if (!additionalAssets || !input.state.data.includes("{{")) {
    return { data: input.state.data, earlyReturn: false };
  }
  const dynamicSettings = await input.sql.setting.getMany([
    "dynamicAssets",
    "dynamicAssetsEditDisplay",
  ]);
  if (!dynamicSettings.dynamicAssets) {
    return { data: input.state.data, earlyReturn: false };
  }
  if (
    (!dynamicSettings.dynamicAssetsEditDisplay &&
      input.mode === "editdisplay") ||
    input.mode === "editinput" ||
    input.mode === "editprocess"
  ) {
    return { data: input.state.data, earlyReturn: true };
  }
  const assetNames = additionalAssets.map((v) => v[0]);
  const moduleAssets = await resolveStageModuleAssets(input);
  for (const asset of moduleAssets) assetNames.push(asset[0]);

  const context: AssetMatchContext = {
    state: input.state,
    assetNameSet: new Set(assetNames),
    getProcesser: createAssetProcesserLoader(assetNames, input.char.chaId),
  };
  const matches = input.state.data.matchAll(assetRegex);
  for (const match of matches) await processAssetMatch(match, context);
  return { data: input.state.data, earlyReturn: false };
}
