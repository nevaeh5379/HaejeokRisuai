import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";

import { getUserName } from "src/ts/util/util";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";

async function loadNAIPreset(sql: ISqlStorage) {
  const active = await sql.preset.active.get();
  let targetId: string | null = active?.id ?? null;
  if (!targetId) {
    const list = await sql.preset.list({ offset: 0, limit: 1 });
    const first = list.at(0);
    if (first) targetId = first.id;
  }
  if (!targetId) return null;
  const fields = await sql.preset.read(
    targetId,
    "NAISettings",
    "NAIappendName",
    "NAIadventure",
  );
  return { ...fields, id: targetId };
}

type NAIPreset = Awaited<ReturnType<typeof loadNAIPreset>>;

interface NAISpeakerContext {
  char: string;
  userName: string;
  appendName: boolean;
  adventure: boolean;
  starter: string;
}

interface NAIPresetView {
  seperator: string;
  starter: string;
  appendName: boolean;
  adventure: boolean;
}

function normalizeNAIText(value: string | undefined, fallback: string): string {
  return (value ?? "").replaceAll("\\n", "\n") || fallback;
}

function readNAIPresetView(preset: NAIPreset | null): NAIPresetView {
  return {
    seperator: normalizeNAIText(preset?.NAISettings.seperator, "\n"),
    starter: normalizeNAIText(preset?.NAISettings.starter, "⁂"),
    appendName: preset?.NAIappendName ?? false,
    adventure: preset?.NAIadventure ?? false,
  };
}

function formatNAISystemMessage(form: OpenAIChat, starter: string): string {
  if (
    form.memo === "NewChatExample" ||
    form.memo === "NewChat" ||
    form.content === "[Start a new chat]"
  ) {
    return starter;
  }
  return form.content;
}

function formatNAISpeakerMessage(
  form: OpenAIChat,
  context: NAISpeakerContext,
): string {
  if (!context.appendName) return form.content;
  return (form.name ?? context.char) + ": " + form.content;
}

function formatNAIUserMessage(
  form: OpenAIChat,
  context: NAISpeakerContext,
): string {
  let res = "";
  if (context.adventure) res += "> ";
  if (context.appendName) res += context.userName + ": ";
  return res + form.content;
}

function formatNAIMessage(
  form: OpenAIChat,
  context: NAISpeakerContext,
): string {
  if (form.role === "system") {
    return formatNAISystemMessage(form, context.starter);
  }
  if (form.name || form.role === "assistant") {
    return formatNAISpeakerMessage(form, context);
  }
  if (form.role === "user") {
    return formatNAIUserMessage(form, context);
  }
  return form.content;
}

export async function stringlizeNAIChat(
  formated: OpenAIChat[],
  char: string,
  continued: boolean,
): Promise<string> {
  const sql = await getSqlStorage();
  const [preset, userName] = await Promise.all([
    loadNAIPreset(sql),
    getUserName(),
  ]);
  const view = readNAIPresetView(preset);
  const context: NAISpeakerContext = {
    char,
    userName,
    appendName: view.appendName,
    adventure: view.adventure,
    starter: view.starter,
  };
  const resultString = formated.map((form) => formatNAIMessage(form, context));

  let res = resultString.join(view.seperator);

  if (!continued) res += `${view.seperator}${char}:`;

  console.log(res);
  return res;
}

export { NOVELAI_BAD_WORD_IDS as NovelAIBadWordIds } from "@risuai/chat-core/novelAIProvider.ts";