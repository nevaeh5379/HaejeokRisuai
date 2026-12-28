import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type {
  customscript,
  groupChat,
  loreBook,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { DBCache } from "../storage/sql/dbCache";
import { onStorageChanged } from "../storage/sql/storageEvents.svelte";

export const CHARACTER_PARSE_FIELD_KEYS = [
  "type",
  "chaId",
  "name",
  "image",
  "largePortrait",
  "firstMessage",
  "alternateGreetings",
  "desc",
  "backgroundHTML",
  "globalLore",
  "lowLevelAccess",
  "customscript",
  "triggerscript",
  "modules",
  "additionalAssets",
  "virtualscript",
  "emotionImages",
  "hideChatIcon",
  "replaceGlobalNote",
  "defaultVariables",
  "newGenData",
  "nickname",
  "exampleMessage",
  "personality",
  "scenario",
  "prebuiltAssetCommand",
  "prebuiltAssetExclude",
] as const satisfies readonly (keyof CharacterFields)[];

export type CharacterParseFieldKey =
  (typeof CHARACTER_PARSE_FIELD_KEYS)[number];
export type CharacterParseFields = Pick<
  CharacterFields,
  CharacterParseFieldKey
>;
export type CharacterRuntimeFields =
  | CharacterFields
  | character
  | groupChat
  | CharacterParseFields;

const CHARACTER_PARSE_FIELD_KEY_SET = new Set<string>(CHARACTER_PARSE_FIELD_KEYS);

const characterParseCache = new DBCache<CharacterParseFields | null>({
  maxEntries: 8,
});

onStorageChanged("character", (changedKey) => {
  if (changedKey && !CHARACTER_PARSE_FIELD_KEY_SET.has(changedKey)) return;
  characterParseCache.invalidatePrefix("character:");
});

/**
 * Projects a full character record into the fields required for parsing and scripts.
 * 전체 캐릭터 레코드에서 파싱과 스크립트에 필요한 필드만 추출함.
 *
 * @param source - Full character fields. 전체 캐릭터 필드.
 * @returns Projected parse character fields. 파싱용으로 추출된 캐릭터 필드.
 */
export function projectCharacterParseFields(
  source: CharacterFields,
): CharacterParseFields {
  return {
    type: source.type,
    chaId: source.chaId,
    name: source.name,
    image: source.image,
    largePortrait: source.largePortrait,
    firstMessage: source.firstMessage,
    alternateGreetings: source.alternateGreetings,
    desc: source.desc,
    backgroundHTML: source.backgroundHTML,
    globalLore: source.globalLore,
    lowLevelAccess: source.lowLevelAccess,
    customscript: source.customscript,
    triggerscript: source.triggerscript,
    modules: source.modules,
    additionalAssets: source.additionalAssets,
    virtualscript: source.virtualscript,
    emotionImages: source.emotionImages,
    hideChatIcon: source.hideChatIcon,
    replaceGlobalNote: source.replaceGlobalNote,
    defaultVariables: source.defaultVariables,
    newGenData: source.newGenData,
    nickname: source.nickname,
    exampleMessage: source.exampleMessage,
    personality: source.personality,
    scenario: source.scenario,
    prebuiltAssetCommand: source.prebuiltAssetCommand,
    prebuiltAssetExclude: source.prebuiltAssetExclude,
  };
}

/**
 * Reads the parse projection for a character through the shared read cache.
 * 공유 읽기 캐시를 통해 캐릭터의 파싱용 투영 필드를 읽음.
 *
 * @param chaId - Character identifier. 캐릭터 식별자.
 * @param storage - Optional SQL storage. 선택적 SQL 저장소.
 * @returns Projected fields, or null when the character is missing. 추출된 필드이며 캐릭터가 없으면 null.
 */
export async function readCharacterParseFields(
  chaId: string,
  storage?: ISqlStorage,
): Promise<CharacterParseFields | null> {
  return characterParseCache.get(chaId, {
    tags: [`character:${chaId}`],
    shouldCache: (value) => value !== null,
    load: async () => {
      const sql = storage ?? (await getSqlStorage());
      try {
        const fields = await sql.character.read(
          chaId,
          ...CHARACTER_PARSE_FIELD_KEYS,
        );
        return {
          type: fields.type,
          chaId: fields.chaId,
          name: fields.name,
          image: fields.image,
          largePortrait: fields.largePortrait,
          firstMessage: fields.firstMessage,
          alternateGreetings: fields.alternateGreetings,
          desc: fields.desc,
          backgroundHTML: fields.backgroundHTML,
          globalLore: fields.globalLore,
          lowLevelAccess: fields.lowLevelAccess,
          customscript: fields.customscript,
          triggerscript: fields.triggerscript,
          modules: fields.modules,
          additionalAssets: fields.additionalAssets,
          virtualscript: fields.virtualscript,
          emotionImages: fields.emotionImages,
          hideChatIcon: fields.hideChatIcon,
          replaceGlobalNote: fields.replaceGlobalNote,
          defaultVariables: fields.defaultVariables,
          newGenData: fields.newGenData,
          nickname: fields.nickname,
          exampleMessage: fields.exampleMessage,
          personality: fields.personality,
          scenario: fields.scenario,
          prebuiltAssetCommand: fields.prebuiltAssetCommand,
          prebuiltAssetExclude: fields.prebuiltAssetExclude,
        };
      } catch {
        return null;
      }
    },
  });
}

/**
 * Clears the cached character parse projections.
 * 캐시된 캐릭터 파싱 투영 값을 비움.
 */
export function clearCharacterParseFieldsCache(): void {
  characterParseCache.clear();
}

/**
 * Creates empty parse fields for translation fallback paths.
 * 번역 대체 경로용 빈 파싱 필드를 생성함.
 *
 * @returns Empty parse projection. 비어 있는 파싱 투영 값.
 */
export function createEmptyCharacterParseFields(): CharacterParseFields {
  const scripts: customscript[] = [];
  const triggers: triggerscript[] = [];
  const lore: loreBook[] = [];
  return {
    type: "character",
    chaId: "simple",
    name: "",
    image: "",
    largePortrait: false,
    firstMessage: "",
    alternateGreetings: [],
    desc: "",
    backgroundHTML: "",
    globalLore: lore,
    lowLevelAccess: false,
    customscript: scripts,
    triggerscript: triggers,
    modules: [],
    additionalAssets: [],
    virtualscript: "",
    emotionImages: [],
    hideChatIcon: false,
    replaceGlobalNote: "",
    defaultVariables: "",
    newGenData: undefined,
    nickname: undefined,
    exampleMessage: "",
    personality: "",
    scenario: "",
    prebuiltAssetCommand: false,
    prebuiltAssetExclude: [],
  };
}
