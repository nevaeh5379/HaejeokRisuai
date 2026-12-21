import type {
  character,
  groupChat,
} from "@risuai/protocol/domain/legacy/character.ts";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import { z } from "zod";
import { getBasename } from "../utils/misc";
import { parseJsonObject } from "../../../../../shared/protocol/jsonValue.ts";
import {
  legacyCharacterSchema,
  legacyGroupChatSchema,
} from "../../../storage/database/legacyEntitySchemas";

type ResourceSettings = Partial<
  Pick<
    Database,
    | "customBackground"
    | "userIcon"
    | "characters"
    | "modules"
    | "personas"
    | "characterOrder"
  >
>;

type ModuleResourceRecord = {
  assets?: [string, string, string][];
  icon?: string;
};

const coldCharacterSchema = z.union([
  legacyCharacterSchema,
  legacyGroupChatSchema,
]);

/**
 * Resolves a character whose payload lives in cold storage, replacing it
 * with the stored copy only when the ids match.
 * 페이로드가 콜드 스토리지에 있는 캐릭터를 해석하며, id가 일치하는
 * 경우에만 저장된 사본으로 교체합니다.
 */
async function resolveColdCharacter(
  cha: character | groupChat,
): Promise<character | groupChat> {
  const coldKey = cha.coldstorage;
  if (!coldKey) return cha;

  const { getColdStorageItem } = await import(
    "../../../process/coldstorage/coldstorage.svelte"
  );
  const coldData: unknown = await getColdStorageItem(coldKey);
  const cold = parseJsonObject(coldData);
  const coldCharacter = cold?.character;
  if (coldCharacter === undefined) return cha;

  const parsedChar = coldCharacterSchema.safeParse(coldCharacter);
  if (!parsedChar.success) return cha;
  if (parsedChar.data.chaId !== cha.chaId) return cha;
  return parsedChar.data;
}

/**
 * Builds the effective character list, resolving cold-storage payloads.
 * 콜드 스토리지 페이로드를 해석하여 유효한 캐릭터 목록을 작성합니다.
 */
async function resolveChars(
  source: (character | groupChat)[] | undefined,
): Promise<(character | groupChat)[]> {
  const chars: (character | groupChat)[] = [];
  if (!source) return chars;
  for (const cha of source) {
    chars.push(await resolveColdCharacter(cha));
  }
  return chars;
}

/**
 * Loads module resource records from SQL storage when the caller did not
 * supply them and SQL storage is active.
 * 호출자가 제공하지 않고 SQL 저장소가 활성인 경우 SQL 저장소에서 모듈
 * 리포트 레코드를 로드합니다.
 */
async function resolveModules(
  provided: ModuleResourceRecord[] | undefined,
): Promise<ModuleResourceRecord[] | undefined> {
  if (provided) return provided;
  const { hasSqlStorage, getSqlStorage } = await import(
    "../../../storage/sql/sqlStorageFactory"
  );
  if (!hasSqlStorage()) return undefined;
  const sql = await getSqlStorage();
  const modules: ModuleResourceRecord[] = [];
  const PAGE_SIZE = 100;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await sql.module.list(
      { offset, limit: PAGE_SIZE },
      "assets",
      "icon",
    );
    for (const item of page) modules.push(item);
    if (page.length < PAGE_SIZE) break;
  }
  return modules;
}

export async function getUncleanables(
  db: ResourceSettings,
  uptype: "basename" | "pure" = "basename",
  options?: { chars: (character | groupChat)[] },
) {
  const chars = await resolveChars(options?.chars ?? db.characters);
  const modules = await resolveModules(db.modules);
  return getUncleanablesSync(db, uptype, { chars, modules });
}

/**
 * Retrieves uncleanable resources from the database.
 *
 * @param {Database} db - The database to retrieve uncleanable resources from.
 * @param {'basename'|'pure'} [uptype='basename'] - The type of uncleanable resources to retrieve.
 * @returns {Promise<string[]>} - An array of uncleanable resources.
 */
export function getUncleanablesSync(
  db: ResourceSettings,
  uptype: "basename" | "pure" = "basename",
  options?: {
    chars: (character | groupChat)[];
    modules?: ModuleResourceRecord[];
  },
) {
  const uncleanable = new Set<string>();

  /**
   * Adds a resource to the uncleanable list if it is not already included.
   *
   * @param {string} data - The resource to add.
   */
  function addUncleanable(data: string | undefined) {
    if (!data) return;

    if (data === "") return;

    const bn = uptype === "basename" ? getBasename(data) : data;
    uncleanable.add(bn);
  }

  addUncleanable(db.customBackground);
  addUncleanable(db.userIcon);
  const chars = options?.chars ?? db.characters ?? [];

  for (const cha of chars) addCharacterResources(cha, addUncleanable);

  const modules = options?.modules ?? db.modules ?? [];
  for (const module of modules) addModuleResources(module, addUncleanable);

  collectPersonaAndOrderResources(db, addUncleanable);

  return Array.from(uncleanable);
}

