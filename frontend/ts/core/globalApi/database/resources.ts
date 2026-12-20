import type {
  character,
  groupChat,
} from "@risuai/protocol/domain/legacy/character.ts";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import { getBasename } from "../utils/misc";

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

export async function getUncleanables(
  db: ResourceSettings,
  uptype: "basename" | "pure" = "basename",
  options?: { chars: (character | groupChat)[] },
) {
  const chars: (character | groupChat)[] = [];
  const sourceCharacters = options?.chars ?? db.characters;
  if (sourceCharacters) {
    for (let cha of sourceCharacters) {
      if (cha?.coldstorage) {
        const { getColdStorageItem } = await import(
          "../../../process/coldstorage/coldstorage.svelte"
        );
        const coldData = await getColdStorageItem(cha.coldstorage!);
        if (coldData?.character && coldData.character.chaId === cha.chaId) {
          cha = coldData.character;
        }
      }
      chars.push(cha);
    }
  }

  let modules:
    | Array<{ assets?: [string, string, string][]; icon?: string }>
    | undefined = db.modules;
  if (!modules) {
    const { hasSqlStorage, getSqlStorage } = await import(
      "../../../storage/sql/sqlStorageFactory"
    );
    if (hasSqlStorage()) {
      const sql = await getSqlStorage();
      const loaded: Array<{
        assets?: [string, string, string][];
        icon?: string;
      }> = [];
      const PAGE_SIZE = 100;
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const page = await sql.module.list(
          { offset, limit: PAGE_SIZE },
          "assets",
          "icon",
        );
        for (const item of page) loaded.push(item);
        if (page.length < PAGE_SIZE) break;
      }
      modules = loaded;
    }
  }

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
    modules?: Array<{ assets?: [string, string, string][]; icon?: string }>;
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

  for (const cha of chars) {
    if (cha.image) addUncleanable(cha.image);

    if (cha.emotionImages) {
      for (const em of cha.emotionImages) addUncleanable(em[1]);
    }

    if (cha.type !== "group") {
      if (cha.additionalAssets) {
        for (const em of cha.additionalAssets) addUncleanable(em[1]);
      }

      if (cha.vits) {
        const keys = Object.keys(cha.vits.files);
        for (const key of keys) {
          const vit = cha.vits.files[key];
          addUncleanable(vit);
        }
      }
      if (cha.ccAssets) {
        for (const asset of cha.ccAssets) addUncleanable(asset.uri);
      }
    }
  }

  for (const module of options?.modules ?? db.modules ?? []) {
    const assets = module.assets;
    if (assets) for (const asset of assets) addUncleanable(asset[1]);

    if (module.icon) addUncleanable(module.icon);
  }

  if (db.personas) {
    db.personas.map((v) => {
      addUncleanable(v.icon);

      if (v.embeddedModule) {
        const assets = v.embeddedModule.assets;
        if (assets) for (const asset of assets) addUncleanable(asset[1]);

        if (v.embeddedModule.icon) addUncleanable(v.embeddedModule.icon);
      }
    });
  }

  if (db.characterOrder) {
    db.characterOrder.forEach((item) => {
      if (typeof item === "object" && "imgFile" in item) {
        addUncleanable(item.imgFile);
      }
    });
  }

  return Array.from(uncleanable);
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
    if (cha.image) cha.image = replaceData(cha.image);

    if (cha.emotionImages) {
      for (let i = 0; i < cha.emotionImages.length; i++) {
        cha.emotionImages[i][1] = replaceData(cha.emotionImages[i][1]);
      }
    }

    if (cha.type !== "group") {
      if (cha.additionalAssets) {
        for (let i = 0; i < cha.additionalAssets.length; i++) {
          cha.additionalAssets[i][1] = replaceData(cha.additionalAssets[i][1]);
        }
      }
    }
  }
  return db;
}
