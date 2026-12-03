import { saveImage } from "./storage/files/assetPersistence";

import { selectSingleFile, sleep } from "./util";
import { alertError, alertNormal, alertStore } from "./alert";
import { AppendableBuffer, downloadFile, readImage } from "./globalApi.svelte";
import { language } from "src/lang";
import { reencodeImage } from "./process/files/inlays";
import { PngChunk } from "./pngChunk";
import { getSqlStorage } from "./storage/sql/sqlStorageFactory";
import { refreshActivePersona } from "./storage/sql/activePersona.svelte";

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
  await refreshActivePersona(storage);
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
    alertError("No active persona found");
    return;
  }

  if (!persona.name || !persona.personaPrompt) {
    alertError("username or persona prompt is empty");
    return;
  }

  let img: Uint8Array;
  if (!persona.icon) {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");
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

  img = (await PngChunk.write(await reencodeImage(img), {
    persona: Buffer.from(JSON.stringify(card)).toString("base64"),
  })) as Uint8Array;

  alertStore.set({
    type: "wait",
    msg: "Loading... (Writing)",
  });

  await sleep(10);
  await downloadFile(
    `${persona.name.replace(/[<>:"/\\|?*\.\,]/g, "")}_export.png`,
    img,
  );

  alertNormal(language.successExport);
}

export async function importUserPersona() {
  try {
    const v = await selectSingleFile(["png"]);
    if (!v) return;

    const readGenerator = PngChunk.readGenerator(v.data);
    let decoded: string | undefined;

    for await (const chunk of readGenerator) {
      if (
        chunk &&
        !(chunk instanceof AppendableBuffer) &&
        chunk.key === "persona"
      ) {
        decoded = chunk.value;
        break;
      }
    }

    if (!decoded) {
      alertError(language.errors.noData);
      return;
    }
    const data: PersonaCard = JSON.parse(
      Buffer.from(decoded, "base64").toString("utf-8"),
    );
    if (data.name && data.personaPrompt) {
      const storage = await getSqlStorage();
      const created = await storage.persona.create(data.name);
      await created.update({
        icon: await saveImage(await reencodeImage(v.data)),
        personaPrompt: data.personaPrompt,
        note: data.note,
      });
      alertNormal(language.successImport);
    } else alertError(language.errors.noData);
  } catch (error) {
    alertError(error);
    return;
  }
}
