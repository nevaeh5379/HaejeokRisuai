import { v4 } from "uuid";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { ModuleRequestRule } from "@risuai/protocol/domain/moduleRequestRules.ts";
import type { JsonValue, JsonObject } from "@risuai/protocol/json.ts";
import type { RisuPersona } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { createBlankChar } from "./defaults";

type Character =
  import("@risuai/protocol/domain/character.ts").CharacterFields;
type GroupChat = import("@risuai/protocol/domain/database.ts").groupChat;
type SimpleCharacter = import("../parser/parser.svelte").simpleCharacterArgument;
type ModuleLorebook = NonNullable<RisuModule["lorebook"]>;

/**
 * Validates the phrase list of one raw rule, null when malformed.
 * 원시 규칙의 문구 목록을 검증하며, 잘못된 경우 null을 반환합니다.
 */
function toRulePhrases(value: JsonValue | undefined): string[] | null {
  if (!Array.isArray(value)) return null;
  const phrases: string[] = [];
  for (const phrase of value) {
    if (typeof phrase !== "string") return null;
    phrases.push(phrase);
  }
  return phrases;
}

/**
 * Narrows a raw value to a known rule role, undefined otherwise.
 * 원시 값을 잘 알려진 규칙 역할로 좁히며, 그 외에는 undefined를 반환합니다.
 */
function toRuleRole(value: JsonValue | undefined): ModuleRequestRule["role"] {
  if (value === "user") return "user";
  if (value === "assistant") return "assistant";
  if (value === "system") return "system";
  return undefined;
}

/**
 * Narrows a raw value to a known match mode, undefined otherwise.
 * 원시 값을 잘 알려진 일치 모드로 좁히며, 그 외에는 undefined를 반환합니다.
 */
function toRuleMatchMode(
  value: JsonValue | undefined,
): ModuleRequestRule["matchMode"] {
  if (value === "any") return "any";
  if (value === "all") return "all";
  if (value === "all_request") return "all_request";
  return undefined;
}

/**
 * Applies the optional rule fields onto the rule in place.
 * 선택적 규칙 필드를 규칙에 제자리에서 적용합니다.
 */
function applyOptionalRuleFields(
  rule: ModuleRequestRule,
  value: JsonObject,
): void {
  const sourceModuleId = value.sourceModuleId;
  if (typeof sourceModuleId === "string") rule.sourceModuleId = sourceModuleId;
  const role = toRuleRole(value.role);
  if (role !== undefined) rule.role = role;
  const lastMessages = value.lastMessages;
  if (typeof lastMessages === "number") rule.lastMessages = lastMessages;
  const matchMode = toRuleMatchMode(value.matchMode);
  if (matchMode !== undefined) rule.matchMode = matchMode;
}

/**
 * Validates one raw module request rule, null when malformed.
 * 원시 모듈 요청 규칙 하나를 검증하며, 잘못된 경우 null을 반환합니다.
 */
function toModuleRequestRule(value: JsonValue): ModuleRequestRule | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const enabled = value.enabled;
  if (typeof enabled !== "boolean") return null;
  const phrases = toRulePhrases(value.phrases);
  if (phrases === null) return null;

  const rule: ModuleRequestRule = { enabled, phrases };
  applyOptionalRuleFields(rule, value);
  return rule;
}

/**
 * Parses raw extension data into module request rules, undefined when absent.
 * 원시 확장 데이터를 모듈 요청 규칙으로 파싱하며, 없으면 undefined를 반환합니다.
 */
function toModuleRequestRules(
  value: JsonValue | undefined,
): ModuleRequestRule[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rules: ModuleRequestRule[] = [];
  for (const item of value) {
    const rule = toModuleRequestRule(item);
    if (rule) rules.push(rule);
  }
  return rules;
}

/**
 * Applies first-message lore content, extracting <FM> and <FM_alt> blocks.
 * 첫 메시지 loreBook 콘텐츠를 적용하며 <FM> 및 <FM_alt> 블록을 추출합니다.
 */
function applyFirstMessageLore(
  char: character,
  content: string,
  altFmRegex: RegExp,
): void {
  const firstMsgContent = content
    .replace("@@indicator character_first_message", "")
    .trim();
  const fmMatch = firstMsgContent.match(/<FM>([\s\S]*?)<\/FM>/);
  if (fmMatch) char.firstMessage = fmMatch[1].trim();

  altFmRegex.lastIndex = 0;
  const alternateGreetings: string[] = [];
  let altMatch: RegExpExecArray | null;
  while ((altMatch = altFmRegex.exec(firstMsgContent)) !== null) {
    alternateGreetings.push(altMatch[1].trim());
  }

  char.alternateGreetings = alternateGreetings;
}

/**
 * Applies @@indicator lore entries from a module onto the character.
 * 모듈의 @@indicator loreBook 엔트리를 캐릭터에 적용합니다.
 */
function applyModuleLoreEntries(
  char: character,
  rawLores: ModuleLorebook,
): void {
  const altFmRegex = /<FM_alt>([\s\S]*?)<\/FM_alt>/g;
  const retainedLore: ModuleLorebook = [];

  for (const lore of rawLores) {
    const content = lore.content || "";
    if (
      content.startsWith("@@indicator replace_global_note") ||
      content.startsWith("@@indicator phi")
    ) {
      // Backward compat: pre-rename modules stored global notes under the '@@indicator phi' marker
      char.replaceGlobalNote = content
        .replace(/^@@indicator\s+(?:replace_global_note|phi)/, "")
        .trim();
      continue;
    }
    if (content.startsWith("@@indicator character_desc")) {
      char.desc = content.replace("@@indicator character_desc", "").trim();
      continue;
    }
    if (content.startsWith("@@indicator character_first_message")) {
      applyFirstMessageLore(char, content, altFmRegex);
      continue;
    }
    retainedLore.push(lore);
  }
  char.globalLore = retainedLore;
}

