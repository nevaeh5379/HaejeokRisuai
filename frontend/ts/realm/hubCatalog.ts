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

/**
 * Normalizes an optional nullable string field from the hub DB into `string | undefined`.
 * 허브 DB의 선택적 nullable 문자열 필드를 `string | undefined`로 정규화함.
 */
const nullableOptionalString = z
  .string()
  .nullish()
  .transform((v) => v ?? undefined);

/**
 * Zod schema for a single RisuRealm catalog card entry matching `sv.risuai.xyz`.
 * Keeps core fields strict while handling known server quirks: empty `viewScreen`,
 * lowercase `haslore`, omitted `hot`, numeric `hidden`, and nullable optional DB columns.
 * `sv.risuai.xyz` 응답 규격에 맞춘 단일 RisuRealm 카탈로그 카드 Zod 스키마.
 * 핵심 필드는 엄격하게 유지하되, 빈 `viewScreen`, 소문자 `haslore`, 누락되는 `hot`,
 * 숫자형 `hidden`, null 가능한 선택 DB 컬럼만 선별적으로 처리함.
 */
export const hubTypeSchema: z.ZodType<hubType> = z
  .strictObject({
    name: z.string(),
    desc: z.string(),
    download: z.union([z.string(), z.number()]).transform(String),
    id: z.string(),
    img: z.string(),
    tags: z.array(z.string()),
    viewScreen: z
      .enum(["none", "emotion", "imggen", ""])
      .transform((v): hubType["viewScreen"] => (v === "" ? "none" : v)),
    hasLore: z.boolean().optional(),
    haslore: z.boolean().optional(),
    hasEmotion: z.boolean(),
    hasAsset: z.boolean(),
    creator: nullableOptionalString,
    creatorName: nullableOptionalString,
    hot: z.number().default(0),
    license: z.string(),
    authorname: nullableOptionalString,
    original: nullableOptionalString,
    type: z.string(),
    hidden: z
      .union([z.boolean(), z.number()])
      .nullish()
      .transform((v) => (v == null ? undefined : Boolean(v))),
  })
  .transform(({ haslore, hasLore, ...rest }): hubType => ({
    ...rest,
    hasLore: hasLore ?? haslore ?? false,
  }));

const rawHubCardEntrySchema = z.looseObject({});

/**
 * Parses an array of raw hub card payloads entry-by-entry so one malformed
 * entry never discards the entire page, while logging validation failures.
 * 원본 허브 카드 배열을 항목별로 파싱해, 하나의 비정상 항목 때문에 전체
 * 페이지가 버려지지 않도록 하되 검증 실패는 경고 로그로 남김.
 *
 * @param items - Raw card entries from the hub response. 허브 응답의 원본 카드 항목 배열.
 * @returns Validated hub cards. 검증된 허브 카드 목록.
 */
function parseHubCards(items: readonly object[]): hubType[] {
  const cards: hubType[] = [];
  for (const item of items) {
    const parsed = hubTypeSchema.safeParse(item);
    if (parsed.success) {
      cards.push(parsed.data);
    } else {
      console.warn(
        "[hubCatalog] Dropped invalid hub card entry",
        parsed.error.issues,
      );
    }
  }
  return cards;
}

const hubCardListSchema = z
  .array(rawHubCardEntrySchema)
  .transform((items): hubType[] => parseHubCards(items));

const hubListResponseSchema = z.union([
  hubCardListSchema,
  z.strictObject({
    additionalHTML: z.string().nullish(),
    cards: hubCardListSchema.nullish(),
  }),
]);

/**
 * Labels the runtime platform for the hub request header.
 * 허브 요청 헤더용 런타임 플랫폼 라벨.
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
    if (!parsedResult.success) {
      console.warn(
        "[hubCatalog] Invalid hub list response",
        parsedResult.error.issues,
      );
      return [];
    }
    const result = parsedResult.data;
    const sql = await getSqlStorage();
    const blockedRealmCreators =
      (await sql.setting.get("blockedRealmCreators")) ?? [];
    if (Array.isArray(result)) {
      return filterBlockedRealmCards(result, blockedRealmCreators);
    }
    hubAdditionalHTML = result.additionalHTML || hubAdditionalHTML;
    return filterBlockedRealmCards(result.cards ?? [], blockedRealmCreators);
  } catch (error) {
    console.error("[hubCatalog] Failed to fetch hub catalog", error);
    return [];
  }
}
