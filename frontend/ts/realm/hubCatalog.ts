import { z } from "zod";
import { filterBlockedRealmCards } from "./realmBlocking";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { appVer } from "../core/appVersion";
import { hubURL } from "./hub";
import { isNodeServer, isTauri } from "../core/platform";

export type hubType = {
  name: string;
  desc: string;
  download: string;
  id: string;
  img: string;
  tags: string[];
  viewScreen: "none" | "emotion" | "imggen";
  hasLore: boolean;
  hasEmotion: boolean;
  hasAsset: boolean;
  creator?: string;
  creatorName?: string;
  hot: number;
  license: string;
  authorname?: string;
  original?: string;
  type: string;
  hidden?: boolean;
};

export let hubAdditionalHTML = "";

const hubTypeSchema = z.object({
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

const hubListResponseSchema = z.union([
  z.array(hubTypeSchema),
  z.object({
    additionalHTML: z.string().optional(),
    cards: z.array(hubTypeSchema).optional(),
  }),
]);

/**
 * Labels the runtime platform for the hub request header.
 * 허브 요청 헤더용 런타임 플랫폼 라벨입니다.
 */
function clientKindLabel(): string {
  if (isNodeServer) return "node";
  if (isTauri) return "tauri";
  return "web";
}

export async function getRisuHub(arg: {
  search: string;
  page: number;
  nsfw: boolean;
  sort: string;
}): Promise<hubType[]> {
  try {
    arg.search += " __shared";
    const platform = !isNodeServer && !isTauri ? "web" : "other";
    const stringArg = `search==${arg.search}&&page==${arg.page}&&nsfw==${arg.nsfw}&&sort==${arg.sort}&&web==${platform}`;
    const response = await fetch(
      `${hubURL}/realm/${encodeURIComponent(stringArg)}?cache=30`,
      {
        headers: {
          "x-risuai-info": `${appVer};${clientKindLabel()}`,
        },
      },
    );
    if (!response.ok) return [];
    const parsed: unknown = await response.json();
    const parsedResult = hubListResponseSchema.safeParse(parsed);
    if (!parsedResult.success) return [];
    const result = parsedResult.data;
    const sql = await getSqlStorage();
    const blockedRealmCreators =
      (await sql.setting.get("blockedRealmCreators")) ?? [];
    if (Array.isArray(result)) {
      return filterBlockedRealmCards(result, blockedRealmCreators);
    }
    hubAdditionalHTML = result.additionalHTML || hubAdditionalHTML;
    return filterBlockedRealmCards(result.cards ?? [], blockedRealmCreators);
  } catch {
    return [];
  }
}
