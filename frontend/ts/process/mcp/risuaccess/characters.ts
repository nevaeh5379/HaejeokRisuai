import * as m from "src/paraglide/messages";
import { alertConfirm } from "src/ts/gui/alert";
import type {
  customscript,
  groupChat,
  loreBook,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type {
  CharacterFields,
  CharacterUpdate,
} from "@risuai/protocol/domain/character.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import {
  type MCPTool,
  MCPToolHandler,
  type RPCToolCallContent,
} from "../mcplib";
import { getCharacter } from "./utils";
import { CHARACTER_TOOLS } from "./characterTools";
import {
  parseArgsObject,
  readBooleanField,
  readNumberField,
  readObjectField,
  readStringArrayField,
  readStringField,
} from "./toolArgs";
import {
  characterAssetName,
  characterLorebookName,
  characterRegexScriptName,
  clampPagination,
  coerceStringArrayValue,
  coerceStringValue,
  getReadCharacterFieldKey,
  getWriteCharacterFieldKey,
} from "./characterHelpers";

type SetCharacterLorebookOptions = {
  content?: string;
  keys?: string[];
  newName?: string;
  alwaysActive?: boolean;
};

type SetCharacterRegexScriptOptions = {
  newName?: string;
  regexIn?: string;
  regexOut?: string;
  type?: string;
  flag?: string;
  ableFlag?: boolean;
};

type CharacterLookupResult =
  | { ok: true; char: CharacterFields }
  | { ok: false; content: RPCToolCallContent[] };

function characterNotFound(id: string): RPCToolCallContent[] {
  return [
    {
      type: "text",
      text: `Error: Character with ID ${id} not found.`,
    },
  ];
}

function groupChatError(): RPCToolCallContent[] {
  return [
    {
      type: "text",
      text: `Error: The id pointed to a group chat, not a character.`,
    },
  ];
}

type SetCharacterLorebookArgs =
  | [options: SetCharacterLorebookOptions]
  | [content?: string, keys?: string[], newName?: string, alwaysActive?: boolean];

type SetCharacterRegexScriptArgs =
  | [options: SetCharacterRegexScriptOptions]
  | [
      newName?: string,
      regexIn?: string,
      regexOut?: string,
      type?: string,
      flag?: string,
      ableFlag?: boolean,
    ];

function normalizeCharacterLorebookArgs(
  args: SetCharacterLorebookArgs,
): SetCharacterLorebookOptions {
  const [first, second, third, fourth] = args;
  if (first && typeof first === "object") return first;
  let keys: string[] | undefined;
  if (Array.isArray(second)) {
    keys = [];
    for (const item of second) {
      if (typeof item === "string") keys.push(item);
    }
  }
  return {
    content: typeof first === "string" ? first : undefined,
    keys: keys,
    newName: typeof third === "string" ? third : undefined,
    alwaysActive: typeof fourth === "boolean" ? fourth : undefined,
  };
}

function normalizeCharacterRegexScriptArgs(
  args: SetCharacterRegexScriptArgs,
): SetCharacterRegexScriptOptions {
  const [first, second, third, fourth, fifth, sixth] = args;
  if (first && typeof first === "object") return first;
  return {
    newName: typeof first === "string" ? first : undefined,
    regexIn: typeof second === "string" ? second : undefined,
    regexOut: typeof third === "string" ? third : undefined,
    type: typeof fourth === "string" ? fourth : undefined,
    flag: typeof fifth === "string" ? fifth : undefined,
    ableFlag: typeof sixth === "boolean" ? sixth : undefined,
  };
}

function getCustomScripts(char: CharacterFields): customscript[] {
  const value = objectProperty(char, "customscript");
  if (Array.isArray(value)) return char.customscript;
  char.customscript = [];
  return char.customscript;
}

function getTriggerScripts(
  char: CharacterFields,
): triggerscript[] | undefined {
  const value = objectProperty(char, "triggerscript");
  return Array.isArray(value) ? char.triggerscript : undefined;
}

function getFirstTriggerEffect(char: CharacterFields) {
  const trigger = getTriggerScripts(char)?.at(0);
  if (!trigger) return undefined;
  const effects = objectProperty(trigger, "effect");
  return Array.isArray(effects) ? trigger.effect.at(0) : undefined;
}

