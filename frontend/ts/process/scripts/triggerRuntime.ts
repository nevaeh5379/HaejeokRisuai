import type { AuthorNote } from "@risuai/protocol/domain/authorNote.ts";
import type { NoteSelection } from "../../chat/authorNote";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { loreBook } from "@risuai/protocol/domain/database.ts";
import type { ChatVarTarget } from "../../parser/chatVar.svelte";
import { withAxModel } from "@risuai/cbs";
import { risuChatParser } from "../../parser/parser.svelte";
import { activeSelection } from "../../storage/sql/activeSelection.svelte";
import type { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { safeStructuredClone } from "../../util/polyfill";
import type {
  additonalSysPrompt,
  triggerMode,
  triggerscript,
} from "../../../../shared/protocol/domain/triggers.ts";
import { getRecordItem } from "./triggerJson";
import type { ScriptParserContext } from "./scriptExecution";

export type TriggerChat = ChatFields & { message: Message[] };
export type TriggerCharacter = CharacterFields | character;
export type TriggerStorage = Awaited<ReturnType<typeof getSqlStorage>>;

export type TriggerRunArg = {
  chat: TriggerChat;
  target?: ChatVarTarget;
  parserContext?: ScriptParserContext;
  recursiveCount?: number;
  additonalSysPrompt?: additonalSysPrompt;
  stopSending?: boolean;
  manualName?: string;
  triggerId?: string;
  displayMode?: boolean;
  displayData?: string;
  tempVars?: Record<string, string>;
};

export type TriggerResult = {
  additonalSysPrompt: additonalSysPrompt;
  chat: TriggerChat;
  tokens: number;
  stopSending: boolean;
  sendAIprompt: boolean;
  displayData?: string;
  tempVars?: Record<string, string>;
};

export type NestedTriggerRunner = (
  char: TriggerCharacter,
  mode: triggerMode,
  arg: TriggerRunArg,
) => Promise<TriggerResult | null | undefined>;

type VarBucket = { [key: string]: string | undefined };
type LocalScope = { [indent: number]: VarBucket | undefined };

export type TriggerRuntimeConfig = {
  char: TriggerCharacter;
  mode: triggerMode;
  arg: TriggerRunArg;
  sql: TriggerStorage;
  triggers: triggerscript[];
  target?: ChatVarTarget;
  chat: TriggerChat;
  noteSource: NoteSelection;
  sharedNote: AuthorNote | null;
  authorNoteContent: string;
  defaultVariables: [string, string][];
  enableModuleSubModel: boolean;
  runNested: NestedTriggerRunner;
};

export class TriggerRuntime {
  readonly char: TriggerCharacter;
  readonly mode: triggerMode;
  readonly arg: TriggerRunArg;
  readonly sql: TriggerStorage;
  readonly triggers: triggerscript[];
  readonly target?: ChatVarTarget;
  readonly noteSource: TriggerRuntimeConfig["noteSource"];
  readonly defaultVariables: [string, string][];
  readonly enableModuleSubModel: boolean;
  currentTriggerAxModel: string | undefined;
  readonly tempVars: Record<string, string>;
  readonly runNested: NestedTriggerRunner;
  chat: TriggerChat;
  sharedNote: AuthorNote | null;
  authorNoteContent: string;
  varChanged = false;
  stopSending: boolean;
  sendAIprompt = false;
  additonalSysPrompt: additonalSysPrompt;
  currentIndent = 0;
  aborted = false;
  recursiveCount: number;
  private readonly localScope: LocalScope = {};

  constructor(config: TriggerRuntimeConfig) {
    this.char = config.char;
    this.mode = config.mode;
    this.arg = config.arg;
    this.sql = config.sql;
    this.triggers = config.triggers;
    this.target = config.target;
    this.chat = config.chat;
    this.noteSource = config.noteSource;
    this.sharedNote = config.sharedNote;
    this.authorNoteContent = config.authorNoteContent;
    this.defaultVariables = config.defaultVariables;
    this.enableModuleSubModel = config.enableModuleSubModel;
    this.tempVars = config.arg.tempVars ?? {};
    this.stopSending = config.arg.stopSending ?? false;
    this.additonalSysPrompt = config.arg.additonalSysPrompt ?? {
      start: "",
      historyend: "",
      promptend: "",
    };
    this.recursiveCount = config.arg.recursiveCount ?? 0;
    this.runNested = config.runNested;
  }

  parseText(text: string): string {
    return withAxModel(this.currentTriggerAxModel, () =>
      risuChatParser(text, {
        chara: this.char,
        chatTarget: this.target,
        authorNoteContent: this.authorNoteContent,
        triggerId: this.arg.triggerId,
        ...this.arg.parserContext,
      }),
    );
  }

  resolveValue(text: string, type: "var" | "value"): string {
    const parsed = this.parseText(text);
    return type === "value" ? parsed : this.getVar(parsed);
  }

  resolveNumber(text: string, type: "var" | "value"): number {
    return Number(this.resolveValue(text, type));
  }

  private getLocalVar(key: string): string | null {
    for (let indent = this.currentIndent; indent >= 0; indent--) {
      const bucket = this.localScope[indent];
      if (!bucket) continue;
      const value = bucket[key];
      if (value !== undefined) return value;
    }
    return null;
  }

  setLocalVar(
    key: string,
    value: string | null | undefined,
    indent: number,
  ): boolean {
    const finalValue =
      value === null || value === undefined ? "null" : value;
    let foundIndent = -1;
    for (let i = indent; i >= 0; i--) {
      const bucket = this.localScope[i];
      if (bucket && bucket[key] !== undefined) {
        foundIndent = i;
        break;
      }
    }
    const targetIndent = foundIndent !== -1 ? foundIndent : indent;
    let targetBucket = this.localScope[targetIndent];
    if (!targetBucket) {
      targetBucket = {};
      this.localScope[targetIndent] = targetBucket;
    }
    if (targetBucket[key] === finalValue) return false;
    targetBucket[key] = finalValue;
    return true;
  }

  declareLocalVar(key: string, value: string, indent: number): void {
    this.setLocalVar(key, value, indent);
  }

  clearLocalVarsAtIndent(indent: number): void {
    const indentsToDelete: number[] = [];
    for (const scopeIndent in this.localScope) {
      const numericIndent = Number(scopeIndent);
      if (numericIndent >= indent) indentsToDelete.push(numericIndent);
    }
    for (const indentKey of indentsToDelete) {
      delete this.localScope[indentKey];
    }
  }

  getVar(key: string): string {
    const localVar = this.getLocalVar(key);
    if (localVar !== null) return localVar;

    const state = this.chat.scriptstate?.["$" + key];
    if (state === undefined || state === null) {
      const findResult = this.defaultVariables.find((item) => item[0] === key);
      if (findResult) return findResult[1];
      if (this.arg.displayMode) {
        return getRecordItem(this.tempVars, key) ?? "null";
      }
      return "null";
    }
    return state.toString();
  }

  setVar(key: string, value: string): boolean {
    if (this.arg.displayMode) {
      if (getRecordItem(this.tempVars, key) === value) return false;
      this.tempVars[key] = value;
      return true;
    }

    const localVar = this.getLocalVar(key);
    if (localVar !== null) {
      return this.setLocalVar(key, value, this.currentIndent);
    }

    this.chat.scriptstate ??= {};
    const stateKey = "$" + key;
    if (this.chat.scriptstate[stateKey] === value) return false;
    this.varChanged = true;
    this.chat.scriptstate[stateKey] = value;
    return true;
  }

  setVarText(varTemplate: string, value: string): boolean {
    return this.setVar(this.parseText(varTemplate), value);
  }

  ensureGlobalLore(): loreBook[] {
    if (!Array.isArray(this.char.globalLore)) {
      this.char.globalLore = [];
    }
    return this.char.globalLore;
  }

  persistGlobalLore(): void {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    void this.sql.character.update(chaId, {
      globalLore: safeStructuredClone(this.ensureGlobalLore()),
    });
  }

  persistCharacterDescription(): void {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    void this.sql.character.update(chaId, { desc: this.char.desc });
  }

  persistReplaceGlobalNote(): void {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    void this.sql.character.update(chaId, {
      replaceGlobalNote: this.char.replaceGlobalNote,
    });
  }

  persistTargetAuthorNote(value: string): void {
    const chatId = activeSelection.chatId;
    if (!chatId) return;
    void this.sql.chat.update(chatId, { note: value });
  }

  buildResult(tokens: number): TriggerResult {
    return {
      additonalSysPrompt: this.additonalSysPrompt,
      chat: this.chat,
      tokens,
      stopSending: this.stopSending,
      sendAIprompt: this.sendAIprompt,
      displayData: this.arg.displayData,
      tempVars: this.arg.tempVars,
    };
  }
}
