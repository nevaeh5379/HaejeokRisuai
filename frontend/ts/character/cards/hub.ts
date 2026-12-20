import {
  alertError,
  alertRisuServiceTOS,
  alertStore,
  alertWait,
} from "../../gui/alert";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { changeChar } from "../operations";
import { openURL, VirtualWriter } from "../../core/globalApi.svelte";
import { showRealmInfoStore } from "../../realm/realmStore";
import { checkCharOrder } from "../order";
import { exportCharacterCard } from "./export";
import { importCharacterCardSpec, importCharacterProcess } from "./import";
import {
  canAccessRealmCreator,
  fetchRealmInfo,
  getHubResources,
} from "./hubApi";
import type { CharacterCardV3 } from "@risuai/ccardlib";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

export const getRealmInfo = async (realmPath: string) => {
  const url = new URL(location.href);
  url.searchParams.delete("realm");
  window.history.pushState(null, "", url.toString());

  try {
    const realmInfo = await fetchRealmInfo(realmPath);
    if (!(await canAccessRealmCreator(realmInfo.creator))) return;

    showRealmInfoStore.set(realmInfo);
  } catch (error) {
    alertError(error);
  }
};

export async function shareRisuHub2(
  char: character,
  arg: {
    nsfw: boolean;
    tag: string;
    license: string;
    anon: boolean;
    update: boolean;
  },
) {
  try {
    char = safeStructuredClone(char);
    char.license = arg.license;
    const tagList = arg.tag.split(",");

    if (arg.nsfw) tagList.push("nsfw");

    alertWait("Uploading...");

    const tags = tagList.filter((v, i) => {
      return !!v && tagList.indexOf(v) === i;
    });
    char.tags = tags;

    const writer = new VirtualWriter();
    await exportCharacterCard(char, "png", { writer: writer });
    const dat =
      Buffer.from(writer.buf.buffer).toString("base64") + "&" + "rt.png";

    openURL(
      `https://realm.risuai.net/hub/realm/upload#filedata=${encodeURIComponent(dat)}`,
    );
    return;
  } catch (error) {
    alertError(error);
  }
}

export async function downloadRisuHub(
  id: string,
  arg: {
    forceRedirect?: boolean;
    creator?: string;
  } = {},
) {
  try {
    let creator = arg.creator;
    if (!creator) {
      try {
        const realmInfo = await fetchRealmInfo(id);
        creator = realmInfo.creator;
      } catch (error) {
        alertError(error);
        return;
      }
    }

    if (!(await canAccessRealmCreator(creator))) return;

    if (!arg.forceRedirect) {
      if (!(await alertRisuServiceTOS())) return;

      alertStore.set({
        type: "wait",
        msg: "Downloading...",
      });
    }
    const res = await fetch(
      "https://realm.risuai.net/api/v1/download/dynamic/" + id + "?cors=true",
      {
        headers: {
          "x-risu-api-version": "4",
        },
      },
    );
    if (res.status !== 200) {
      alertError(await res.text());
      return;
    }

    if (
      res.headers.get("content-type") === "image/png" ||
      res.headers.get("content-type") === "application/zip" ||
      res.headers.get("content-type") === "application/charx"
    ) {
      const sql = await getSqlStorage();
      const lightningRealmImport = await sql.setting.get(
        "lightningRealmImport",
      );
      if (
        res.headers.get("content-type") === "application/zip" ||
        res.headers.get("content-type") === "application/charx"
      ) {
        await importCharacterProcess({
          name: "realm.charx",
          data: new Uint8Array(await res.arrayBuffer()),
          lightningRealmImport,
        });
      } else {
        await importCharacterProcess({
          name: "realm.png",
          data: new Uint8Array(await res.arrayBuffer()),
          lightningRealmImport,
        });
      }

      await checkCharOrder();
      const count = await sql.character.count();
      const goCharacterOnImport = await sql.setting.get("goCharacterOnImport");
      if (count > 0 && (goCharacterOnImport || arg.forceRedirect)) {
        void changeChar(count - 1);
      }
      return;
    }

    const result = await res.json();
    const data: CharacterCardV3 = result.card;
    const img: string = result.img;

    data.data.extensions.risuRealmImportId = id;

    await importCharacterCardSpec(data, await getHubResources(img), "hub");
    await checkCharOrder();
    const sql = await getSqlStorage();
    const count = await sql.character.count();
    const goCharacterOnImport = await sql.setting.get("goCharacterOnImport");
    if (count > 0 && (goCharacterOnImport || arg.forceRedirect)) {
      void changeChar(count - 1);
      alertStore.set({
        type: "none",
        msg: "",
      });
    }
  } catch (error) {
    console.error(error);
    if (error instanceof Error) console.log(error.stack);
    alertError("Error while importing");
  }
}