function buildCharacterPatch(data: JsonObject): CharacterUpdate {
  const patch: CharacterUpdate = {};
  for (const [field, value] of Object.entries(data)) {
    const key = getWriteCharacterFieldKey(field);
    switch (key) {
      case "name":
        patch.name = coerceStringValue(value);
        break;
      case "firstMessage":
        patch.firstMessage = coerceStringValue(value);
        break;
      case "desc":
        patch.desc = coerceStringValue(value);
        break;
      case "replaceGlobalNote":
        patch.replaceGlobalNote = coerceStringValue(value);
        break;
      case "alternateGreetings":
        patch.alternateGreetings = coerceStringArrayValue(value);
        break;
      case "backgroundHTML":
        patch.backgroundHTML = coerceStringValue(value);
        break;
      default:
        break;
    }
  }
  return patch;
}

function createCharacterLorebookEntry(
  name: string,
  options: SetCharacterLorebookOptions,
): loreBook {
  return {
    key: options.alwaysActive ? "" : options.keys?.join(",") || "",
    content: options.content || "",
    comment: options.newName || name,
    alwaysActive: options.alwaysActive || false,
    secondkey: "",
    selective: false,
    insertorder: 100,
    mode: "normal",
  };
}

function updateCharacterLorebookEntry(
  entry: loreBook,
  options: SetCharacterLorebookOptions,
): void {
  if (options.content !== undefined) entry.content = options.content;
  if (options.keys !== undefined) {
    entry.key = options.alwaysActive ? "" : options.keys.join(",");
  }
  if (options.newName !== undefined) entry.comment = options.newName;
  if (options.alwaysActive !== undefined) {
    entry.alwaysActive = options.alwaysActive;
    if (options.alwaysActive) entry.key = "";
  }
}

function createCharacterRegexScript(
  name: string,
  options: SetCharacterRegexScriptOptions,
): { comment: string; in: string; out: string; type: string; flag: string; ableFlag: boolean } {
  return {
    comment: options.newName || name,
    in: options.regexIn || "",
    out: options.regexOut || "",
    type: options.type || "editdisplay",
    flag: options.flag || "",
    ableFlag: options.ableFlag !== undefined ? options.ableFlag : true,
  };
}

function updateCharacterRegexScript(
  script: {
    comment: string;
    in: string;
    out: string;
    type: string;
    flag?: string;
    ableFlag?: boolean;
  },
  options: SetCharacterRegexScriptOptions,
): void {
  if (options.newName !== undefined) script.comment = options.newName;
  if (options.regexIn !== undefined) script.in = options.regexIn;
  if (options.regexOut !== undefined) script.out = options.regexOut;
  if (options.type !== undefined) script.type = options.type;
  if (options.flag !== undefined) script.flag = options.flag;
  if (options.ableFlag !== undefined) script.ableFlag = options.ableFlag;
}

export class CharacterHandler extends MCPToolHandler {
  private promptAccess(tool: string, action: string) {
    return alertConfirm(
      m.mcpAccessPrompt()
        .replace("{{tool}}", tool)
        .replace("{{action}}", action),
    );
  }

  getTools(): MCPTool[] {
    return [...CHARACTER_TOOLS];
  }

  private async checkAccess(
    tool: string,
    action: string,
  ): Promise<RPCToolCallContent[] | null> {
    if (await this.promptAccess(tool, action)) return null;
    return [{ type: "text", text: "Access denied by user." }];
  }

  private async getCharacterOrError(
    id: string,
  ): Promise<CharacterLookupResult> {
    const char: CharacterFields | groupChat | undefined = await getCharacter(id);
    if (!char) return { ok: false, content: characterNotFound(id) };
    if (char.type === "group") return { ok: false, content: groupChatError() };
    return { ok: true, char };
  }

  private getQueryToolHandlers(): Record<
    string,
    ((args: JsonObject) => Promise<RPCToolCallContent[]>) | undefined
  > {
    return {
      "risu-get-character-info": (args) =>
        this.getCharacterInfo(
          readStringField(args, "id") ?? "",
          readStringArrayField(args.fields) ?? [],
        ),
      "risu-list-character-lorebooks": (args) =>
        this.getCharacterLorebooks(
          readStringField(args, "id") ?? "",
          readNumberField(args, "count"),
          readNumberField(args, "offset"),
        ),
      "risu-get-character-lorebook": (args) =>
        this.getCharacterLorebook(
          readStringField(args, "id") ?? "",
          readStringArrayField(args.names) ?? [],
        ),
      "risu-get-character-regex-scripts": (args) =>
        this.getCharacterRegexScripts(readStringField(args, "id") ?? ""),
      "risu-get-character-additional-assets": (args) =>
        this.getCharacterAdditionalAssets(readStringField(args, "id") ?? ""),
      "risu-get-character-lua-script": (args) =>
        this.getCharacterLuaScript(readStringField(args, "id") ?? ""),
      "risu-list-characters": (args) =>
        this.listCharacters(
          readNumberField(args, "count"),
          readNumberField(args, "offset"),
        ),
    };
  }

