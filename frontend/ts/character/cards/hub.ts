import { z } from "zod";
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
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

/** Zod schema for one v3 lorebook entry. v3 loreBook 엔트리 하나의 Zod 스키마. */
const lorebookEntrySchema = z.object({
  keys: z
    .array(z.string())
    .nullish()
    .transform((v) => v ?? []),
  content: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  extensions: z
    .record(z.string(), z.unknown())
    .nullish()
    .transform((v) => v ?? {}),
  enabled: z
    .boolean()
    .nullish()
    .transform((v) => v ?? true),
  insertion_order: z
    .number()
    .nullish()
    .transform((v) => v ?? 0),
  use_regex: z
    .boolean()
    .nullish()
    .transform((v) => v ?? false),
  case_sensitive: z
    .boolean()
    .nullish()
    .transform((v) => v ?? undefined),
  name: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  priority: z
    .number()
    .nullish()
    .transform((v) => v ?? undefined),
  id: z
    .number()
    .nullish()
    .transform((v) => v ?? undefined),
  comment: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  selective: z
    .boolean()
    .nullish()
    .transform((v) => v ?? undefined),
  secondary_keys: z
    .array(z.string())
    .nullish()
    .transform((v) => v ?? undefined),
  position: z
    .enum(["before_char", "after_char"])
    .nullish()
    .transform((v) => v ?? undefined),
  constant: z
    .boolean()
    .nullish()
    .transform((v) => v ?? undefined),
});

/** Zod schema for a v3 character card. v3 캐릭터 카드의 Zod 스키마. */
const characterCardV3Schema = z.object({
  spec: z.literal("chara_card_v3"),
  spec_version: z.literal("3.0"),
  data: z.object({
    name: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    description: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    tags: z
      .array(z.string())
      .nullish()
      .transform((v) => v ?? []),
    creator: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    character_version: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    mes_example: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    extensions: z
      .record(z.string(), z.unknown())
      .nullish()
      .transform((v) => v ?? {}),
    system_prompt: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    post_history_instructions: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    first_mes: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    alternate_greetings: z
      .array(z.string())
      .nullish()
      .transform((v) => v ?? []),
    personality: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    scenario: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    creator_notes: z
      .string()
      .nullish()
      .transform((v) => v ?? ""),
    character_book: z
      .object({
        name: z
          .string()
          .nullish()
          .transform((v) => v ?? undefined),
        description: z
          .string()
          .nullish()
          .transform((v) => v ?? undefined),
        scan_depth: z
          .number()
          .nullish()
          .transform((v) => v ?? undefined),
        token_budget: z
          .number()
          .nullish()
          .transform((v) => v ?? undefined),
        recursive_scanning: z
          .boolean()
          .nullish()
          .transform((v) => v ?? undefined),
        extensions: z
          .record(z.string(), z.unknown())
          .nullish()
          .transform((v) => v ?? {}),
        entries: z
          .array(lorebookEntrySchema)
          .nullish()
          .transform((v) => v ?? []),
      })
      .nullish()
      .transform((v) => v ?? undefined),
    assets: z
      .array(
        z.object({
          type: z.string(),
          uri: z.string(),
          name: z.string(),
          ext: z.string(),
        }),
      )
      .nullish()
      .transform((v) => v ?? undefined),
    nickname: z
      .string()
      .nullish()
      .transform((v) => v ?? undefined),
    creator_notes_multilingual: z
      .record(z.string(), z.string())
      .nullish()
      .transform((v) => v ?? undefined),
    source: z
      .array(z.string())
      .nullish()
      .transform((v) => v ?? undefined),
    group_only_greetings: z
      .array(z.string())
      .nullish()
      .transform((v) => v ?? []),
    creation_date: z
      .number()
      .nullish()
      .transform((v) => v ?? undefined),
    modification_date: z
      .number()
      .nullish()
      .transform((v) => v ?? undefined),
  }),
});

/** Zod schema for a hub JSON download response. 허브 JSON 다운로드 응답의 Zod 스키마. */
const hubDownloadSchema = z.object({
  card: characterCardV3Schema,
  img: z.string(),
});

