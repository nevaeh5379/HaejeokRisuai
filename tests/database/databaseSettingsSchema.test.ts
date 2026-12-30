import { describe, expect, it } from "vitest";
import { presetSchema } from "@risuai/protocol/domain/presetSchema.ts";
import { prebuiltPresets } from "../../frontend/ts/process/templates/templates";
import {
  createDefaultDatabaseSettings,
  databaseSettingsSchema,
} from "../../frontend/ts/storage/database/databaseSettingsSchema";
import { legacyDatabaseSchema } from "../../frontend/ts/storage/database/legacyDatabaseSchema";
import { normalizeDatabaseDefaults } from "../../frontend/ts/storage/database/databaseDefaults";

describe("databaseSettingsSchema", () => {
  it("builds complete DatabaseSettings defaults without throwing", () => {
    const defaults = createDefaultDatabaseSettings();
    expect(defaults.apiType).toBe("gemini-3-flash-preview");
    expect(defaults.language).toBe("en");
    expect(defaults.temperature).toBe(80);
    expect(defaults.maxContext).toBe(4000);
    expect(defaults.maxResponse).toBe(500);
    expect(defaults.sdProvider).toBe("");
    expect(defaults.sdConfig.width).toBe(512);
    expect(defaults.NAIImgConfig.width).toBe(1024);
    expect(defaults.NAIImgConfig.v4_prompt.use_order).toBe(true);
    expect(defaults.hypaV3Presets.length).toBeGreaterThan(0);
    expect(defaults.hotkeys.length).toBeGreaterThan(0);
    expect(defaults.loreBook.length).toBe(1);
    expect(defaults.localBackupDatabasePageRecords).toBe(128);
  });

  it("parses multi-domain settings objects cleanly with defaults for omitted keys", () => {
    const parsed = databaseSettingsSchema.parse({
      language: "ko",
      sdProvider: "webui",
      openrouterKey: "sk-test",
      useChatIllustrations: true,
      lowSpecMode: true,
    });
    expect(parsed.language).toBe("ko");
    expect(parsed.sdProvider).toBe("webui");
    expect(parsed.openrouterKey).toBe("sk-test");
    expect(parsed.useChatIllustrations).toBe(true);
    expect(parsed.lowSpecMode).toBe(true);
    expect(parsed.temperature).toBe(80);
    expect(parsed.swipe).toBe(true);
  });

  it("rejects unknown keys strictly", () => {
    expect(() =>
      databaseSettingsSchema.parse({ unexpectedKey: 123 }),
    ).toThrow();
  });

  it("normalizes a legacyDatabaseSchema snapshot without throwing", () => {
    const snapshot = legacyDatabaseSchema.parse({});
    normalizeDatabaseDefaults(snapshot);
    expect(snapshot.formatingOrder).toContain("personaPrompt");
    expect(snapshot.loreBook.length).toBeGreaterThan(0);
    expect(snapshot.personas.length).toBeGreaterThan(0);
    expect(snapshot.botPresets.length).toBeGreaterThan(0);
    expect(snapshot.hotkeys.length).toBeGreaterThan(0);
  });
});

describe("prebuiltPresets", () => {
  it("parses all prebuilt presets cleanly after stripping non-setting metadata", () => {
    for (const preset of [
      prebuiltPresets.NAI,
      prebuiltPresets.OAI,
      prebuiltPresets.OAI2,
    ]) {
      const { name, image, openAIKey, forceReplaceUrl2, ...rawSettings } =
        preset;
      void name;
      void image;
      void openAIKey;
      void forceReplaceUrl2;
      const parsed = presetSchema.parse({
        ...rawSettings,
        openrouterSubRequestModel: rawSettings.openrouterRequestModel,
        customProxySubRequestModel: rawSettings.customProxyRequestModel,
      });
      expect(parsed.temperature).toBe(preset.temperature);
    }
  });
});
