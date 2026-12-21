import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { exportCharacterCard } from "../character/cards/export";
import { createBlankChar } from "../character/defaults";
import { loadCharacterSnapshot } from "../plugins/legacyStorageBridge";
import { VirtualWriter } from "../core/globalApi.svelte";

import { alertStore } from "../gui/alert";
import { asBuffer } from "../util/util";

const SHARED_TEXT_ENCODER = new TextEncoder();

export async function shareRealmCardData(): Promise<{
  name: ArrayBuffer;
  data: ArrayBuffer;
} | null> {
  const chaId = activeSelection.chaId;
  const loaded = chaId ? await loadCharacterSnapshot(chaId) : null;
  const char = loaded ?? createBlankChar();
  if (char.type === "group") return null;
  const trimedName = char.name.replace(/[^a-zA-Z0-9]/g, "") || "character";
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
