import {
  alertError,
  alertRisuServiceTOS,
  alertStore,
  alertWait,
} from "../../alert";
import { appSettings } from "../../storage/sql/settingsStorage.svelte";
import { characterListState } from "../../storage/sql/activeCharacter.svelte";
import { changeChar } from "../../characters";
import { openURL, VirtualWriter } from "../../globalApi.svelte";
import { showRealmInfoStore } from "../../realmStore";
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
    if (!canAccessRealmCreator(realmInfo.creator)) return;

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

    if (!canAccessRealmCreator(creator)) return;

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
      let db = appSettings;
      if (
        res.headers.get("content-type") === "application/zip" ||
        res.headers.get("content-type") === "application/charx"
      ) {
        await importCharacterProcess({
          name: "realm.charx",
          data: new Uint8Array(await res.arrayBuffer()),
          lightningRealmImport: db.lightningRealmImport,
        });
      } else {
        await importCharacterProcess({
          name: "realm.png",
          data: res.body,
          lightningRealmImport: db.lightningRealmImport,
        });
      }

      checkCharOrder();
      db = appSettings;
      if (
        characterListState.items.length > 0 &&
        (db.goCharacterOnImport || arg.forceRedirect)
      ) {
        const index = characterListState.items.length - 1;
        void changeChar(index);
      }
      return;
    }

    const result = await res.json();
    const data: CharacterCardV3 = result.card;
    const img: string = result.img;

    data.data.extensions.risuRealmImportId = id;

    await importCharacterCardSpec(data, await getHubResources(img), "hub");
    checkCharOrder();
    const db = appSettings;
    if (
      characterListState.items.length > 0 &&
      (db.goCharacterOnImport || arg.forceRedirect)
    ) {
      const index = characterListState.items.length - 1;
      void changeChar(index);
      alertStore.set({
        type: "none",
        msg: "",
      });
    }
  } catch (error) {
    console.error(error);
    console.log(error.stack);
    alertError("Error while importing");
  }
}