  private getMutationToolHandlers(): Record<
    string,
    ((args: JsonObject) => Promise<RPCToolCallContent[]>) | undefined
  > {
    return {
      "risu-set-character-info": (args) =>
        this.setCharacterInfo(
          readStringField(args, "id") ?? "",
          readObjectField(args, "data") ?? {},
        ),
      "risu-set-character-lorebook": (args) =>
        this.setCharacterLorebook(
          readStringField(args, "id") ?? "",
          readStringField(args, "name") ?? "",
          {
            content: readStringField(args, "content"),
            keys: readStringArrayField(args.keys),
            newName: readStringField(args, "newName"),
            alwaysActive: readBooleanField(args, "alwaysActive"),
          },
        ),
      "risu-delete-character-lorebook": (args) =>
        this.deleteCharacterLorebook(
          readStringField(args, "id") ?? "",
          readStringField(args, "name") ?? "",
        ),
      "risu-set-character-regex-scripts": (args) =>
        this.setCharacterRegexScripts(
          readStringField(args, "id") ?? "",
          readStringField(args, "name") ?? "",
          {
            newName: readStringField(args, "newName"),
            regexIn: readStringField(args, "in"),
            regexOut: readStringField(args, "out"),
            type: readStringField(args, "type"),
            flag: readStringField(args, "flag"),
            ableFlag: readBooleanField(args, "ableFlag"),
          },
        ),
      "risu-delete-character-regex-scripts": (args) =>
        this.deleteCharacterRegexScripts(
          readStringField(args, "id") ?? "",
          readStringField(args, "name") ?? "",
        ),
      "risu-set-character-lua-script": (args) =>
        this.setCharacterLuaScript(
          readStringField(args, "id") ?? "",
          readStringField(args, "code") ?? "",
        ),
      "risu-delete-character-additional-assets": (args) =>
        this.deleteCharacterAdditionalAssets(
          readStringField(args, "id") ?? "",
          readStringField(args, "assetName") ?? "",
        ),
    };
  }

  async handle(
    toolName: string,
    args: unknown,
  ): Promise<RPCToolCallContent[] | null> {
    const handler =
      this.getQueryToolHandlers()[toolName] ??
      this.getMutationToolHandlers()[toolName];
    if (!handler) return null;
    return await handler(parseArgsObject(args));
  }

  async getCharacterInfo(
    id: string,
    fields: string[],
  ): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;
    const response: { [key: string]: JsonValue | undefined } = {};

    for (const field of fields) {
      const realField = getReadCharacterFieldKey(field);
      if (!realField) {
        return [
          {
            type: "text",
            text: `Error: Field ${field} does not exist on character ${char.chaId} or it isn't allowed to be accessed.`,
          },
        ];
      }
      response[field] = char[realField];
    }

