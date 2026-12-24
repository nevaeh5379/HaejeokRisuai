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
 * Permissive Zod schema for a single RisuRealm catalog card entry.
 * Accepts numeric/string download counts, nullable DB fields, and numeric
 * booleans returned by `sv.risuai.xyz`.
 * 단일 RisuRealm 카탈로그 카드 항목을 위한 유연한 Zod 스키마.
 * `sv.risuai.xyz`가 반환하는 숫자/문자열 다운로드 수, null 허용 DB 필드,
 * 숫자 불리언 값을 모두 수용함.
 */
export const hubTypeSchema: z.ZodType<hubType> = z.object({
  name: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  desc: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  download: z
    .union([z.string(), z.number()])
    .nullish()
    .transform((v) => (v == null ? "" : String(v))),
  id: z.string(),
  img: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  tags: z
    .array(z.string())
    .nullish()
    .transform((v) => v ?? []),
  viewScreen: z
    .string()
    .nullish()
    .transform((v): hubType["viewScreen"] =>
      v === "emotion" || v === "imggen" ? v : "none",
    ),
  hasLore: z
    .union([z.boolean(), z.number()])
    .nullish()
    .transform((v) => Boolean(v)),
  hasEmotion: z
    .union([z.boolean(), z.number()])
    .nullish()
    .transform((v) => Boolean(v)),
  hasAsset: z
    .union([z.boolean(), z.number()])
    .nullish()
    .transform((v) => Boolean(v)),
  creator: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  creatorName: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  hot: z
    .union([z.number(), z.string()])
    .nullish()
    .transform((v) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    }),
  license: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  authorname: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  original: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  type: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  hidden: z
    .union([z.boolean(), z.number()])
    .nullish()
    .transform((v) => (v == null ? undefined : Boolean(v))),
});

const hubListResponseSchema = z.union([
  z.array(z.unknown()),
  z.object({
    additionalHTML: z.string().nullish(),
    cards: z.array(z.unknown()).nullish(),
  }),
]);

/**
 * Parses an array of raw hub card payloads entry-by-entry so one malformed
 * entry never discards the entire page.
 * 원본 허브 카드 배열을 항목별로 파싱해, 하나의 비정상 항목 때문에 전체
 * 페이지가 버려지지 않도록 함.
 *
 * @param items - Raw card payloads from the hub API. 허브 API의 원본 카드 배열.
 * @returns Validated hub cards. 검증된 허브 카드 목록.
 */
function parseHubCardList(items: readonly unknown[]): hubType[] {
  const cards: hubType[] = [];
  for (const item of items) {
    const parsed = hubTypeSchema.safeParse(item);
    if (parsed.success) {
      cards.push(parsed.data);
    }
  }
  return cards;
}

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
    if (!parsedResult.success) return [];
    const result = parsedResult.data;
    const sql = await getSqlStorage();
    const blockedRealmCreators =
      (await sql.setting.get("blockedRealmCreators")) ?? [];
    if (Array.isArray(result)) {
      return filterBlockedRealmCards(
        parseHubCardList(result),
        blockedRealmCreators,
      );
    }
    hubAdditionalHTML = result.additionalHTML || hubAdditionalHTML;
    return filterBlockedRealmCards(
      parseHubCardList(result.cards ?? []),
      blockedRealmCreators,
    );
  } catch {
    return [];
  }
}
