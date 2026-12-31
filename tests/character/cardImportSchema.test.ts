import { describe, expect, it } from "vitest";
import {
  charaCardV3Schema,
  importedCardSchema,
  rccCardMetaDataSchema,
  specCardSchema,
} from "../../frontend/ts/character/cards/importTypes";

function makeBaseCardData() {
  return {
    name: "Alice",
    description: "Desc",
    personality: "Kind",
    scenario: "Village",
    first_mes: "Hello!",
    mes_example: "",
    creator_notes: "",
    system_prompt: "",
    post_history_instructions: "",
    alternate_greetings: [],
    tags: ["fantasy"],
    creator: "Author",
    character_version: "1.0",
    extensions: {},
  };
}

const SAMPLE_V3_CARD_JSON = JSON.stringify({
  spec: "chara_card_v3",
  spec_version: "3.0",
  name: "Top-level mirror ignored",
  unknown_root_key: true,
  data: {
    ...makeBaseCardData(),
    nickname: null,
    creator_notes_multilingual: { ko: "설명" },
    unknown_data_key: "ignored",
    character_book: {
      name: null,
      extensions: { extra_st_key: 123 },
      entries: [
        {
          keys: ["hello"],
          content: "world",
          enabled: true,
          insertion_order: 10,
          secondary_keys: null,
          priority: null,
          extensions: { display_index: 0, risu_case_sensitive: true },
        },
      ],
    },
    extensions: {
      moduleSubModel: "sub",
      depth_prompt: { depth: 4, prompt: "stay in character" },
      chub: { id: 42 },
      risuai: {
        virtualscript: "",
        prebuiltAssetCommand: "",
        additionalText: "extra",
        lowLevelAccess: false,
        extra_future_key: "ignored",
      },
    },
    assets: [{ type: "icon", uri: "ccdefault:", name: "main", ext: "png" }],
  },
});

describe("character card v2/v3 Zod schemas", () => {
  it("parses a v3 card via JSON.parse, strips unknown keys, and allows nullish optional fields", () => {
    const card = charaCardV3Schema.parse(JSON.parse(SAMPLE_V3_CARD_JSON));
    expect(card.spec).toBe("chara_card_v3");
    expect(card.data.name).toBe("Alice");
    expect(card.data.nickname).toBeNull();
    expect(card.data.extensions.moduleSubModel).toBe("sub");
    expect("chub" in card.data.extensions).toBe(false);
    expect("depth_prompt" in card.data.extensions).toBe(false);
    expect(card.data.extensions.risuai?.additionalText).toBe("extra");
    expect(card.data.extensions.risuai?.prebuiltAssetCommand).toBe("");
    expect(card.data.character_book?.name).toBeNull();
    expect(card.data.character_book?.entries).toHaveLength(1);
    expect(card.data.character_book?.entries[0]?.keys).toEqual(["hello"]);
    expect(
      card.data.character_book?.entries[0]?.extensions.risu_case_sensitive,
    ).toBe(true);
    expect(card.data.assets).toHaveLength(1);
  });
});

describe("character card v2/v3 rejection and v2 parsing", () => {
  it("rejects non-v3 objects and incomplete lorebook entries in charaCardV3Schema", () => {
    const v2Text = JSON.stringify({
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: makeBaseCardData(),
    });
    expect(() => charaCardV3Schema.parse(JSON.parse(v2Text))).toThrow();

    const incompleteLorebook = JSON.stringify({
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: {
        ...makeBaseCardData(),
        character_book: {
          extensions: {},
          entries: [{ keys: ["incomplete"], content: "missing required" }],
        },
      },
    });
    expect(() =>
      charaCardV3Schema.parse(JSON.parse(incompleteLorebook)),
    ).toThrow();
  });

  it("parses v2 cards and strips top-level legacy mirror fields", () => {
    const v2Text = JSON.stringify({
      spec: "chara_card_v2",
      spec_version: "2.0",
      name: "Mirror Name",
      description: "Mirror Desc",
      data: {
        ...makeBaseCardData(),
        character_book: null,
        extensions: {
          risuRealmImportId: "realm-1",
          risuai: { utilityBot: true, prebuiltAssetCommand: true },
        },
      },
    });

    const parsed = specCardSchema.parse(JSON.parse(v2Text));
    expect(parsed.spec).toBe("chara_card_v2");
    expect(parsed.data.name).toBe("Alice");
    expect(parsed.data.character_book).toBeNull();
    expect(parsed.data.extensions.risuRealmImportId).toBe("realm-1");
    expect(parsed.data.extensions.risuai?.utilityBot).toBe(true);
    expect(parsed.data.extensions.risuai?.prebuiltAssetCommand).toBe(true);
  });
});

describe("importedCardSchema and RCC metadata schemas", () => {
  it("distinguishes legacy cards and fails fast on broken spec cards", () => {
    const legacyWithFields = JSON.stringify({
      name: "Legacy",
      description: "Old desc",
      first_mes: "Hello",
      avatar: "none",
      talkativeness: "0.5",
    });
    const parsedLegacy = importedCardSchema.parse(JSON.parse(legacyWithFields));
    expect("data" in parsedLegacy).toBe(false);
    if (!("data" in parsedLegacy)) {
      expect(parsedLegacy.name).toBe("Legacy");
      expect(parsedLegacy.first_mes).toBe("Hello");
    }

    const emptyLegacy = importedCardSchema.parse(JSON.parse("{}"));
    expect("data" in emptyLegacy).toBe(false);

    const brokenV3 = JSON.stringify({
      spec: "chara_card_v3",
      data: { name: 12345 },
    });
    expect(() => importedCardSchema.parse(JSON.parse(brokenV3))).toThrow();
  });

  it("parses RCC metadata via JSON.parse", () => {
    expect(
      rccCardMetaDataSchema.parse(JSON.parse('{"usePassword":true}')),
    ).toEqual({
      usePassword: true,
    });
  });
});
