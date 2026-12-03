import { activePreset } from "src/ts/storage/sql/presetStorage.svelte";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";

import { getUserName } from "src/ts/util";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";

export function stringlizeNAIChat(
  formated: OpenAIChat[],
  char: string,
  continued: boolean,
) {
  const db = appSettings;
  const seperator =
    activePreset.NAISettings.seperator.replaceAll("\\n", "\n") || "\n";
  const starter =
    activePreset.NAISettings.starter.replaceAll("\\n", "\n") || "⁂";
  const resultString: string[] = [];

  for (const form of formated) {
    if (form.role === "system") {
      if (
        form.memo === "NewChatExample" ||
        form.memo === "NewChat" ||
        form.content === "[Start a new chat]"
      ) {
        resultString.push(starter);
      } else resultString.push(form.content);
    } else if (form.name || form.role === "assistant") {
      if (!activePreset.NAIappendName) resultString.push(form.content);
      else resultString.push((form.name ?? char) + ": " + form.content);
    } else if (form.role === "user") {
      let res = "";
      if (activePreset.NAIadventure) res += "> ";

      if (activePreset.NAIappendName) res += getUserName() + ": ";

      res += form.content;
      resultString.push(res);
    } else resultString.push(form.content);
  }

  let res = resultString.join(seperator);

  if (!continued) res += `${seperator}${char}:`;

  console.log(res);
  return res;
}

export { NOVELAI_BAD_WORD_IDS as NovelAIBadWordIds } from "@risuai/chat-core/novelAIProvider.ts";
