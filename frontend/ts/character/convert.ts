import { v4 } from "uuid";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { RisuPersona } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { createBlankChar } from "./defaults";
import { projectCharacterParseFields, type CharacterParseFields } from "./characterParseFields";

type Character =
  import("@risuai/protocol/domain/character.ts").CharacterFields;
type GroupChat = import("@risuai/protocol/domain/database.ts").groupChat;
type ModuleLorebook = NonNullable<RisuModule["lorebook"]>;

/**
 * Applies first-message lore content, extracting `<FM>` and `<FM_alt>` blocks.
 * 첫 메시지 loreBook 콘텐츠를 적용하며 `<FM>` 및 `<FM_alt>` 블록을 추출함.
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
 * Applies `@@indicator` lore entries from a module onto the character.
 * 모듈의 `@@indicator` loreBook 엔트리를 캐릭터에 적용함.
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
 * 모듈의 단순 스칼라 필드를 캐릭터에 복사함.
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
 * 모듈 하위 모델 필드를 캐릭터의 확장 필드에 저장함.
 */
function applyModuleSubModel(char: character, m: RisuModule): void {
  if (m.subModel) {
    char.extentions ??= {};
    char.extentions.moduleSubModel = m.subModel;
  }
  if (m.subModelRequestRules?.length) {
    char.extentions ??= {};
    char.extentions.moduleSubModelRequestRules = m.subModelRequestRules;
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
 * 모듈 인디케이터 콘텐츠를 담은 상수 loreBook 엔트리를 생성함.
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
    subModel: extentions?.moduleSubModel,
    subModelRequestRules: extentions?.moduleSubModelRequestRules,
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

export function createCharacterParseFields(
  char: Character | GroupChat | null,
): CharacterParseFields | null {
  if (!char || char.type === "group") return null;
  return projectCharacterParseFields(char);
}
