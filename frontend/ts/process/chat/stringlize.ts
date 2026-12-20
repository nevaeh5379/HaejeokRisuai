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

  if (prefix && !"> \n".includes(prefix[prefix.length - 1])) {
    prefix += seperator.includes("\n\n") ? "\n" : " ";
  }

  return prefix;
}
export async function stringlizeChatOba(
  formated: OpenAIChat[],
  characterName: string,
  suggesting: boolean,
  continued: boolean,
  chatTarget?: ChatExecutionTarget,
) {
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
  const resultString: string[] = [];
  let { systemPrefix, userPrefix, assistantPrefix, seperator } =
    ooba.formating;
  systemPrefix = systemPrefix ?? "";
  userPrefix = userPrefix ?? "";
  assistantPrefix = assistantPrefix ?? "";
  seperator = seperator ?? "\n";
  const userName = await getUserName(chatTarget);

  for (const form of formated) {
    if (form.content === "[Start a new chat]") {
      resultString.push("<START>");
      continue;
    }
    let prefix = "";
    let name = form.name;
    if (form.role === "user") {
      prefix = appendWhitespace(
        suggesting ? assistantPrefix : userPrefix,
        seperator,
      );
      name ??= `${userName}`;
      name += ": ";
    } else if (form.role === "assistant") {
      prefix = appendWhitespace(
        suggesting ? userPrefix : assistantPrefix,
        seperator,
      );
      name ??= `${characterName}`;
      name += ": ";
    } else if (form.role === "system") {
      prefix = appendWhitespace(systemPrefix, seperator);
      name = "";
    }
    if (ooba.formating.useName) {
      console.log(name);
      resultString.push(prefix + name + form.content);
    } else resultString.push(prefix + form.content);
  }
  if (!continued) {
    if (ooba.formating.useName) {
      if (suggesting) {
        resultString.push(
          appendWhitespace(assistantPrefix, seperator) +
            `${userName}:\n` +
            autoSuggestPrefix,
        );
      } else resultString.push(assistantPrefix + `${characterName}:`);
    } else if (suggesting) {
      resultString.push(
        appendWhitespace(assistantPrefix, seperator) +
          `\n` +
          autoSuggestPrefix,
      );
    } else resultString.push(assistantPrefix);
  }

  console.log(resultString);
  return resultString.join(seperator).trim();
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
  let { userPrefix, seperator } = (presetFields?.ooba ?? defaultOoba).formating;
  if (!seperator) seperator = "\n";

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

  if (minIndex !== -1) text = text.substring(0, minIndex).trim();

  return text;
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
    if (mode === "ain") {
      chunks.push(`${char} `);
      chunks.push(`${char}　`);
    } else {
      chunks.push(`${char}:`);
      chunks.push(`${char}：`);
      chunks.push(`${char}: `);
      chunks.push(`${char}： `);
    }
  }
  const userName = await getUserName(chatTarget);
  if (userName) {
    charNames.push(userName);
    if (mode === "ain") {
      chunks.push(`${userName} `);
      chunks.push(`${userName}　`);
    } else {
      chunks.push(`${userName}:`);
      chunks.push(`${userName}：`);
      chunks.push(`${userName}: `);
      chunks.push(`${userName}： `);
    }
  }

  for (const form of formated) {
    if (form.name) {
      charNames.push(form.name);
      if (mode === "ain") {
        if (!chunks.includes(`${form.name} `)) {
          chunks.push(`${form.name} `);
          chunks.push(`${form.name}　`);
        }
      } else if (!chunks.includes(`${form.name}:`)) {
        chunks.push(`${form.name}:`);
        chunks.push(`${form.name}：`);
        chunks.push(`${form.name}: `);
        chunks.push(`${form.name}： `);
      }
    }
  }

  return { chunks, extChunk: charNames.concat(chunks) };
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
    if (
      (form.memo && form.memo.startsWith("newChat")) ||
      form.content === "[Start a new chat]"
    ) {
      resultString.push("[新しいチャットの始まり]");
      continue;
    }
    if (form.role === "system") resultString.push(form.content);
    else if (form.role === "user") {
      resultString.push(...formatToAIN(userName, form.content));
    } else if (form.name || form.role === "assistant") {
      resultString.push(...formatToAIN(form.name ?? char, form.content));
    } else resultString.push(form.content);
  }
  let res = resultString.join("\n\n");
  if (!continued) res += +`\n\n${char} 「`;
  else res += " 「";

  return res;
}

function extractAINOutputStrings(inputString: string, characters: string[]) {
  const results: {
    content: string;
    character: string;
  }[] = [];

  let remainingString = inputString;

  while (remainingString.length > 0) {
    let characterIndex = -1;
    let character: string | null = null;
    for (let i = 0; i < characters.length; i++) {
      const index = remainingString.indexOf(characters[i] + "「");
      if (index >= 0 && (characterIndex == -1 || index < characterIndex)) {
        character = characters[i];
        characterIndex = index;
      }
    }

    if (characterIndex > 0) {
      results.push({
        content: remainingString.substring(0, characterIndex).trim(),
        character: "[narrator]",
      });
    }

    if (characterIndex == -1) {
      results.push({
        content: remainingString.trim(),
        character: "[narrator]",
      });
      break;
    } else {
      if (character === null) {
        results.push({
          content: remainingString.trim(),
          character: "[narrator]",
        });
        break;
      }
      const endQuoteIndex = remainingString.indexOf(
        "」",
        characterIndex + character.length,
      );
      if (endQuoteIndex == -1) {
        results.push({
          character,
          content: remainingString
            .substring(characterIndex + character.length + 1)
            .trim(), // plus 1 to exclude 「
        });
        break;
      } else {
        results.push({
          character,
          content: remainingString
            .substring(characterIndex + character.length + 1, endQuoteIndex)
            .trim(), // plus 1 to exclude 「
        });
        remainingString = remainingString.substring(endQuoteIndex + 1);
      }
    }
  }

  return results;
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
  data = `${char} 「` + data;

  for (const n of chunksResult.extChunk) {
    if (data.endsWith(n)) {
      data = data.substring(0, data.length - n.length);
      console.log("trimed");
    }
  }

  const contents = extractAINOutputStrings(data, chunks);
  for (const cont of contents) {
    if (cont.character === "[narrator]") {
      if (result.length === 0) result[0] = ["char", cont.content];
      else result[result.length - 1][1] += "\n" + cont.content;
    } else {
      const role =
        cont.character.trim() === userName ? "user" : "char";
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
    const regex = /「(.*?)」/g;
    let match: RegExpExecArray | null = null;

    while ((match = regex.exec(str)) !== null) {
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
  content = content.replace(/"/g, () => {
    quoteCounter++;
    if (quoteCounter % 2 !== 0) return "「";
    else return "」";
  });

  const conts = extractContent(content);
  const strs: string[] = [];
  for (const cont of conts) {
    if (cont.type === "inside") strs.push(`${name} 「${cont.content}」`);
    else strs.push(cont.content);
  }

  return strs;
}
