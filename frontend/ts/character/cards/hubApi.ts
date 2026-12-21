import * as m from "src/paraglide/messages";
import { z } from "zod";
import { alertNormal } from "../../gui/alert";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { isRealmCreatorBlocked } from "../../realm/realmBlocking";
import { hubURL } from "../../realm/hub";
import type { hubType } from "../../realm/hubCatalog";

/** Zod schema validating a realm info response. Realm 정보 응답을 검증하는 Zod 스키마입니다. */
const hubInfoSchema = z.object({
  name: z.string(),
  desc: z.string(),
  download: z.string(),
  id: z.string(),
  img: z.string(),
  tags: z.array(z.string()),
  viewScreen: z.enum(["none", "emotion", "imggen"]),
  hasLore: z.boolean(),
  hasEmotion: z.boolean(),
  hasAsset: z.boolean(),
  creator: z.string().optional(),
  creatorName: z.string().optional(),
  hot: z.number(),
  license: z.string(),
  authorname: z.string().optional(),
  original: z.string().optional(),
  type: z.string(),
  hidden: z.boolean().optional(),
});

export async function fetchRealmInfo(realmPath: string): Promise<hubType> {
  const res = await fetch(`${hubURL}/hub/info/${realmPath}`);
  if (res.status !== 200) throw new Error(await res.text());

  return hubInfoSchema.parse(await res.json());
}

export async function canAccessRealmCreator(
  creator?: string,
): Promise<boolean> {
  const sql = await getSqlStorage();
  const blockedCreators =
    (await sql.setting.get("blockedRealmCreators")) ?? [];
  if (isRealmCreatorBlocked(blockedCreators, creator)) {
    alertNormal(m.realmCreatorBlocked());
    return false;
  }

  return true;
}

export async function getHubResources(id: string) {
  const res = await fetch(`${hubURL}/resource/${id}`);
  if (res.status !== 200) throw new Error(await res.text());

  return Buffer.from(await res.arrayBuffer());
}