/**
 * Copies the simple scalar fields from a module onto the character.
 * 모듈의 단순 스칼라 필드를 캐릭터에 복사합니다.
 */
function assignModuleScalars(char: character, m: RisuModule): void {
  char.name = m.name;
  char.creatorNotes = m.description;
  char.customscript = m.regex || [];
  char.triggerscript = m.trigger || [];
  char.lowLevelAccess = m.lowLevelAccess || false;
  char.hideChatIcon = m.hideIcon || false;
  char.backgroundHTML = m.backgroundEmbedding || "";
  char.additionalAssets = m.assets || [];
  char.moduleNamespace = m.namespace;
  char.customModuleToggle = m.customModuleToggle || "";
  char.image = m.icon || "";
}

/**
 * Stores module sub-model fields on the character's extension bag.
 * 모듈 하위 모델 필드를 캐릭터의 확장 가방에 저장합니다.
 */
function applyModuleSubModel(char: character, m: RisuModule): void {
  if (m.subModel) {
    char.extentions ??= {};
    char.extentions["moduleSubModel"] = m.subModel;
  }
  if (m.subModelRequestRules?.length) {
    char.extentions ??= {};
    char.extentions["moduleSubModelRequestRules"] = m.subModelRequestRules;
  }
}

export function convertModuleToCharacter(m: RisuModule): character {
  const char = createBlankChar();

  if (m.mcp) {
    throw new Error("MCP modules are not supported for character conversion.");
  }

  assignModuleScalars(char, m);
  applyModuleSubModel(char, m);
  applyModuleLoreEntries(char, m.lorebook || []);

  return safeStructuredClone(char);
}

/**
 * Builds a constant lorebook entry carrying module indicator content.
 * 모듈 인디케이터 콘텐츠를 담은 상수 loreBook 엔트리를 생성합니다.
 */
function buildIndicatorLoreEntry(
  comment: string,
  content: string,
  alwaysActive: boolean,
): ModuleLorebook[number] {
  return {
    key: "",
    secondkey: "",
    insertorder: 0,
    comment,
    content,
    mode: "constant",
    alwaysActive,
    selective: false,
  };
}

export function convertCharacterToModule(c: character): RisuModule {
  const lorebook: ModuleLorebook = [...c.globalLore];
  const extentions = c.extentions;
  const subModelValue = extentions?.["moduleSubModel"];
  const mod: RisuModule = {
    name: c.name,
    description: c.creatorNotes,
    lorebook,
    regex: c.customscript,
    trigger: c.triggerscript,
    lowLevelAccess: c.lowLevelAccess,
    hideIcon: c.hideChatIcon,
    backgroundEmbedding: c.backgroundHTML,
    assets: c.additionalAssets || [],
    namespace: c.moduleNamespace,
    customModuleToggle: c.customModuleToggle,
    id: v4(),
    icon: c.image,
    subModel: typeof subModelValue === "string" ? subModelValue : undefined,
    subModelRequestRules: toModuleRequestRules(
      extentions?.["moduleSubModelRequestRules"],
    ),
  };

  if (c.desc) {
    lorebook.push(
      buildIndicatorLoreEntry(
        "From Character Description",
        `@@indicator character_desc\n\n${c.desc}`,
        true,
      ),
    );
  }

  if (c.firstMessage || c.alternateGreetings.length > 0) {
    let firstMessages = `<FM>\n${c.firstMessage}\n</FM>`;
    for (const alternate of c.alternateGreetings) {
      firstMessages += `\n<FM_alt>\n${alternate}\n</FM_alt>`;
    }

    lorebook.push(
      buildIndicatorLoreEntry(
        "From First Messages",
        `@@indicator character_first_message\n\n${firstMessages}`,
        false,
      ),
    );
  }

  if (c.replaceGlobalNote) {
    lorebook.push(
      buildIndicatorLoreEntry(
        "From Global Note Replacement",
        `@@indicator replace_global_note\n\n${c.replaceGlobalNote}`,
        true,
      ),
    );
  }

  return safeStructuredClone(mod);
}

export function convertPersonaToCharacter(p: RisuPersona): character {
  let char = createBlankChar();

  if (p.embeddedModule) char = convertModuleToCharacter(p.embeddedModule);

  char.name = p.name;
  char.image = p.icon;
  char.largePortrait = p.largePortrait || false;
  char.creatorNotes = p.note || "";
  char.desc = p.personaPrompt;
  return char;
}

export function convertCharacterToPersona(c: character): RisuPersona {
  const p: RisuPersona = {
    name: c.name,
    icon: c.image ?? "",
    personaPrompt: c.desc,
    note: c.creatorNotes,
    embeddedModule: convertCharacterToModule(c),
  };
  return p;
}

export function createSimpleCharacter(
  char: Character | GroupChat | null,
): SimpleCharacter | null {
  if (!char || char.type === "group") return null;

  const simpleChar: SimpleCharacter = {
    type: "simple",
    customscript: char.customscript,
    chaId: char.chaId,
    additionalAssets: char.additionalAssets,
    virtualscript: char.virtualscript,
    emotionImages: char.emotionImages,
    triggerscript: char.triggerscript,
  };

  return simpleChar;
}
