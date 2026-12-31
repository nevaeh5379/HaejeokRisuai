import {
  decode as decodeMsgpack,
  encode as encodeMsgpack,
} from "msgpackr/index-no-eval";
import * as fflate from "fflate";
import { z } from "zod";
import { decodeRPack, encodeRPack } from "src/ts/rpack/rpack_js";
import { safeParseBoundaryValue } from "@risuai/protocol/boundaries/json.ts";
import { safeDecodeMsgpackWithSchema } from "../boundaries/misc";

import type { TranslatorPreset } from "../../../shared/protocol/domain/translatorPresets.ts";

export interface TranslatorPresetStateLike {
  translatorPrompt?: string;
  translatorMaxResponse?: number;
  translatorPresets?: Array<Partial<TranslatorPreset>>;
  translatorPresetId?: number;
}

interface EncryptedTranslatorPresetFile {
  translatorPresetVersion: 1;
  type: "translator-preset";
  preset: Uint8Array | ArrayBuffer;
}

export const defaultTranslatorPrompt =
  "You are a translator. translate the following html or text into {{slot}}. do not output anything other than the translation.";
export const translatorPresetFileExtension = "risutl";
export const translatorPresetImportExtensions = [translatorPresetFileExtension];
const translatorPresetEncryptionKey = "risutl";

const translatorPresetSchema = z.strictObject({
  name: z.string(),
  prompt: z.string(),
  maxResponse: z.number().finite(),
});

const encryptedTranslatorPresetFileSchema = z.strictObject({
  translatorPresetVersion: z.literal(1),
  type: z.literal("translator-preset"),
  preset: z.union([z.instanceof(Uint8Array), z.instanceof(ArrayBuffer)]),
});

/**
 * Converts a validated preset byte container into a `Uint8Array`.
 * 검증된 프리셋 바이트 컨테이너를 `Uint8Array`로 변환함.
 *
 * @param value - Validated byte container. 검증된 바이트 컨테이너.
 * @returns Byte view over the payload. 페이로드 바이트 뷰.
 */
function toPresetBytes(value: Uint8Array | ArrayBuffer): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

function getDefaultTranslatorPreset(
  state: TranslatorPresetStateLike,
): TranslatorPreset {
  return createTranslatorPreset("Default", {
    prompt: state.translatorPrompt ?? "",
    maxResponse: state.translatorMaxResponse ?? 1000,
  });
}

function getNormalizedTranslatorPresetName(
  name: string | undefined,
  index: number,
): string {
  if (typeof name === "string" && name.trim().length > 0) return name;

  return `Preset ${index + 1}`;
}

const CONTROL_CHAR_RANGE = "\\u0000-\\u001f";
const INVALID_FILE_NAME_CHARS = new RegExp(
  `[<>:"/\\\\|?*${CONTROL_CHAR_RANGE}]`,
  "g",
);

function sanitizeFileNamePart(value: string): string {
  const sanitized = value.replace(INVALID_FILE_NAME_CHARS, "_").trim();
  return sanitized.length > 0 ? sanitized : "preset";
}

export function createTranslatorPreset(
  name = "New Preset",
  existing: Partial<TranslatorPreset> = {},
): TranslatorPreset {
  return {
    name,
    prompt: typeof existing.prompt === "string" ? existing.prompt : "",
    maxResponse:
      typeof existing.maxResponse === "number" &&
      Number.isFinite(existing.maxResponse)
        ? existing.maxResponse
        : 1000,
  };
}

export function normalizeTranslatorPresetState<
  T extends TranslatorPresetStateLike,
>(state: T): T {
  const defaultPreset = getDefaultTranslatorPreset(state);
  const sourcePresets =
    Array.isArray(state.translatorPresets) && state.translatorPresets.length > 0
      ? state.translatorPresets
      : [defaultPreset];

  const normalizedPresets = sourcePresets.map((preset, index) =>
    createTranslatorPreset(
      getNormalizedTranslatorPresetName(preset.name, index),
      preset,
    ),
  );
  state.translatorPresets = normalizedPresets;

  const requestedId =
    typeof state.translatorPresetId === "number" &&
    Number.isInteger(state.translatorPresetId)
      ? state.translatorPresetId
      : 0;

  state.translatorPresetId = Math.min(
    Math.max(requestedId, 0),
    Math.max(normalizedPresets.length - 1, 0),
  );

  return syncCurrentTranslatorPresetToLegacyFields(state);
}

export function syncCurrentTranslatorPresetToLegacyFields<
  T extends TranslatorPresetStateLike,
