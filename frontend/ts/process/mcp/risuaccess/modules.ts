import * as m from "src/paraglide/messages";
import { alertConfirm } from "src/ts/gui/alert";

import {
  type MCPTool,
  MCPToolHandler,
  type RPCToolCallContent,
} from "../mcplib";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ModuleUpdate } from "@risuai/protocol/domain/module.ts";
import { pickHashRand } from "src/ts/util/util";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import {
  type loreBook,
  type customscript,
} from "@risuai/protocol/domain/database.ts";
import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
import { MODULE_TOOLS } from "./moduleTools";
import {
  parseArgsObject,
  readBooleanField,
  readNumberField,
  readObjectField,
  readStringArrayField,
  readStringField,
} from "./toolArgs";

const moduleNotFound = (id: string): RPCToolCallContent[] => [
  {
    type: "text",
    text: `Error: Module with ID ${id} not found.`,
  },
];

const CATALOG_KEYS = [
  "name",
  "description",
  "namespace",
  "folderId",
  "hideIcon",
  "icon",
  "mcp",
  "subModel",
  "lowLevelAccess",
  "subModelRequestRules",
] as const;

const MODULE_INFO_ALLOWED_FIELDS = new Set([
  "name",
  "description",
  "id",
  "enabled",
  "lowLevelAccess",
  "backgroundEmbedding",
  "customModuleToggle",
]);

type ModuleInfoOutput = {
  [key: string]: string | boolean | undefined;
};

type SetModuleLorebookOptions = {
  content?: string;
  keys?: string[];
  newName?: string;
  alwaysActive?: boolean;
};

type SetModuleRegexScriptOptions = {
  newName?: string;
  regexIn?: string;
  regexOut?: string;
  type?: string;
  flag?: string;
  ableFlag?: boolean;
};

type SetModuleLorebookArgs =
  | [options: SetModuleLorebookOptions]
  | [content?: string, keys?: string[], newName?: string, alwaysActive?: boolean];

type SetModuleRegexScriptArgs =
  | [options: SetModuleRegexScriptOptions]
  | [
      newName?: string,
      regexIn?: string,
      regexOut?: string,
      type?: string,
      flag?: string,
      ableFlag?: boolean,
    ];

