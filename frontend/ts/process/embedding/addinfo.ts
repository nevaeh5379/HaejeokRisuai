import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

import { HypaProcesser } from "../memory/hypamemory";
import { getUserName } from "src/ts/util/util";

export type AdditionalInformationChat = ChatFields & { message: Message[] };

export async function additionalInformations(
  char: character,
  chats: AdditionalInformationChat,
  chatTarget?: ChatExecutionTarget,
) {
  const processer = new HypaProcesser();

  const info = char.additionalText;
  if (info) {
    const infos = info.split("\n\n");

    await processer.addText(infos);
    const filteredChat = (
      await Promise.all(
        chats.message.slice(0, 4).map(async (chat) => {
          let name = chat.saying ?? "";

          if (!name) {
            if (chat.role === "user") name = await getUserName(chatTarget);
            else name = char.name;
          }

          return `${name}: ${chat.data}`;
        }),
      )
    ).join("\n\n");
    const searched = await processer.similaritySearch(filteredChat);
    const result = searched.slice(0, 3).join("\n\n");
    return result;
  }

  return "";
}