    return [
      {
        type: "text",
        text: JSON.stringify(response),
      },
    ];
  }

  async getCharacterLorebooks(
    id: string,
    count: number = 100,
    offset: number = 0,
  ): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const page = clampPagination(count, offset);
    const lorebook = char.globalLore.slice(
      page.offset,
      page.offset + page.count,
    );
    const organized = lorebook.map((entry) => {
      return {
        alwaysActive: entry.alwaysActive,
        keys: entry.key,
        name: characterLorebookName(entry),
      };
    });

    return [
      {
        type: "text",
        text: JSON.stringify(organized),
      },
    ];
  }

  async getCharacterLorebook(
    id: string,
    entryNames: string[],
  ): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const entries = char.globalLore.filter((entry) =>
      entryNames.includes(characterLorebookName(entry)),
    );
    if (entries.length === 0) {
      return [
        {
          type: "text",
          text: `Error: Lorebook entries with names "${entryNames.join(", ")}" not found.`,
        },
      ];
    }

    const mapped = entries.map((entry) => ({
      alwaysActive: entry.alwaysActive,
      content: entry.content,
      keys: entry.key,
      name: characterLorebookName(entry),
    }));

    return [
      {
        type: "text",
        text: JSON.stringify(mapped),
      },
    ];
  }

  async setCharacterInfo(
    id: string,
    data: JsonObject,
  ): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const denied = await this.checkAccess(
      "risu-set-character-info",
      `modify character (${char.name}) information`,
    );
    if (denied) return denied;

    const invalidField = Object.keys(data).find(
      (field) => !getWriteCharacterFieldKey(field),
    );
    if (invalidField) {
      return [
        {
          type: "text",
          text: `Error: Field ${invalidField} does not exist on character ${char.chaId} or it isn't allowed to be modified.`,
        },
      ];
    }

    const patch = buildCharacterPatch(data);
    const sql = await getSqlStorage();
    await sql.character.update(char.chaId, patch);
    const updatedName = typeof patch.name === "string" ? patch.name : char.name;
    return [
      {
        type: "text",
        text: `Successfully updated character ${updatedName || char.chaId}`,
      },
    ];
  }

  async setCharacterLorebook(
    id: string,
    name: string,
    ...args: SetCharacterLorebookArgs
  ): Promise<RPCToolCallContent[]> {
    const options = normalizeCharacterLorebookArgs(args);
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const denied = await this.checkAccess(
      "risu-set-character-lorebook",
      `add/modify character (${char.name}) global lorebook (${name})`,
    );
    if (denied) return denied;

    const lorebook = char.globalLore;
    const entryIndex = lorebook.findIndex(
      (entry) => characterLorebookName(entry) === name,
    );
    if (entryIndex === -1) {
      lorebook.push(createCharacterLorebookEntry(name, options));
      const sql = await getSqlStorage();
      await sql.character.update(char.chaId, { globalLore: lorebook });
      const addedName = options.newName || name;
      return [
        {
          type: "text",
          text: `Successfully added lorebook entry "${addedName}" to character ${char.name || char.chaId}`,
        },
      ];
    }

    updateCharacterLorebookEntry(lorebook[entryIndex], options);
    const sql = await getSqlStorage();
    await sql.character.update(char.chaId, { globalLore: lorebook });
    return [
      {
        type: "text",
        text: `Successfully updated lorebook entry "${name}" for character ${char.name || char.chaId}`,
      },
    ];
  }

  async deleteCharacterLorebook(
    id: string,
    name: string,
  ): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const denied = await this.checkAccess(
      "risu-delete-character-lorebook",
      `delete character (${char.name}) global lorebook (${name})`,
    );
    if (denied) return denied;

    const entryIndex = char.globalLore.findIndex(
      (entry) => characterLorebookName(entry) === name,
    );
    if (entryIndex === -1) {
      return [
        {
          type: "text",
          text: `Error: Lorebook entry with name "${name}" not found.`,
        },
      ];
    }

    char.globalLore.splice(entryIndex, 1);
    const sql = await getSqlStorage();
    await sql.character.update(char.chaId, { globalLore: char.globalLore });
    return [
      {
        type: "text",
        text: `Successfully deleted lorebook entry "${name}" from character ${char.name || char.chaId}`,
      },
    ];
  }

  async getCharacterRegexScripts(id: string): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const organized = getCustomScripts(char).map((script) => {
      return {
        comment: characterRegexScriptName(script),
        in: script.in,
        out: script.out,
        type: script.type,
        flag: script.flag,
        ableFlag: script.ableFlag,
      };
    });

    return [
      {
        type: "text",
        text: JSON.stringify(organized),
      },
    ];
  }

  async setCharacterRegexScripts(
    id: string,
    name: string,
    ...args: SetCharacterRegexScriptArgs
  ): Promise<RPCToolCallContent[]> {
    const options = normalizeCharacterRegexScriptArgs(args);
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const denied = await this.checkAccess(
      "risu-set-character-regex-scripts",
      `add/modify character (${char.name}) regex script (${name})`,
    );
    if (denied) return denied;

    const scripts = getCustomScripts(char);
    const scriptIndex = scripts.findIndex(
      (script) => characterRegexScriptName(script) === name,
    );
    if (scriptIndex === -1) {
      scripts.push(createCharacterRegexScript(name, options));
      const sql = await getSqlStorage();
      await sql.character.update(char.chaId, { customscript: scripts });
      const addedName = options.newName || name;
      return [
        {
          type: "text",
          text: `Successfully added regex script "${addedName}" to character ${char.name || char.chaId}`,
        },
      ];
    }

    const script = scripts[scriptIndex];
    updateCharacterRegexScript(script, options);

    const sql = await getSqlStorage();
    await sql.character.update(char.chaId, { customscript: scripts });
    return [
      {
        type: "text",
        text: `Successfully updated regex script "${name}" for character ${char.name || char.chaId}`,
      },
    ];
  }

  async deleteCharacterRegexScripts(
    id: string,
    name: string,
  ): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const denied = await this.checkAccess(
      "risu-delete-character-regex-scripts",
      `delete character (${char.name}) regex script (${name})`,
    );
    if (denied) return denied;

    const scripts = getCustomScripts(char);
    const scriptIndex = scripts.findIndex(
      (script) => characterRegexScriptName(script) === name,
    );
    if (scriptIndex === -1) {
      return [
        {
          type: "text",
          text: `Error: Regex script with name "${name}" not found.`,
        },
      ];
    }

    scripts.splice(scriptIndex, 1);
    const sql = await getSqlStorage();
    await sql.character.update(char.chaId, { customscript: scripts });
    return [
      {
        type: "text",
        text: `Successfully deleted regex script "${name}" from character ${char.name || char.chaId}`,
      },
    ];
  }

  async getCharacterAdditionalAssets(
    id: string,
  ): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const assets = (char.additionalAssets || []).map((asset) => ({
      name: characterAssetName(asset),
      path: asset[1],
      ext: asset[2],
    }));

    return [
      {
        type: "text",
        text: JSON.stringify(assets),
      },
    ];
  }

  async deleteCharacterAdditionalAssets(
    id: string,
    assetName: string,
  ): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const denied = await this.checkAccess(
      "risu-delete-character-additional-assets",
      `delete character (${char.name}) additional asset (${assetName})`,
    );
    if (denied) return denied;

    const assets = char.additionalAssets ?? [];
    const assetIndex = assets.findIndex(
      (asset) => characterAssetName(asset) === assetName,
    );
    if (assetIndex === -1) {
      return [
        {
          type: "text",
          text: `Error: Additional asset with name "${assetName}" not found.`,
        },
      ];
    }

    assets.splice(assetIndex, 1);
    const sql = await getSqlStorage();
    await sql.character.update(char.chaId, { additionalAssets: assets });
    return [
      {
        type: "text",
        text: `Successfully deleted additional asset "${assetName}" from character ${char.name || char.chaId}`,
      },
    ];
  }

  async getCharacterLuaScript(id: string): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const firstEffect = getFirstTriggerEffect(char);
    if (
      firstEffect?.type === "triggerlua" &&
      firstEffect.code.trim().length > 0
    ) {
      return [
        {
          type: "text",
          text: firstEffect.code,
        },
      ];
    }

    return [
      {
        type: "text",
        text: "Error: This character does not contain a Lua trigger as the first trigger.",
      },
    ];
  }

  async setCharacterLuaScript(
    id: string,
    code: string,
  ): Promise<RPCToolCallContent[]> {
    const result = await this.getCharacterOrError(id);
    if (!result.ok) return result.content;
    const char = result.char;

    const denied = await this.checkAccess(
      "risu-set-character-lua-script",
      `modify character (${char.name}) lua script`,
    );
    if (denied) return denied;

    const firstEffect = getFirstTriggerEffect(char);
    if (firstEffect?.type === "triggerlua") {
      firstEffect.code = code;
      const sql = await getSqlStorage();
      await sql.character.update(char.chaId, {
        triggerscript: getTriggerScripts(char),
      });
      return [
        {
          type: "text",
          text: `Successfully updated Lua script for character ${char.name || char.chaId}`,
        },
      ];
    }

    return [
      {
        type: "text",
        text: "Error: User must first change the first trigger type to Lua manually.",
      },
    ];
  }

  async listCharacters(
    count: number = 100,
    offset: number = 0,
  ): Promise<RPCToolCallContent[]> {
    const page = clampPagination(count, offset);
    const sql = await getSqlStorage();
    const characters = (
      await sql.character.list({ offset: page.offset, limit: page.count })
    ).map((char) => ({
      id: char.chaId,
      name: char.name || "Unnamed",
      type: char.type,
    }));

    return [
      {
        type: "text",
        text: JSON.stringify(characters),
      },
    ];
  }
}
