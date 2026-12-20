import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { exportCharacterCard } from "../character/cards/export";
import { VirtualWriter } from "../core/globalApi.svelte";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

import { alertStore } from "../gui/alert";
import { asBuffer } from "../util/util";

const SHARED_TEXT_ENCODER = new TextEncoder();
let pong = false;

window.addEventListener("message", (event) => {
  if (event.origin === "https://realm.risuai.net") {
    if (event.data === "pong") pong = true;
  }
});

export async function shareRealmCardData(): Promise<{
  name: ArrayBuffer;
  data: ArrayBuffer;
}> {
  let char = {} as character;
  const chaId = activeSelection.chaId;
  if (chaId) {
    const sql = await getSqlStorage();
    const fields = await sql.character.read(
      chaId,
      "type",
      "name",
      "image",
      "firstMessage",
      "desc",
      "notes",
      "personality",
      "scenario",
      "exampleMessage",
      "creatorNotes",
      "systemPrompt",
      "postHistoryInstructions",
      "alternateGreetings",
      "tags",
      "creator",
      "characterVersion",
      "globalLore",
      "loreSettings",
      "extentions",
      "additionalData",
      "ccAssets",
    );
    char = fields as unknown as character;
  }
  const trimedName = char.name?.replace(/[^a-zA-Z0-9]/g, "") || "character";
  const writer = new VirtualWriter();
  const namebuf = SHARED_TEXT_ENCODER.encode(trimedName + ".png");
  await exportCharacterCard(char, "png", { writer: writer, spec: "v3" });
  alertStore.set({
    type: "none",
    msg: "",
  });
  return {
    name: asBuffer(namebuf.buffer),
    data: asBuffer(writer.buf.buffer.buffer),
  };
}