function normalizeModuleLorebookArgs(
  args: SetModuleLorebookArgs,
): SetModuleLorebookOptions {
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

function normalizeModuleRegexScriptArgs(
  args: SetModuleRegexScriptArgs,
): SetModuleRegexScriptOptions {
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

function clampPagination(
  count: number = 100,
  offset: number = 0,
): { count: number; offset: number } {
  return {
    count: Math.min(Math.max(count, 1), 100),
    offset: Math.max(offset, 0),
  };
}

function lorebookDisplayName(entry: loreBook): string {
  return entry.comment || "Unnamed " + pickHashRand(5515, entry.content);
}

function regexDisplayName(script: customscript): string {
  return script.comment || "Unnamed " + pickHashRand(5515, script.in + script.out);
}

async function readModule(id: string): Promise<RisuModule | null> {
  const sql = await getSqlStorage();
  try {
    const { position, ...module } = await sql.module.read(id);
    void position;
    return module;
  } catch {
    return null;
  }
}

async function updateModuleRecord(
  id: string,
  patch: ModuleUpdate,
): Promise<void> {
  const sql = await getSqlStorage();
  await sql.module.update(id, patch);
}

function getModuleInfoField(
  field: string,
  module: RisuModule,
  enabledModules: Set<string>,
): string | boolean | undefined {
  switch (field) {
    case "enabled":
      return enabledModules.has(module.id);
    case "name":
      return module.name;
    case "description":
      return module.description;
    case "id":
      return module.id;
    case "lowLevelAccess":
      return module.lowLevelAccess;
    case "backgroundEmbedding":
      return module.backgroundEmbedding;
    case "customModuleToggle":
      return module.customModuleToggle;
    default:
      return undefined;
  }
}

function stringifyFieldValue(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return "";
  return String(value);
}

function createLorebookEntry(
  name: string,
  options: SetModuleLorebookOptions,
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

function createRegexScript(
  name: string,
  options: SetModuleRegexScriptOptions,
): customscript {
  return {
    comment: options.newName || name,
    in: options.regexIn || "",
    out: options.regexOut || "",
    type: options.type || "editdisplay",
    flag: options.flag || "",
    ableFlag: options.ableFlag !== undefined ? options.ableFlag : true,
  };
}

function applyModuleInfoField(
  key: string,
  value: JsonValue | undefined,
  patch: ModuleUpdate,
): boolean | undefined {
  switch (key) {
    case "enabled":
      return Boolean(value);
    case "name":
      patch.name = stringifyFieldValue(value);
      return undefined;
    case "description":
      patch.description = stringifyFieldValue(value);
      return undefined;
    case "lowLevelAccess":
      patch.lowLevelAccess = Boolean(value);
      return undefined;
    case "backgroundEmbedding":
      patch.backgroundEmbedding = stringifyFieldValue(value);
      return undefined;
    case "customModuleToggle":
      patch.customModuleToggle = stringifyFieldValue(value);
      return undefined;
    default:
      return undefined;
  }
}

function parseModuleInfoPatch(data: JsonObject): {
  patch: ModuleUpdate;
  enabledValue: boolean | undefined;
} {
  const patch: ModuleUpdate = {};
  let enabledValue: boolean | undefined;
  for (const [key, value] of Object.entries(data)) {
    const enabled = applyModuleInfoField(key, value, patch);
    if (enabled !== undefined) enabledValue = enabled;
  }
  return { patch, enabledValue };
}

function updateLorebookEntry(
  entry: loreBook,
  options: SetModuleLorebookOptions,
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

function updateRegexScript(
  script: customscript,
  options: SetModuleRegexScriptOptions,
): void {
  if (options.newName !== undefined) script.comment = options.newName;
  if (options.regexIn !== undefined) script.in = options.regexIn;
  if (options.regexOut !== undefined) script.out = options.regexOut;
  if (options.type !== undefined) script.type = options.type;
  if (options.flag !== undefined) script.flag = options.flag;
  if (options.ableFlag !== undefined) script.ableFlag = options.ableFlag;
}

export class ModuleHandler extends MCPToolHandler {
  private promptAccess(tool: string, action: string) {
    return alertConfirm(
      m.mcpAccessPrompt()
        .replace("{{tool}}", tool)
        .replace("{{action}}", action),
    );
  }

  getTools(): MCPTool[] {
    return [...MODULE_TOOLS];
  }

  private getQueryToolHandlers(): Record<
    string,
    ((args: JsonObject) => Promise<RPCToolCallContent[]>) | undefined
  > {
    return {
      "risu-list-modules": (args) =>
        this.listModules(
          readNumberField(args, "count"),
          readNumberField(args, "offset"),
        ),
      "risu-get-module-info": (args) =>
        this.getModuleInfo(
          readStringField(args, "id") ?? "",
          readStringArrayField(args.fields),
        ),
      "risu-set-module-info": (args) =>
        this.setModuleInfo(
          readStringField(args, "id") ?? "",
          readObjectField(args, "data") ?? {},
        ),
      "risu-list-module-lorebooks": (args) =>
        this.listModuleLorebooks(
          readStringField(args, "id") ?? "",
          readNumberField(args, "count"),
          readNumberField(args, "offset"),
        ),
      "risu-get-module-lorebook": (args) =>
        this.getModuleLorebook(
          readStringField(args, "id") ?? "",
          readStringArrayField(args.names) ?? [],
        ),
      "risu-set-module-lorebook": (args) =>
        this.setModuleLorebook(
          readStringField(args, "id") ?? "",
          readStringField(args, "name") ?? "",
          {
            content: readStringField(args, "content"),
            keys: readStringArrayField(args.keys),
            newName: readStringField(args, "newName"),
            alwaysActive: readBooleanField(args, "alwaysActive"),
          },
        ),
    };
  }

  private getEditToolHandlers(): Record<
    string,
    ((args: JsonObject) => Promise<RPCToolCallContent[]>) | undefined
  > {
    return {
      "risu-delete-module-lorebook": (args) =>
        this.deleteModuleLorebook(
          readStringField(args, "id") ?? "",
          readStringField(args, "name") ?? "",
        ),
      "risu-get-module-regex-scripts": (args) =>
        this.getModuleRegexScripts(readStringField(args, "id") ?? ""),
      "risu-set-module-regex-script": (args) =>
        this.setModuleRegexScript(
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
      "risu-delete-module-regex-script": (args) =>
        this.deleteModuleRegexScript(
          readStringField(args, "id") ?? "",
          readStringField(args, "name") ?? "",
        ),
      "risu-get-module-lua-script": (args) =>
        this.getModuleLuaScript(readStringField(args, "id") ?? ""),
      "risu-set-module-lua-script": (args) =>
        this.setModuleLuaScript(
          readStringField(args, "id") ?? "",
          readStringField(args, "code") ?? "",
        ),
    };
  }

  private getToolHandlers(): Record<
    string,
    ((args: JsonObject) => Promise<RPCToolCallContent[]>) | undefined
  > {
    return {
      ...this.getQueryToolHandlers(),
      ...this.getEditToolHandlers(),
    };
  }

  async handle(
    toolName: string,
    args: unknown,
  ): Promise<RPCToolCallContent[] | null> {
    const handler = this.getToolHandlers()[toolName];
    if (!handler) return null;
    return await handler(parseArgsObject(args));
  }

  async listModules(
    count: number = 100,
    offset: number = 0,
  ): Promise<RPCToolCallContent[]> {
    const page = clampPagination(count, offset);
    const sql = await getSqlStorage();
    const [rows, enabled] = await Promise.all([
      (async () => {
        const total = await sql.module.count();
        if (total === 0) return [];
        return sql.module.list({ offset: 0, limit: total }, ...CATALOG_KEYS);
      })(),
      sql.setting.get("enabledModules"),
    ]);
    const catalog = rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      namespace: row.namespace,
      folderId: row.folderId,
      hideIcon: row.hideIcon,
      icon: row.icon,
      mcp: row.mcp,
      subModel: row.subModel,
      lowLevelAccess: row.lowLevelAccess,
      subModelRequestRules: row.subModelRequestRules,
    }));
    const modules = catalog.filter((m) => !m.mcp);
    const enabledModules = new Set(enabled || []);
    const slicedModules = modules.slice(
      page.offset,
      page.offset + page.count,
    );
    const result = slicedModules.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      enabled: enabledModules.has(m.id),
    }));

    return [
      {
        type: "text",
        text: JSON.stringify(result),
      },
    ];
  }

  async getModuleInfo(
    id: string,
    fields?: string[],
  ): Promise<RPCToolCallContent[]> {
    const module = await readModule(id);
    if (!module || module.mcp) return moduleNotFound(id);

    const sql = await getSqlStorage();
    const enabledModules = new Set(
      (await sql.setting.get("enabledModules")) || [],
    );
    const defaultFields = ["name", "description", "id", "enabled"];
    const targetFields = fields && fields.length > 0 ? fields : defaultFields;
    const obj: ModuleInfoOutput = {};
    for (const field of targetFields) {
      if (!MODULE_INFO_ALLOWED_FIELDS.has(field)) continue;
      const value = getModuleInfoField(field, module, enabledModules);
      if (value !== undefined) obj[field] = value;
    }

    return [
      {
        type: "text",
        text: JSON.stringify(obj),
      },
    ];
  }

  async setModuleInfo(
    id: string,
    data: JsonObject,
  ): Promise<RPCToolCallContent[]> {
    const module = await readModule(id);
    if (!module || module.mcp) {
      return [
        {
          type: "text",
          text: `Error: Module with ID ${id} not found.`,
        },
      ];
    }

    if (
      !(await this.promptAccess(
        "risu-set-module-info",
        `modify module (${module.name}) information`,
      ))
    ) {
      return [{ type: "text", text: "Access denied by user." }];
    }

    const { patch, enabledValue } = parseModuleInfoPatch(data);
    if (Object.keys(patch).length > 0 || enabledValue !== undefined) {
      const sql = await getSqlStorage();
      await batchStorageNotifications(async () => {
        if (Object.keys(patch).length > 0) {
          await sql.module.update(id, patch);
        }
        if (enabledValue !== undefined) {
          const enabledModules = new Set(
            (await sql.setting.get("enabledModules")) || [],
          );
          if (enabledValue) enabledModules.add(id);
          else enabledModules.delete(id);
          await sql.setting.set(
            "enabledModules",
            Array.from(new Set(enabledModules)),
          );
        }
      });
    }

    const updatedName =
      typeof patch.name === "string" ? patch.name : module.name;
    return [
      {
        type: "text",
        text: `Successfully updated module ${updatedName || id}`,
      },
    ];
  }

  async listModuleLorebooks(
    id: string,
    count: number = 100,
    offset: number = 0,
  ): Promise<RPCToolCallContent[]> {
    const module = await readModule(id);
    if (!module || module.mcp) return moduleNotFound(id);

    const page = clampPagination(count, offset);
    const lorebook = (module.lorebook || []).slice(
      page.offset,
      page.offset + page.count,
    );
    const organized = lorebook.map((entry) => {
      return {
        alwaysActive: entry.alwaysActive,
        keys: entry.key,
        name: lorebookDisplayName(entry),
      };
    });

    return [
      {
        type: "text",
        text: JSON.stringify(organized),
      },
    ];
  }

  async getModuleLorebook(
    id: string,
    names: string[],
  ): Promise<RPCToolCallContent[]> {
    const module = await readModule(id);
    if (!module || module.mcp) return moduleNotFound(id);

    const entries = (module.lorebook || []).filter((l) =>
      names.includes(lorebookDisplayName(l)),
    );
    if (entries.length === 0) {
      return [
        {
          type: "text",
          text: `Error: Lorebook entries with names "${names.join(", ")}" not found.`,
        },
      ];
    }

    const result = entries.map((entry) => ({
      alwaysActive: entry.alwaysActive,
      content: entry.content,
      keys: entry.key,
      name: lorebookDisplayName(entry),
    }));

    return [
      {
        type: "text",
        text: JSON.stringify(result),
      },
    ];
  }

  async setModuleLorebook(
    id: string,
    name: string,
    ...args: SetModuleLorebookArgs
  ): Promise<RPCToolCallContent[]> {
    const options = normalizeModuleLorebookArgs(args);
    const module = await readModule(id);
    if (!module || module.mcp) return moduleNotFound(id);

    if (
      !(await this.promptAccess(
        "risu-set-module-lorebook",
        `add/modify module (${module.name}) lorebook (${name})`,
      ))
    ) {
      return [{ type: "text", text: "Access denied by user." }];
    }

    if (!module.lorebook) module.lorebook = [];
    const lorebook = module.lorebook;
    const index = lorebook.findIndex((l) => lorebookDisplayName(l) === name);
    if (index === -1) {
      lorebook.push(createLorebookEntry(name, options));
      await updateModuleRecord(id, { lorebook });
      const addedName = options.newName || name;
      return [
        {
          type: "text",
          text: `Successfully added lorebook entry "${addedName}" to module ${module.name}`,
        },
      ];
    }

    updateLorebookEntry(lorebook[index], options);
    await updateModuleRecord(id, { lorebook });
    return [
      {
        type: "text",
        text: `Successfully updated lorebook entry "${name}" in module ${module.name}`,
      },
    ];
  }

  async deleteModuleLorebook(
    id: string,
    name: string,
  ): Promise<RPCToolCallContent[]> {
    const module = await readModule(id);
    if (!module || module.mcp) return moduleNotFound(id);

    if (
      !(await this.promptAccess(
        "risu-delete-module-lorebook",
        `delete module (${module.name}) lorebook (${name})`,
      ))
    ) {
      return [{ type: "text", text: "Access denied by user." }];
    }

    if (!module.lorebook) module.lorebook = [];
    const index = module.lorebook.findIndex(
      (l) => lorebookDisplayName(l) === name,
    );
    if (index === -1) {
      return [
        {
          type: "text",
          text: `Error: Lorebook entry with name "${name}" not found.`,
        },
      ];
    }

    module.lorebook.splice(index, 1);
    await updateModuleRecord(id, { lorebook: module.lorebook });
    return [
      {
        type: "text",
        text: `Successfully deleted lorebook entry "${name}" from module ${module.name}`,
      },
    ];
  }

  async getModuleRegexScripts(id: string): Promise<RPCToolCallContent[]> {
    const module = await readModule(id);
    if (!module || module.mcp) return moduleNotFound(id);

    const organized = (module.regex || []).map((script) => {
      return {
        comment: regexDisplayName(script),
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

  async setModuleRegexScript(
    id: string,
    name: string,
    ...args: SetModuleRegexScriptArgs
  ): Promise<RPCToolCallContent[]> {
    const options = normalizeModuleRegexScriptArgs(args);
    const module = await readModule(id);
    if (!module || module.mcp) return moduleNotFound(id);

    if (
      !(await this.promptAccess(
        "risu-set-module-regex-script",
        `add/modify module (${module.name}) regex script (${name})`,
      ))
    ) {
      return [{ type: "text", text: "Access denied by user." }];
    }

    if (!module.regex) module.regex = [];
    const regex = module.regex;
    const index = regex.findIndex((r) => regexDisplayName(r) === name);
    if (index === -1) {
      regex.push(createRegexScript(name, options));
      await updateModuleRecord(id, { regex });
      const addedName = options.newName || name;
      return [
        {
          type: "text",
          text: `Successfully added regex script "${addedName}" to module ${module.name}`,
        },
      ];
    }

    updateRegexScript(regex[index], options);
    await updateModuleRecord(id, { regex });
    return [
      {
        type: "text",
        text: `Successfully updated regex script "${name}" in module ${module.name}`,
      },
    ];
  }

  async deleteModuleRegexScript(
    id: string,
    name: string,
  ): Promise<RPCToolCallContent[]> {
    const module = await readModule(id);
    if (!module || module.mcp) return moduleNotFound(id);

    if (
      !(await this.promptAccess(
        "risu-delete-module-regex-script",
        `delete module (${module.name}) regex script (${name})`,
      ))
    ) {
      return [{ type: "text", text: "Access denied by user." }];
    }

    if (!module.regex) module.regex = [];
    const index = module.regex.findIndex(
      (r) => regexDisplayName(r) === name,
    );
    if (index === -1) {
      return [
        {
          type: "text",
          text: `Error: Regex script with name "${name}" not found.`,
        },
      ];
    }

    module.regex.splice(index, 1);
    await updateModuleRecord(id, { regex: module.regex });
    return [
      {
        type: "text",
        text: `Successfully deleted regex script "${name}" from module ${module.name}`,
      },
    ];
  }

  async getModuleLuaScript(id: string): Promise<RPCToolCallContent[]> {
    const module = await readModule(id);
    if (!module || module.mcp) return moduleNotFound(id);

    const firstTrigger = module.trigger?.[0];
    const firstEffect = firstTrigger?.effect[0];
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
        text: "Error: This module does not contain a Lua trigger.",
      },
    ];
  }

  async setModuleLuaScript(
    id: string,
    code: string,
  ): Promise<RPCToolCallContent[]> {
    const module = await readModule(id);
    if (!module || module.mcp) return moduleNotFound(id);

    if (
      !(await this.promptAccess(
        "risu-set-module-lua-script",
        `modify module (${module.name}) lua script`,
      ))
    ) {
      return [{ type: "text", text: "Access denied by user." }];
    }

    const firstTrigger = module.trigger?.[0];
    const firstEffect = firstTrigger?.effect[0];
    if (firstEffect?.type === "triggerlua") {
      firstEffect.code = code;
      await updateModuleRecord(id, { trigger: module.trigger });
      return [
        {
          type: "text",
          text: `Successfully updated Lua script for module ${module.name}`,
        },
      ];
    }

    return [
      {
        type: "text",
        text: "Error: User must first change the trigger type to Lua manually.",
      },
    ];
  }
}
