import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import type { JsonRecord } from "@risuai/protocol/json.ts";
import { SvelteMap } from "svelte/reactivity";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

import type { BackupAssetScope } from "@risuai/backup-core/assetScope";

export type { BackupAssetScope };

export interface DomainAssetInfo {
  category: string;
  name: string;
}

export type DatabaseDraft = Partial<Database>;

export interface DomainHandler<T = unknown> {
  readonly key: CoreDomainKey;
  collectAssets(
    data: T,
    scope: BackupAssetScope,
    addAsset: (key: string | undefined, category: string, name: string) => void,
    db: Database,
  ): void;
  ensureDomain(db: DatabaseDraft): void;
}

type AssetAdder = (
  key: string | undefined,
  category: string,
  name: string,
) => void;

type CharacterAssetItem = {
  name?: string | null;
  image?: string | null;
  type?: string | null;
  emotionImages?: Array<[string, string] | null | undefined> | null;
  additionalAssets?: Array<[string, string, string] | null | undefined> | null;
  vits?: {
    files?: { [key: string]: string | null | undefined } | null;
  } | null;
  ccAssets?: Array<
    { uri?: string | null; name: string } | null | undefined
  > | null;
};

type CharacterAssetList =
  | Array<CharacterAssetItem | null | undefined>
  | null
  | undefined;

type ModuleAssetItem = {
  name?: string | null;
  icon?: string | null;
  assets?: Array<[string, string, string] | null | undefined> | null;
};

type ModuleAssetList =
  | Array<ModuleAssetItem | null | undefined>
  | null
  | undefined;

type PersonaAssetItem = {
  name?: string | null;
  icon?: string | null;
};

type PersonaAssetList =
  | Array<PersonaAssetItem | null | undefined>
  | null
  | undefined;

type PresetAssetItem = {
  name?: string | null;
  image?: string | null;
};

type PresetAssetList =
  | Array<PresetAssetItem | null | undefined>
  | null
  | undefined;

function collectCharacterEmotionAssets(
  char: CharacterAssetItem,
  charName: string,
  addAsset: AssetAdder,
): void {
  for (const emotion of char.emotionImages ?? []) {
    if (emotion && emotion[1]) addAsset(emotion[1], charName, emotion[0]);
  }
}

function collectCharacterAdditionalAssets(
  char: CharacterAssetItem,
  charName: string,
  addAsset: AssetAdder,
): void {
  for (const asset of char.additionalAssets ?? []) {
    if (asset && asset[1]) addAsset(asset[1], charName, asset[0]);
  }
}

function collectCharacterVitsAssets(
  char: CharacterAssetItem,
  charName: string,
  addAsset: AssetAdder,
): void {
  for (const [name, key] of Object.entries(char.vits?.files ?? {})) {
    if (typeof key === "string" && key.length > 0) {
      addAsset(key, charName, name);
    }
  }
}

function collectCharacterCcAssets(
  char: CharacterAssetItem,
  charName: string,
  addAsset: AssetAdder,
): void {
  for (const asset of char.ccAssets ?? []) {
    if (asset?.uri) addAsset(asset.uri, charName, asset.name);
  }
}

function collectCharacterExtraAssets(
  char: CharacterAssetItem,
  charName: string,
  addAsset: AssetAdder,
): void {
  collectCharacterEmotionAssets(char, charName, addAsset);
  if (char.type === "group") return;
  collectCharacterAdditionalAssets(char, charName, addAsset);
  collectCharacterVitsAssets(char, charName, addAsset);
  collectCharacterCcAssets(char, charName, addAsset);
}

export const CharacterDomainHandler: DomainHandler<CharacterAssetList> = {
  key: "characters",
  collectAssets(characters, scope, addAsset) {
    if (!Array.isArray(characters)) return;
    for (const char of characters) {
      if (!char) continue;
      const charName =
        typeof char.name === "string" ? char.name : "Unknown Character";
      addAsset(
        char.image ?? undefined,
        charName,
        scope === "essential" ? "Profile Image" : "Main Image",
      );
      if (scope === "essential") continue;
      collectCharacterExtraAssets(char, charName, addAsset);
    }
  },
  ensureDomain(db) {
    db.characters ??= [];
  },
};

export const PersonaDomainHandler: DomainHandler<PersonaAssetList> = {
  key: "personas",
  collectAssets(personas, scope, addAsset) {
    void scope;
    if (!Array.isArray(personas)) return;
    for (const persona of personas) {
      if (persona?.icon) {
        addAsset(persona.icon, "Persona", `${persona.name ?? ""} Icon`);
      }
    }
  },
  ensureDomain(db) {
    if (!Array.isArray(db.personas) || db.personas.length === 0) {
      db.personas = [
        {
          name: db.username || "User",
          icon: db.userIcon || "",
          personaPrompt: db.personaPrompt || "",
          note: db.userNote || "",
          largePortrait: false,
        },
      ];
      db.selectedPersona = 0;
    }
  },
};

