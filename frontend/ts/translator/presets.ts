import {
  decode as decodeMsgpack,
  encode as encodeMsgpack,
} from "msgpackr/index-no-eval";
import * as fflate from "fflate";
import { z } from "zod";
import { decodeRPack, encodeRPack } from "src/ts/rpack/rpack_js.js";

import type { TranslatorPreset } from "../../../shared/protocol/domain/translatorPresets.ts";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";

export interface TranslatorPresetStateLike {
  translatorPrompt?: string;
  translatorMaxResponse?: number;
  translatorPresets?: JsonValue[] | TranslatorPreset[];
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

/**
 * Parses an unknown value into a validated translator preset, or `null`.
 * 알 수 없는 값을 검증된 번역사 프리셋으로 파싱하며, 실패 시 `null`을 반환합니다.
 */
function parseTranslatorPresetValue(value: unknown): TranslatorPreset | null {
  if (typeof value !== "object" || value === null) return null;
  if (
    !("name" in value) ||
    !("prompt" in value) ||
    !("maxResponse" in value)
  ) {
    return null;
  }
  const { name, prompt, maxResponse } = value;
  if (typeof name !== "string" || typeof prompt !== "string") return null;
  if (typeof maxResponse !== "number" || !Number.isFinite(maxResponse)) {
    return null;
  }
  return { name, prompt, maxResponse };
}

function getBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;

  if (value instanceof ArrayBuffer) return new Uint8Array(value);

  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }

  return null;
}

/**
 * Parses an unknown container into the encrypted preset byte payload, or `null`.
 * 알 수 없는 컨테이너를 암호화된 프리셋 바이트 페이로드로 파싱하며, 실패 시 `null`을 반환합니다.
 */
function parseEncryptedTranslatorPresetFile(value: unknown): Uint8Array | null {
  if (typeof value !== "object" || value === null) return null;
  if (
    !("translatorPresetVersion" in value) ||
    !("type" in value) ||
    !("preset" in value)
  ) {
    return null;
  }
  if (value.translatorPresetVersion !== 1) return null;
  if (value.type !== "translator-preset") return null;
  return getBytes(value.preset);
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
  name: unknown,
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

  const normalizedPresets = sourcePresets.map((preset, index) => {
    const normalizedPreset: JsonObject = parseJsonObject(preset) ?? {};
    return createTranslatorPreset(
      getNormalizedTranslatorPresetName(normalizedPreset.name, index),
      normalizedPreset,
    );
  });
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
  const parsedPreset = parseTranslatorPresetValue(preset);

  if (parsedPreset === null) {
    return normalizeTranslatorPresetState(state);
  }

  state.translatorPrompt = parsedPreset.prompt;
  state.translatorMaxResponse = parsedPreset.maxResponse;

  return state;
}

export function getCurrentTranslatorPresetFromState<
  T extends TranslatorPresetStateLike,
>(state: T): TranslatorPreset {
  const presetId =
    typeof state.translatorPresetId === "number" &&
    Number.isInteger(state.translatorPresetId)
      ? state.translatorPresetId
      : -1;
  const preset = Array.isArray(state.translatorPresets)
    ? state.translatorPresets[presetId]
    : undefined;
  const parsedPreset = parseTranslatorPresetValue(preset);

  if (parsedPreset === null) {
    const normalizedState = normalizeTranslatorPresetState(state);
    const normalizedPreset =
      normalizedState.translatorPresets?.[
        normalizedState.translatorPresetId ?? 0
      ];
    const parsedNormalized = parseTranslatorPresetValue(normalizedPreset);
    return parsedNormalized ?? getDefaultTranslatorPreset(normalizedState);
  }

  state.translatorPrompt = parsedPreset.prompt;
  state.translatorMaxResponse = parsedPreset.maxResponse;

  return parsedPreset;
}

const bytesSchema = z.instanceof(Uint8Array);

async function decodeRPackBytes(data: Uint8Array): Promise<Uint8Array> {
  const decoded: unknown = await decodeRPack(data);
  const parsed = bytesSchema.safeParse(decoded);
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

  let decodedContainer: unknown;

  try {
    decodedContainer = decodeMsgpack(fflate.decompressSync(encodedPreset));
  } catch {
    throw new Error("Invalid translator preset file.");
  }

  const encryptedPreset = parseEncryptedTranslatorPresetFile(decodedContainer);

  if (!encryptedPreset) throw new Error("Invalid translator preset file.");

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

  const parsedPreset: unknown = decodeMsgpack(new Uint8Array(decryptedPreset));

  const validatedPreset = parseTranslatorPresetValue(parsedPreset);
  if (validatedPreset === null) {
    throw new Error("Invalid translator preset file.");
  }

  return createTranslatorPreset(
    validatedPreset.name.trim().length > 0
      ? validatedPreset.name
      : "Imported Preset",
    validatedPreset,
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