>(state: T): T {
  const preset = state.translatorPresets?.[state.translatorPresetId ?? 0];
  const parsedPreset = translatorPresetSchema.safeParse(preset);

  if (!parsedPreset.success) {
    return normalizeTranslatorPresetState(state);
  }

  state.translatorPrompt = parsedPreset.data.prompt;
  state.translatorMaxResponse = parsedPreset.data.maxResponse;

  return state;
}

export function getCurrentTranslatorPresetFromState(
  state: TranslatorPresetStateLike,
): TranslatorPreset {
  const presetId =
    typeof state.translatorPresetId === "number" &&
    Number.isInteger(state.translatorPresetId)
      ? state.translatorPresetId
      : -1;
  const preset = Array.isArray(state.translatorPresets)
    ? state.translatorPresets[presetId]
    : undefined;
  const parsedPreset = translatorPresetSchema.safeParse(preset);

  if (!parsedPreset.success) {
    const normalizedState = normalizeTranslatorPresetState(state);
    const normalizedPreset =
      normalizedState.translatorPresets?.[
        normalizedState.translatorPresetId ?? 0
      ];
    const parsedNormalized = translatorPresetSchema.safeParse(normalizedPreset);
    return parsedNormalized.success
      ? parsedNormalized.data
      : getDefaultTranslatorPreset(normalizedState);
  }

  state.translatorPrompt = parsedPreset.data.prompt;
  state.translatorMaxResponse = parsedPreset.data.maxResponse;

  return parsedPreset.data;
}

const bytesSchema = z.instanceof(Uint8Array);

async function decodeRPackBytes(data: Uint8Array): Promise<Uint8Array> {
  const decoded = await decodeRPack(data);
  const parsed = safeParseBoundaryValue(decoded, bytesSchema);
  if (!parsed.success) throw new Error("Invalid translator preset file.");
  return parsed.data;
}

async function decodeEncryptedTranslatorPresetFile(
  data: Uint8Array,
): Promise<TranslatorPreset> {
  let encodedPreset: Uint8Array;
  try {
    encodedPreset = await decodeRPackBytes(data);
  } catch {
    throw new Error("Invalid translator preset file.");
  }

  let parsedContainer: ReturnType<
    typeof safeDecodeMsgpackWithSchema<
      z.infer<typeof encryptedTranslatorPresetFileSchema>
    >
  >;

  try {
    parsedContainer = safeDecodeMsgpackWithSchema(
      decodeMsgpack,
      fflate.decompressSync(encodedPreset),
      encryptedTranslatorPresetFileSchema,
    );
  } catch {
    throw new Error("Invalid translator preset file.");
  }

  if (!parsedContainer.success) {
    throw new Error("Invalid translator preset file.");
  }

  const encryptedPreset = toPresetBytes(parsedContainer.data.preset);

  let decryptedPreset: ArrayBuffer;

  try {
    const { decryptBuffer } = await import("src/ts/util/util");
    decryptedPreset = await decryptBuffer(
      encryptedPreset,
      translatorPresetEncryptionKey,
    );
  } catch {
    throw new Error("Invalid translator preset file.");
  }

  const validatedPreset = safeDecodeMsgpackWithSchema(
    decodeMsgpack,
    new Uint8Array(decryptedPreset),
    translatorPresetSchema,
  );
  if (!validatedPreset.success) {
    throw new Error("Invalid translator preset file.");
  }

  return createTranslatorPreset(
    validatedPreset.data.name.trim().length > 0
      ? validatedPreset.data.name
      : "Imported Preset",
    validatedPreset.data,
  );
}

export async function encodeTranslatorPresetFile(
  preset: TranslatorPreset,
): Promise<Uint8Array> {
  const normalizedPreset = createTranslatorPreset(
    preset.name.trim().length > 0 ? preset.name : "Preset",
    preset,
  );
  const { encryptBuffer } = await import("src/ts/util/util");
  const encryptedPreset = new Uint8Array(
    await encryptBuffer(
      encodeMsgpack(normalizedPreset),
      translatorPresetEncryptionKey,
    ),
  );
  const payload: EncryptedTranslatorPresetFile = {
    translatorPresetVersion: 1,
    type: "translator-preset",
    preset: encryptedPreset,
  };

  return await encodeRPack(fflate.compressSync(encodeMsgpack(payload)));
}

export async function decodeTranslatorPresetFile(
  data: Uint8Array,
): Promise<TranslatorPreset> {
  return await decodeEncryptedTranslatorPresetFile(data);
}

export function getTranslatorPresetDownloadName(name: string): string {
  return `translator_preset_${sanitizeFileNamePart(name)}.${translatorPresetFileExtension}`;
}
