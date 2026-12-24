import type { AuthorNote } from "@risuai/protocol/domain/authorNote.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type {
  Message,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { LuaEngine } from "wasmoon";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { CharacterRuntimeFields } from "../../character/characterParseFields";
import type { describeModuleSandbox } from "../modules/modules";
import type { Mutex } from "../../util/mutex";

export type Chat = ChatFields & { message: Message[] };

export type ScriptingCharacterInput = CharacterRuntimeFields;

export type ResolvedScriptingCharacter = CharacterRuntimeFields;

export type CachedLuaCallable = (
  ...args: Array<string | OpenAIChat[]>
) => unknown;

export interface ScriptingEngineState {
  code?: string;
  activeMode?: string;
  cachedCallables?: Map<string, CachedLuaCallable | null>;
  mutex: Mutex;
  activeRuns: number;
  executionToken?: symbol;
  engine?: LuaEngine;
  char?: ScriptingCharacterInput;
  chat?: Chat;
  chatTarget?: ChatExecutionTarget;
  authorNote?: AuthorNote | null;
  authorNoteRaw?: string;
  triggerId?: string;
  setVar?: (key: string, value: string) => boolean | void;
  getVar?: (key: string) => string;
  messagesMutated?: boolean;
  chatFieldsMutated?: boolean;
  stopSending?: boolean;
  subModel?: string;
  sourceModuleId?: string;
  sandboxOwnerModuleId?: string;
  sandboxGroupId?: string;
  sandboxInstanceId?: string;
  sandboxModuleIds?: string[];
  preloadedModuleSandbox?: Awaited<ReturnType<typeof describeModuleSandbox>>;
  preloadedPersonaName?: string;
  preloadedPersonaPrompt?: string;
}

export interface RunScriptedArg {
  char?: ScriptingCharacterInput;
  chat?: Chat;
  chatTarget?: ChatExecutionTarget;
  triggerId?: string;
  data?: string | OpenAIChat[];
  setVar?: (key: string, value: string) => boolean | void;
  getVar?: (key: string) => string;
  lowLevelAccess?: boolean;
  meta?: object;
  mode?: string;
  subModel?: string;
  sourceModuleId?: string;
  sandboxOwnerModuleId?: string;
  sandboxGroupId?: string;
  sandboxInstanceId?: string;
  sandboxModuleIds?: string[];
  preloadedModuleSandbox?: Awaited<ReturnType<typeof describeModuleSandbox>>;
  preloadedPersonaName?: string;
  preloadedPersonaPrompt?: string;
}

export type LuaApiFunction = (...args: never[]) => unknown;

export type DeclareApiFn = (name: string, func: LuaApiFunction) => void;

export interface ScriptingApiContext {
  readonly state: ScriptingEngineState;
  readonly mode: string;
  readonly safeIds: Set<string>;
  readonly editDisplayIds: Set<string>;
  readonly lowLevelIds: Set<string>;
  getScriptingCharacter: () => ResolvedScriptingCharacter | undefined;
  getStoredScriptingCharacter: () => ResolvedScriptingCharacter | undefined;
  markStoredScriptingCharacterDirty: () => ResolvedScriptingCharacter | undefined;
  getScriptingRequestCharacter: () => CharacterFields | character | undefined;
}

export interface ScriptingApiDefinition {
  /**
   * API name exposed to Lua.
   * Lua에 노출되는 API 이름.
   */
  name: string;
  /**
   * Creates the API handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 API 핸들러를 생성함.
   */
  create: (ctx: ScriptingApiContext) => LuaApiFunction;
}

export type { triggerscript };