/**
 * Adds every asset referenced by a single character to the uncleanable
 * collector.
 * 하나의 캐릭터가 참조하는 모든 에셋을 uncleanable 수집기에 추가합니다.
 */
function addCharacterResources(
  cha: character | groupChat,
  add: (data: string | undefined) => void,
): void {
  if (cha.image) add(cha.image);

  for (const em of cha.emotionImages) add(em[1]);

  if (cha.type === "group") return;

  if (cha.additionalAssets) {
    for (const em of cha.additionalAssets) add(em[1]);
  }

  if (cha.vits) {
    for (const key of Object.keys(cha.vits.files)) {
      add(cha.vits.files[key]);
    }
  }
  if (cha.ccAssets) {
    for (const asset of cha.ccAssets) add(asset.uri);
  }
}

/**
 * Adds every asset referenced by a single module record to the uncleanable
 * collector.
 * 하나의 모듈 레코드가 참조하는 모든 에셋을 uncleanable 수집기에
 * 추가합니다.
 */
function addModuleResources(
  module: ModuleResourceRecord,
  add: (data: string | undefined) => void,
): void {
  const assets = module.assets;
  if (assets) for (const asset of assets) add(asset[1]);

  if (module.icon) add(module.icon);
}

/**
 * Adds a persona icon and its embedded module assets to the uncleanable
 * collector.
 * 페르소나 아이콘과 그 포함 모듈 에셋을 uncleanable 수집기에 추가합니다.
 */
function addPersonaResources(
  persona: NonNullable<ResourceSettings["personas"]>[number],
  add: (data: string | undefined) => void,
): void {
  add(persona.icon);

  const embedded = persona.embeddedModule;
  if (!embedded) return;

  const assets = embedded.assets;
  if (assets) for (const asset of assets) add(asset[1]);

  if (embedded.icon) add(embedded.icon);
}

/**
 * Adds persona icons and embedded module assets, plus folder entries from
 * the character order, to the uncleanable collector.
 * 페르소나 아이콘과 포함 모듈 에셋 및 캐릭터 순서의 폴더 항목을
 * uncleanable 수집기에 추가합니다.
 */
function collectPersonaAndOrderResources(
  db: ResourceSettings,
  add: (data: string | undefined) => void,
): void {
  for (const persona of db.personas ?? []) {
    addPersonaResources(persona, add);
  }

  for (const item of db.characterOrder ?? []) {
    if (typeof item === "object" && "imgFile" in item) {
      add(item.imgFile);
    }
  }
}

/**
 * Replaces database resources with the provided replacer object.
 *
 * @param {Database} db - The database object containing resources to be replaced.
 * @param {{[key: string]: string}} replacer - An object mapping original resource keys to their replacements.
 * @returns {Database} - The updated database object with replaced resources.
 */
export function replaceDbResources(
  db: Database,
  replacer: { [key: string]: string },
): Database {
  /**
   * Replaces a given data string with its corresponding value from the replacer object.
   *
   * @param {string} data - The data string to be replaced.
   * @returns {string} - The replaced data string or the original data if no replacement is found.
   */
  function replaceData(data: string): string {
    if (!data) return data;

    return replacer[data] ?? data;
  }

  db.customBackground = replaceData(db.customBackground);
  db.userIcon = replaceData(db.userIcon);

  for (const cha of db.characters) {
    replaceCharacterResources(cha, replaceData);
  }
  return db;
}

/**
 * Replaces every resource path referenced by a single character in place.
 * 하나의 캐릭터가 참조하는 모든 에셋 경로를 제자리에서 교체합니다.
 */
function replaceCharacterResources(
  cha: character | groupChat,
  replaceData: (data: string) => string,
): void {
  if (cha.image) cha.image = replaceData(cha.image);

  for (let i = 0; i < cha.emotionImages.length; i++) {
    cha.emotionImages[i][1] = replaceData(cha.emotionImages[i][1]);
  }

  if (cha.type === "group") return;

  if (cha.additionalAssets) {
    for (let i = 0; i < cha.additionalAssets.length; i++) {
      cha.additionalAssets[i][1] = replaceData(cha.additionalAssets[i][1]);
    }
  }
}
