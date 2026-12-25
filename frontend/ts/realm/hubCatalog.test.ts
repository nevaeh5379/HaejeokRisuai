import { describe, expect, it } from "vitest";
import { hubTypeSchema } from "./hubCatalog";

interface RawHubCardFixture {
  name: string;
  desc: string;
  download: string | number;
  id: string;
  img: string;
  tags: string[];
  viewScreen: string;
  haslore?: boolean;
  hasLore?: boolean;
  hasEmotion: boolean;
  hasAsset: boolean;
  authorname?: string | null;
  creator?: string | null;
  hot?: number;
  license: string;
  hidden?: boolean | number | null;
  original?: string | null;
  type: string;
}

/**
 * Builds a minimal valid `sv.risuai.xyz` catalog card payload for tests.
 * 테스트용 최소 유효 `sv.risuai.xyz` 카탈로그 카드 페이로드를 생성함.
 */
function makeBaseCard(
  overrides: Partial<RawHubCardFixture> = {},
): RawHubCardFixture {
  return {
    name: "Test Card",
    desc: "Card description",
    download: "3.3k",
    id: "card-1",
    img: "img-hash",
    tags: ["tag1"],
    viewScreen: "",
    haslore: true,
    hasEmotion: false,
    hasAsset: true,
    authorname: null,
    creator: "creator-hash",
    license: "",
    hidden: 0,
    original: null,
    type: "normal",
    ...overrides,
  };
}

describe("hubTypeSchema", () => {
  it("normalizes sv.risuai.xyz quirks while keeping core fields strict", () => {
    const parsed = hubTypeSchema.parse(makeBaseCard());
    expect(parsed).toMatchObject({
      id: "card-1",
      name: "Test Card",
      viewScreen: "none",
      hasLore: true,
      hot: 0,
      hidden: false,
      authorname: undefined,
      original: undefined,
    });
  });

  it("coerces numeric download counts and respects explicit hasLore", () => {
    const parsed = hubTypeSchema.parse(
      makeBaseCard({
        download: 42,
        viewScreen: "emotion",
        hasLore: true,
        haslore: false,
        hot: 15,
        hidden: 1,
      }),
    );
    expect(parsed.download).toBe("42");
    expect(parsed.hasLore).toBe(true);
    expect(parsed.viewScreen).toBe("emotion");
    expect(parsed.hot).toBe(15);
    expect(parsed.hidden).toBe(true);
  });

  it("rejects entries missing required fields or with invalid viewScreen", () => {
    expect(hubTypeSchema.safeParse({ id: "only-id" }).success).toBe(false);
    expect(
      hubTypeSchema.safeParse(makeBaseCard({ viewScreen: "unknown-mode" }))
        .success,
    ).toBe(false);
  });
});
