import { saveImage } from "../storage/files/assetPersistence";

import { selectSingleFile, sleep } from "../util/util";
import { alertError, alertNormal, alertStore } from "../gui/alert";
import { AppendableBuffer, downloadFile, readImage } from "../core/globalApi.svelte";
import * as m from "src/paraglide/messages";
import { reencodeImage } from "../process/files/inlays";
import { PngChunk } from "../media/pngChunk";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";

export async function selectUserImg() {
  const selected = await selectSingleFile(["png"]);
  if (!selected) return;

  const storage = await getSqlStorage();
  const active = await storage.persona.active.get();
  if (!active) return;
  const icon = await saveImage(selected.data);
  await active.update({ icon });
}

export async function changeUserPersona(idOrIndex: string | number) {
  const storage = await getSqlStorage();
  if (typeof idOrIndex === "string") {
    await storage.persona.active.set(idOrIndex);
  } else {
    const list = await storage.persona.list({ offset: idOrIndex, limit: 1 });
    if (list[0]) {
      await storage.persona.active.set(list[0].id);
    }
  }
}

interface PersonaCard {
  name: string;
  personaPrompt: string;
  note?: string;
}

export async function exportUserPersona() {
  const storage = await getSqlStorage();
  const active = await storage.persona.active.get();
  const persona = active ? await active.get() : null;
  if (!persona) {
    void alertError("No active persona found");
    return;
  }

  if (!persona.name || !persona.personaPrompt) {
    void alertError("username or persona prompt is empty");
    return;
  }

  let img: Uint8Array;
  if (!persona.icon) {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      void alertError("Canvas is not available");
      return;
    }
    ctx.fillStyle = "rgb(100, 116, 139)";
    ctx.fillRect(0, 0, 256, 256);
    const dataUrl = canvas.toDataURL("image/png");
    const base64 = dataUrl.split(",")[1];
    img = new Uint8Array(Buffer.from(base64, "base64"));
  } else img = await readImage(persona.icon);

  const card: PersonaCard = {
    name: persona.name,
    personaPrompt: persona.personaPrompt,
    note: persona.note,
  };

  alertStore.set({
    type: "wait",
    msg: "Loading... (Writing Exif)",
  });

  await sleep(10);

  const written = await PngChunk.write(await reencodeImage(img), {
    persona: Buffer.from(JSON.stringify(card)).toString("base64"),
  });
  if (written !== undefined) img = written;

  alertStore.set({
    type: "wait",
    msg: "Loading... (Writing)",
  });

  await sleep(10);
  await downloadFile(
    `${persona.name.replace(/[<>:"/\\|?*.,]/g, "")}_export.png`,
    img,
  );

  alertNormal(m.successExport());
}

/**
 * Extracts the base64 persona chunk value embedded in a PNG file.
 * PNG 파일에 임베드된 base64 페르소나 청크 값을 추출합니다.
 */
async function readPersonaChunk(
  data: Uint8Array,
): Promise<string | undefined> {
  const readGenerator = PngChunk.readGenerator(data);
  let decoded: string | undefined;

  for await (const chunk of readGenerator) {
    if (!(chunk instanceof AppendableBuffer) && chunk.key === "persona") {
      decoded = chunk.value;
      break;
    }
  }

  return decoded;
}

/**
 * Persists a persona card parsed from decoded chunk data, alerting on
 * invalid payloads.
 * 디코드된 청크 데이터에서 파싱된 페르소나 카드를 저장하며, 잘못된 페이로드에
 * 대해서는 알림을 표시합니다.
 */
async function savePersonaCard(
  decoded: string,
  imageData: Uint8Array,
): Promise<void> {
  const decodedJson: unknown = JSON.parse(
    Buffer.from(decoded, "base64").toString("utf-8"),
  );
  const parsedCard = parseJsonObject(decodedJson);
  const name = parsedCard?.name;
  const personaPrompt = parsedCard?.personaPrompt;
  const note = parsedCard?.note;
  if (
    typeof name !== "string" ||
    name === "" ||
    typeof personaPrompt !== "string" ||
    personaPrompt === ""
  ) {
    void alertError(m.errors_noData());
    return;
  }

  const storage = await getSqlStorage();
  const created = await storage.persona.create(name);
  await created.update({
    icon: await saveImage(await reencodeImage(imageData)),
    personaPrompt,
    note: typeof note === "string" ? note : undefined,
  });
  alertNormal(m.successImport());
}

export async function importUserPersona() {
  try {
    const v = await selectSingleFile(["png"]);
    if (!v) return;

    const decoded = await readPersonaChunk(v.data);
    if (!decoded) {
      void alertError(m.errors_noData());
      return;
    }
    await savePersonaCard(decoded, v.data);
  } catch (error) {
    void alertError(error);
    return;
  }
}
