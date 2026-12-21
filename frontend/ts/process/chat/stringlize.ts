import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { defaultOoba } from "../../storage/presets/presetDefaults";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";

import { getUserName } from "../../util/util";

export function multiChatReplacer() {}

export function stringlizeChat(
  formated: OpenAIChat[],
  char: string,
  continued: boolean,
) {
  const resultString: string[] = [];
  for (const form of formated) {
    if (form.memo?.startsWith("inlayImage")) continue;

    if (form.role === "system") resultString.push("system: " + form.content);
    else if (form.name) resultString.push(form.name + ": " + form.content);
    else resultString.push(form.content);
  }
  let res = resultString.join("\n\n");

  if (!continued) res += `\n\n${char}:`;

  return res;
}

function appendWhitespace(prefix: string, seperator: string = " ") {
  if (!prefix) return "";
  let result = prefix;
  if (!"> \n".includes(result[result.length - 1])) {
    result += seperator.includes("\n\n") ? "\n" : " ";
  }

  return result;
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

interface ObaFormatting {
  systemPrefix: string;
  userPrefix: string;
  assistantPrefix: string;
  seperator: string;
  useName: boolean;
}

interface ObaLineContext {
  names: { userName: string; characterName: string };
  suggesting: boolean;
  formatting: ObaFormatting;
}

function formatObaLine(form: OpenAIChat, context: ObaLineContext): string {
  const { formatting, names } = context;
  let prefix = "";
  let name = form.name;
  if (form.role === "user") {
    prefix = appendWhitespace(
      context.suggesting ? formatting.assistantPrefix : formatting.userPrefix,
      formatting.seperator,
    );
    name ??= names.userName;
    name += ": ";
  } else if (form.role === "assistant") {
    prefix = appendWhitespace(
      context.suggesting ? formatting.userPrefix : formatting.assistantPrefix,
      formatting.seperator,
    );
    name ??= names.characterName;
    name += ": ";
  } else if (form.role === "system") {
    prefix = appendWhitespace(formatting.systemPrefix, formatting.seperator);
    name = "";
  }
  if (formatting.useName) {
    console.log(name);
    return prefix + name + form.content;
  }
  return prefix + form.content;
}

function buildObaContinuation(
  context: ObaLineContext,
  autoSuggestPrefix: string,
): string {
  const { formatting, names, suggesting } = context;
  if (formatting.useName) {
    if (suggesting) {
      return (
        appendWhitespace(formatting.assistantPrefix, formatting.seperator) +
        `${names.userName}:\n` +
        autoSuggestPrefix
      );
    }
    return formatting.assistantPrefix + `${names.characterName}:`;
  }
  if (suggesting) {
    return (
      appendWhitespace(formatting.assistantPrefix, formatting.seperator) +
      `\n` +
      autoSuggestPrefix
    );
  }
  return formatting.assistantPrefix;
}
export async function stringlizeChatOba(
  ...args: [
    formated: OpenAIChat[],
    characterName: string,
    suggesting: boolean,
    continued: boolean,
    chatTarget?: ChatExecutionTarget,
  ]
) {
  const [formated, characterName, suggesting, continued, chatTarget] = args;
  const sql = await getSqlStorage();
  const activePreset = await sql.preset.active.get();
  const presetFields = activePreset
    ? await activePreset.get("ooba", "autoSuggestPrefix")
    : await (async () => {
        const first = await sql.preset.list({ offset: 0, limit: 1 });
        return first.length > 0
          ? await sql.preset.read(first[0].id, "ooba", "autoSuggestPrefix")
          : null;
      })();
  const ooba = presetFields?.ooba ?? defaultOoba;
  const autoSuggestPrefix = presetFields?.autoSuggestPrefix ?? "";
  const formatting: ObaFormatting = {
    systemPrefix: stringOr(ooba.formating.systemPrefix, ""),
    userPrefix: stringOr(ooba.formating.userPrefix, ""),
    assistantPrefix: stringOr(ooba.formating.assistantPrefix, ""),
    seperator: stringOr(ooba.formating.seperator, "\n"),
    useName: ooba.formating.useName,
  };
  const context: ObaLineContext = {
    names: { userName: await getUserName(chatTarget), characterName },
    suggesting,
    formatting,
  };
  const resultString: string[] = [];
  for (const form of formated) {
    if (form.content === "[Start a new chat]") {
      resultString.push("<START>");
      continue;
    }
    resultString.push(formatObaLine(form, context));
  }
  if (!continued) {
    resultString.push(buildObaContinuation(context, autoSuggestPrefix));
  }

  console.log(resultString);
  return resultString.join(formatting.seperator).trim();
}

const userStrings = ["user", "human", "input", "inst", "instruction"];
function toTitleCase(s: string) {
  return s[0].toUpperCase() + s.slice(1).toLowerCase();
}
export async function getStopStrings(suggesting: boolean = false) {
  const sql = await getSqlStorage();
  const activePreset = await sql.preset.active.get();
  const presetFields = activePreset
    ? await activePreset.get("ooba")
    : await (async () => {
        const first = await sql.preset.list({ offset: 0, limit: 1 });
        return first.length > 0
          ? await sql.preset.read(first[0].id, "ooba")
          : null;
      })();
  const formatting = (presetFields?.ooba ?? defaultOoba).formating;
  const userPrefix = formatting.userPrefix;

  const username = await getUserName();
  const stopStrings = [
    "GPT4 User",
    "</s>",
    "<|end",
    "<|im_end",
    userPrefix,
    `${username}:`,
  ];
  if (suggesting) stopStrings.push("\n\n");

  for (const user of userStrings) {
    for (const u of [
      user.toLowerCase(),
      user.toUpperCase(),
      user.replace(/\w\S*/g, toTitleCase),
    ]) {
      stopStrings.push(`${u}:`);
      stopStrings.push(`<<${u}>>`);
      stopStrings.push(`### ${u}`);
    }
  }

  return Array.from(new Set(stopStrings));
}

export async function unstringlizeChat(
  text: string,
  formated: OpenAIChat[],
  char: string = "",
  chatTarget?: ChatExecutionTarget,
) {
  let minIndex = -1;

  const chunks = (
    await getUnstringlizerChunks(formated, char, "normal", chatTarget)
  ).chunks;

  for (const chunk of chunks) {
    const ind = text.indexOf(chunk);
    if (ind === -1) continue;

    if (minIndex === -1 || minIndex > ind) minIndex = ind;
  }

  if (minIndex !== -1) return text.substring(0, minIndex).trim();

  return text;
}

function buildNameChunks(name: string, mode: "ain" | "normal"): string[] {
  if (mode === "ain") {
    return [`${name} `, `${name}\u3000`];
  }
  return [`${name}:`, `${name}：`, `${name}: `, `${name}： `];
}

function pushNameChunks(
  chunks: string[],
  name: string,
  mode: "ain" | "normal",
): void {
  chunks.push(...buildNameChunks(name, mode));
}

function pushUniqueNameChunks(
  chunks: string[],
  name: string,
  mode: "ain" | "normal",
): void {
  const marker = mode === "ain" ? `${name} ` : `${name}:`;
  if (chunks.includes(marker)) return;
  pushNameChunks(chunks, name, mode);
}

export async function getUnstringlizerChunks(
  formated: OpenAIChat[],
  char: string,
  mode: "ain" | "normal" = "normal",
  chatTarget?: ChatExecutionTarget,
) {
  const chunks: string[] = [
    "system note:",
    "system:",
    "system note：",
    "system：",
  ];
  const charNames: string[] = [];
  if (char) {
    charNames.push(char);
    pushNameChunks(chunks, char, mode);
  }
  const userName = await getUserName(chatTarget);
  if (userName) {
    charNames.push(userName);
    pushNameChunks(chunks, userName, mode);
  }

  for (const form of formated) {
    if (form.name) {
      charNames.push(form.name);
      pushUniqueNameChunks(chunks, form.name, mode);
    }
  }

  return { chunks, extChunk: charNames.concat(chunks) };
}

function formatAinEntry(
  form: OpenAIChat,
  userName: string,
  char: string,
): string[] {
  if (
    (form.memo && form.memo.startsWith("newChat")) ||
    form.content === "[Start a new chat]"
  ) {
    return ["[新しいチャットの始まり]"];
  }
  if (form.role === "system") return [form.content];
  if (form.role === "user") return formatToAIN(userName, form.content);
  if (form.name || form.role === "assistant") {
    return formatToAIN(form.name ?? char, form.content);
  }
  return [form.content];
}

export async function stringlizeAINChat(
  formated: OpenAIChat[],
  char: string,
  continued: boolean,
  chatTarget?: ChatExecutionTarget,
) {
  const resultString: string[] = [];
  const userName = await getUserName(chatTarget);

  for (const form of formated) {
    console.log(form);
    resultString.push(...formatAinEntry(form, userName, char));
  }
  let res = resultString.join("\n\n");
  if (!continued) res += +`\n\n${char} 「`;
  else res += " 「";

  return res;
}

interface CharacterMatch {
  character: string | null;
  index: number;
}

function findNextCharacter(
  remaining: string,
  characters: string[],
): CharacterMatch {
  let bestIndex = -1;
  let bestCharacter: string | null = null;
  for (const candidate of characters) {
    const index = remaining.indexOf(candidate + "「");
    if (index >= 0 && (bestIndex === -1 || index < bestIndex)) {
      bestCharacter = candidate;
      bestIndex = index;
    }
  }
  return { character: bestCharacter, index: bestIndex };
}

function extractAINOutputStrings(inputString: string, characters: string[]) {
  const results: {
    content: string;
    character: string;
  }[] = [];

  let remainingString = inputString;

  while (remainingString.length > 0) {
    const match = findNextCharacter(remainingString, characters);
    if (match.index > 0) {
      results.push({
        content: remainingString.substring(0, match.index).trim(),
        character: "[narrator]",
      });
    }

    if (match.index === -1 || match.character === null) {
      results.push({
        content: remainingString.trim(),
        character: "[narrator]",
      });
      break;
    }
    const endQuoteIndex = remainingString.indexOf(
      "」",
      match.index + match.character.length,
    );
    if (endQuoteIndex === -1) {
      results.push({
        character: match.character,
        content: remainingString
          .substring(match.index + match.character.length + 1)
          .trim(),
      });
      break;
    }
    results.push({
      character: match.character,
      content: remainingString
        .substring(match.index + match.character.length + 1, endQuoteIndex)
        .trim(),
    });
    remainingString = remainingString.substring(endQuoteIndex + 1);
  }

  return results;
}

function trimTrailingChunks(data: string, extChunk: string[]): string {
  let result = data;
  for (const n of extChunk) {
    if (result.endsWith(n)) {
      result = result.substring(0, result.length - n.length);
      console.log("trimed");
    }
  }
  return result;
}

export async function unstringlizeAIN(
  data: string,
  formated: OpenAIChat[],
  char: string = "",
  chatTarget?: ChatExecutionTarget,
) {
  const chunksResult = await getUnstringlizerChunks(
    formated,
    char,
    "ain",
    chatTarget,
  );
  const chunks = chunksResult.chunks;
  const result: ["char" | "user", string][] = [];
  const userName = await getUserName(chatTarget);
  const trimmed = trimTrailingChunks(
    `${char} 「` + data,
    chunksResult.extChunk,
  );

  const contents = extractAINOutputStrings(trimmed, chunks);
  for (const cont of contents) {
    if (cont.character === "[narrator]") {
      if (result.length === 0) result[0] = ["char", cont.content];
      else result[result.length - 1][1] += "\n" + cont.content;
    } else {
      const role = cont.character.trim() === userName ? "user" : "char";
      result.push([role, `「${cont.content}」`]);
    }
  }

  return result;
}

function formatToAIN(name: string, content: string) {
  function extractContent(str: string) {
    const result: {
      type: "outside" | "inside";
      content: string;
    }[] = [];
    let lastEndIndex = 0;
    const regex = /「([^」\n]*)」/g;
    let match = regex.exec(str);

    while (match !== null) {
      const start = match.index;
      const end = start + match[0].length;
      const inside = match[1];

      if (start != lastEndIndex) {
        const outside = str.slice(lastEndIndex, start);
        result.push({
          type: "outside",
          content: outside,
        });
      }

      result.push({
        type: "inside",
        content: inside,
      });

      lastEndIndex = end;
      match = regex.exec(str);
    }

    if (lastEndIndex < str.length) {
      const outside = str.slice(lastEndIndex);
      result.push({
        type: "outside",
        content: outside,
      });
    }

    return result;
  }

  let quoteCounter = 0;
  const replacedContent = content.replace(/"/g, () => {
    quoteCounter++;
    if (quoteCounter % 2 !== 0) return "「";
    return "」";
  });

  const conts = extractContent(replacedContent);
  const strs: string[] = [];
  for (const cont of conts) {
    if (cont.type === "inside") strs.push(`${name} 「${cont.content}」`);
    else strs.push(cont.content);
  }

  return strs;
}