function collectModuleAssetEntries(
  mod: ModuleAssetItem,
  modName: string,
  addAsset: AssetAdder,
): void {
  for (const asset of mod.assets ?? []) {
    if (asset && asset[1]) {
      addAsset(asset[1], "Module", `${modName} - ${asset[0] || "Asset"}`);
    }
  }
}

export const ModuleDomainHandler: DomainHandler<ModuleAssetList> = {
  key: "modules",
  collectAssets(modules, scope, addAsset) {
    if (!Array.isArray(modules)) return;
    for (const mod of modules) {
      if (!mod) continue;
      const modName = typeof mod.name === "string" ? mod.name : "Unknown Module";
      addAsset(mod.icon ?? undefined, "Module", `${modName} Icon`);
      if (scope !== "essential") {
        collectModuleAssetEntries(mod, modName, addAsset);
      }
    }
  },
  ensureDomain(db) {
    if (!Array.isArray(db.modules) || db.modules.length === 0) {
      db.modules ??= [];
    }
  },
};

export const PresetDomainHandler: DomainHandler<PresetAssetList> = {
  key: "botPresets",
  collectAssets(presets, scope, addAsset) {
    if (scope !== "essential") return;
    if (!Array.isArray(presets)) return;
    for (const preset of presets) {
      if (preset?.image) {
        addAsset(preset.image, "Preset", `${preset.name ?? ""} Preset Image`);
      }
    }
  },
  ensureDomain(db) {
    if (!Array.isArray(db.botPresets) || db.botPresets.length === 0) {
      db.botPresets ??= [];
      db.botPresetsId ??= 0;
    }
  },
};

export const PluginStorageDomainHandler: DomainHandler<JsonRecord> = {
  key: "pluginCustomStorage",
  collectAssets() {
    // Plugin custom storage does not reference core managed asset files directly
  },
  ensureDomain(db) {
    db.pluginCustomStorage ??= {};
  },
};

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readObjectProperty(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  return objectProperty(value, key);
}

function collectFolderImageAssets(
  order: unknown,
  addAsset: AssetAdder,
): void {
  if (!Array.isArray(order)) return;
  for (const item of order) {
    if (typeof item === "string" || !item || typeof item !== "object") continue;
    const rawName = readObjectProperty(item, "name");
    const name = typeof rawName === "string" ? rawName : "";
    addAsset(
      readOptionalString(readObjectProperty(item, "img")),
      "Folder",
      `${name} Folder Image`,
    );
    addAsset(
      readOptionalString(readObjectProperty(item, "imgFile")),
      "Folder",
      `${name} Folder Image File`,
    );
  }
}

export const SettingsDomainHandler: DomainHandler<Partial<Database>> = {
  key: "settings",
  collectAssets(_settings, scope, addAsset, db) {
    void _settings;
    addAsset(db.userIcon, "User Settings", "User Icon");
    addAsset(db.customBackground, "User Settings", "Custom Background");

    if (scope !== "essential") return;
    const order = objectProperty(db, "characterOrder");
    collectFolderImageAssets(order, addAsset);
  },
  ensureDomain(db) {
    db.botPresets ??= [];
    db.botPresetsId ??= 0;
  },
};

/**
 * Core domain keys of the legacy aggregate database shape.
 * Adding a domain key without registering its handler will cause a compile error.
 */
export type CoreDomainKey =
  | "characters"
  | "personas"
  | "modules"
  | "botPresets"
  | "pluginCustomStorage"
  | "settings";

export const DOMAIN_REGISTRY: Record<CoreDomainKey, DomainHandler<unknown>> = {
  characters: CharacterDomainHandler,
  personas: PersonaDomainHandler,
  modules: ModuleDomainHandler,
  botPresets: PresetDomainHandler,
  pluginCustomStorage: PluginStorageDomainHandler,
  settings: SettingsDomainHandler,
};

export function ensureAllDomains(db: DatabaseDraft): DatabaseDraft {
  for (const handler of Object.values(DOMAIN_REGISTRY)) {
    handler.ensureDomain(db);
  }

  return db;
}

/**
 * Collects all backup assets across all registered domain handlers.
 */
export function collectAllDomainAssets(
  db: Database,
  scope: BackupAssetScope,
): Map<string, { charName: string; assetName: string }> {
  const assets = new SvelteMap<string, { charName: string; assetName: string }>();

  const addAsset = (
    key: string | undefined,
    category: string,
    name: string,
  ) => {
    if (key && typeof key === "string" && key.length > 0) {
      assets.set(key, { charName: category, assetName: name });
    }
  };

  CharacterDomainHandler.collectAssets(db.characters, scope, addAsset, db);
  PersonaDomainHandler.collectAssets(db.personas, scope, addAsset, db);
  ModuleDomainHandler.collectAssets(db.modules, scope, addAsset, db);
  PresetDomainHandler.collectAssets(db.botPresets, scope, addAsset, db);
  PluginStorageDomainHandler.collectAssets(
    db.pluginCustomStorage,
    scope,
    addAsset,
    db,
  );
  SettingsDomainHandler.collectAssets(db, scope, addAsset, db);

  return assets;
}