export const getRealmInfo = async (realmPath: string) => {
  const url = new URL(location.href);
  url.searchParams.delete("realm");
  window.history.pushState(null, "", url.toString());

  try {
    const realmInfo = await fetchRealmInfo(realmPath);
    if (!(await canAccessRealmCreator(realmInfo.creator))) return;

    showRealmInfoStore.set(realmInfo);
  } catch (error) {
    void alertError(error);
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
    const sharedChar = safeStructuredClone(char);
    sharedChar.license = arg.license;
    const tagList = arg.tag.split(",");

    if (arg.nsfw) tagList.push("nsfw");

    alertWait("Uploading...");

    const tags = tagList.filter((v, i) => {
      return !!v && tagList.indexOf(v) === i;
    });
    sharedChar.tags = tags;

    const writer = new VirtualWriter();
    await exportCharacterCard(sharedChar, "png", { writer: writer });
    const dat =
      Buffer.from(writer.buf.buffer).toString("base64") + "&" + "rt.png";

    openURL(
      `https://realm.risuai.net/hub/realm/upload#filedata=${encodeURIComponent(dat)}`,
    );
    return;
  } catch (error) {
    void alertError(error);
  }
}

/**
 * Resolves the realm creator for a hub id, null when the lookup fails.
 * 허브 ID의 작성자를 확인하며, 조회 실패 시 null을 반환함.
 */
async function resolveHubCreator(
  id: string,
  creator: string | undefined,
): Promise<string | undefined | null> {
  if (creator) return creator;
  try {
    const realmInfo = await fetchRealmInfo(id);
    return realmInfo.creator;
  } catch (error) {
    void alertError(error);
    return null;
  }
}

/** True when the response carries a binary card payload.
 * 응답이 바이너리 카드 페이로드를 담고 있으면 true. */
function isBinaryCardResponse(res: Response): boolean {
  const contentType = res.headers.get("content-type");
  return (
    contentType === "image/png" ||
    contentType === "application/zip" ||
    contentType === "application/charx"
  );
}

/**
 * After an import, selects the newest character when configured to do so.
 * 가져오기 후 설정에 따라 최신 캐릭터를 선택함.
 */
async function followCharacterImport(
  sql: ISqlStorage,
  forceRedirect?: boolean,
): Promise<void> {
  const count = await sql.character.count();
  const goCharacterOnImport = await sql.setting.get("goCharacterOnImport");
  if (count > 0 && (goCharacterOnImport || forceRedirect)) {
    void changeChar(count - 1);
  }
}

/**
 * Imports a binary hub download into storage.
 * 바이너리 허브 다운로드를 저장소에 가져옵니다.
 */
async function importBinaryHubCard(
  res: Response,
  forceRedirect?: boolean,
): Promise<void> {
  const contentType = res.headers.get("content-type");
  const data = new Uint8Array(await res.arrayBuffer());
  const sql = await getSqlStorage();
  const lightningRealmImport = await sql.setting.get("lightningRealmImport");
  const name = contentType === "image/png" ? "realm.png" : "realm.charx";
  await importCharacterProcess({ name, data, lightningRealmImport });

  await checkCharOrder();
  await followCharacterImport(sql, forceRedirect);
}

/**
 * Imports a JSON hub card response into storage.
 * JSON 허브 카드 응답을 저장소에 가져옵니다.
 */
async function importJsonHubCard(
  parsed: unknown,
  id: string,
  forceRedirect?: boolean,
): Promise<void> {
  const download = hubDownloadSchema.parse(parsed);
  const data = download.card;
  data.data.extensions.risuRealmImportId = id;

  await importCharacterCardSpec(
    data,
    await getHubResources(download.img),
    "hub",
  );
  await checkCharOrder();
  const sql = await getSqlStorage();
  const count = await sql.character.count();
  const goCharacterOnImport = await sql.setting.get("goCharacterOnImport");
  if (count > 0 && (goCharacterOnImport || forceRedirect)) {
    void changeChar(count - 1);
    alertStore.set({
      type: "none",
      msg: "",
    });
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
    const creator = await resolveHubCreator(id, arg.creator);
    if (creator === null) return;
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
      void alertError(await res.text());
      return;
    }

    if (isBinaryCardResponse(res)) {
      await importBinaryHubCard(res, arg.forceRedirect);
      return;
    }

    const parsed: unknown = await res.json();
    await importJsonHubCard(parsed, id, arg.forceRedirect);
  } catch (error) {
    console.error(error);
    if (error instanceof Error) console.log(error.stack);
    void alertError("Error while importing");
  }
}
