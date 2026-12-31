import { expect, test } from "vitest";
import {
  parseImportedPreset,
  type ImportedPresetFile,
} from "../../../frontend/ts/storage/presets/presetImport.ts";

interface SillyTavernPresetFixture {
  prompt_order: Array<{
    order: Array<{ enabled: boolean; identifier: string }>;
    extra_group_key: string;
  }>;
  prompts: Array<{
    identifier: string;
    content: string;
    role: string;
    extra?: number;
  }>;
  assistant_prefill: string;
  temperature: number;
  frequency_penalty: number;
  presence_penalty: number;
  top_p: number;
  extra_third_party_key: { nested: boolean };
}

interface RisuPresetFixture {
  name: string;
  temperature: number;
  maxResponse: number;
  promptTemplate: null;
}

interface InvalidPresetFixture {
  presetVersion: number;
  parameters: string;
}

type PresetFixturePayload =
  | typeof naiPresetJson
  | SillyTavernPresetFixture
  | RisuPresetFixture
  | InvalidPresetFixture;

/**
 * Builds an imported preset file containing JSON data.
 * JSON 데이터를 담은 가져온 프리셋 파일을 만듦.
 *
 * @param name - File name with extension. 확장자를 포함한 파일 이름.
 * @param value - JSON-serializable payload. JSON 직렬화 가능한 페이로드.
 * @returns Imported preset file descriptor. 가져온 프리셋 파일 정보.
 */
function jsonPresetFile(
  name: string,
  value: PresetFixturePayload,
): ImportedPresetFile {
  return {
    name,
    data: new Uint8Array(Buffer.from(JSON.stringify(value), "utf-8")),
  };
}

const naiPresetJson = {
  presetVersion: 3,
  name: "NAI Sample",
  phrase_weights: ["ignored"],
  parameters: {
    repetition_penalty_presence: 0.4,
    temperature: 0.7,
    max_length: 120,
    top_k: 40,
    top_p: 0.95,
    top_a: 0.2,
    typical_p: 0.98,
    tail_free_sampling: 0.9,
    repetition_penalty: 1.2,
    repetition_penalty_range: 1024,
    repetition_penalty_slope: 0.5,
    repetition_penalty_frequency: 0.1,
    cfg_scale: 1.5,
    mirostat_lr: 2,
    mirostat_tau: 3,
    extra_third_party_parameter: true,
  },
};

test("imports a NAI preset JSON payload", async () => {
  const preset = await parseImportedPreset(
    jsonPresetFile("nai-preset.json", naiPresetJson),
  );

  expect(preset.name).toBe("NAI Sample");
  expect(preset.temperature).toBeCloseTo(70);
  expect(preset.maxResponse).toBe(120);
  expect(preset.PresensePenalty).toBeCloseTo(40);
  expect(preset.NAISettings?.topK).toBe(40);
  expect(preset.NAISettings?.topP).toBe(0.95);
  expect(preset.NAISettings?.cfg_scale).toBe(1.5);
  expect(preset.NAISettings?.mirostat_lr).toBe(2);
  expect(preset.NAISettings?.mirostat_tau).toBe(3);
  expect(preset).not.toHaveProperty("phrase_weights");
});

test("imports a SillyTavern preset JSON payload and strips extra keys", async () => {
  const stJson = {
    prompt_order: [
      {
        order: [
          { enabled: true, identifier: "main" },
          { enabled: true, identifier: "jailbreak" },
          { enabled: false, identifier: "charDescription" },
          { enabled: true, identifier: "chatHistory" },
          { enabled: true, identifier: "custom_note" },
        ],
        extra_group_key: "ignored",
      },
    ],
    prompts: [
      { identifier: "main", content: "MAIN", role: "system", extra: 1 },
      { identifier: "jailbreak", content: "JAIL", role: "assistant" },
      { identifier: "charDescription", content: "DESC", role: "user" },
      { identifier: "chatHistory", content: "", role: "user" },
      { identifier: "custom_note", content: "NOTE", role: "char" },
    ],
    assistant_prefill: "prefill",
    temperature: 0.5,
    frequency_penalty: 0.2,
    presence_penalty: 0.3,
    top_p: 0.9,
    extra_third_party_key: { nested: true },
  };

  const preset = await parseImportedPreset(
    jsonPresetFile("st-preset.preset", stJson),
  );

  expect(preset.name).toBe("Imported ST Preset");
  expect(preset.temperature).toBeCloseTo(50);
  expect(preset.frequencyPenalty).toBeCloseTo(20);
  expect(preset.PresensePenalty).toBeCloseTo(21);
  expect(preset.top_p).toBe(0.9);
  expect(preset.promptTemplate).toEqual([
    { type: "plain", type2: "main", text: "MAIN", role: "system" },
    { type: "jailbreak", type2: "normal", text: "JAIL", role: "bot" },
    { type: "chat", rangeStart: 0, rangeEnd: "end" },
    { type: "plain", type2: "normal", text: "NOTE", role: "bot" },
    { type: "postEverything" },
    {
      type: "plain",
      type2: "main",
      text: "{{#if {{prefill_supported}}}}prefill{{/if}}",
      role: "bot",
    },
  ]);
  expect(preset).not.toHaveProperty("extra_third_party_key");
});

test("imports a RisuAI preset JSON payload", async () => {
  const preset = await parseImportedPreset(
    jsonPresetFile("risu-preset.json", {
      name: "Risu Sample",
      temperature: 55,
      maxResponse: 321,
      promptTemplate: null,
    }),
  );

  expect(preset.name).toBe("Risu Sample");
  expect(preset.temperature).toBe(55);
  expect(preset.maxResponse).toBe(321);
});

test("rejects malformed JSON input", async () => {
  const file: ImportedPresetFile = {
    name: "broken.json",
    data: new Uint8Array(Buffer.from("{not-json", "utf-8")),
  };

  await expect(parseImportedPreset(file)).rejects.toThrow();
});

test("rejects objects that match no preset format", async () => {
  await expect(
    parseImportedPreset(
      jsonPresetFile("invalid.json", {
        presetVersion: 3,
        parameters: "not-an-object",
      }),
    ),
  ).rejects.toThrow();
});
