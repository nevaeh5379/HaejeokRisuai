import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

import { getUserName } from "src/ts/util/util";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";

export async function stringlizeNAIChat(
  formated: OpenAIChat[],
  char: string,
  continued: boolean,
): Promise<string> {
  const sql = await getSqlStorage();
  const [preset, userName] = await Promise.all([
    (async () => {
      const active = await sql.preset.active.get();
      const targetId = active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ?? null;
      if (!targetId) return null;
      const fields = await sql.preset.read(
        targetId,
        "NAISettings",
        "NAIappendName",
        "NAIadventure",
      );
      return { ...fields, id: targetId };
    })(),
    getUserName(),
  ]);
  const seperator =
    (preset?.NAISettings?.seperator ?? "").replaceAll("\\n", "\n") || "\n";
  const starter =
    (preset?.NAISettings?.starter ?? "").replaceAll("\\n", "\n") || "⁂";
  const appendName = preset?.NAIappendName ?? false;
  const adventure = preset?.NAIadventure ?? false;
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
      if (!appendName) resultString.push(form.content);
      else resultString.push((form.name ?? char) + ": " + form.content);
    } else if (form.role === "user") {
      let res = "";
      if (adventure) res += "> ";

      if (appendName) res += userName + ": ";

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
