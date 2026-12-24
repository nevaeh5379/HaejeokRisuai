import { v4 as uuidv4 } from "uuid";
import type { ReplacementRule } from "./types";

export const REPLACEMENT_RULES_EXPORT_TYPE = "logexporter-replacement-rules";
export const REPLACEMENT_RULES_EXPORT_VERSION = 1;

export interface ExportedReplacementRule {
  pattern: string;
  replacement: string;
  isRegex: boolean;
  isEnabled: boolean;
  flags: string;
}

export interface ReplacementRulesExportPayload {
  version: typeof REPLACEMENT_RULES_EXPORT_VERSION;
  type: typeof REPLACEMENT_RULES_EXPORT_TYPE;
  rules: ExportedReplacementRule[];
}

function normalizeFlags(flags: unknown): string {
  if (typeof flags === "string" && flags.trim() !== "") {
    return flags;
  }
  return "g";
}

export function serializeReplacementRules(rules: ReplacementRule[]): string {
  const payload: ReplacementRulesExportPayload = {
    version: REPLACEMENT_RULES_EXPORT_VERSION,
    type: REPLACEMENT_RULES_EXPORT_TYPE,
    rules: rules.map((rule) => ({
      pattern: rule.pattern ?? "",
      replacement: rule.replacement ?? "",
      isRegex: rule.isRegex === true,
      isEnabled: rule.isEnabled !== false,
      flags: normalizeFlags(rule.flags),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

function extractRawRules(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.rules)) {
      return record.rules;
    }
    if (Array.isArray(record.replacementRules)) {
      return record.replacementRules;
    }
  }
  return null;
}

export function parseReplacementRulesJson(jsonText: string): ReplacementRule[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("JSON 파일을 파싱할 수 없습니다.");
  }

  const rawRules = extractRawRules(parsed);
  if (!rawRules) {
    throw new Error("유효한 치환 규칙 JSON 형식이 아닙니다.");
  }
  if (rawRules.length === 0) {
    throw new Error("가져올 치환 규칙이 없습니다.");
  }

  const imported: ReplacementRule[] = [];
  for (let i = 0; i < rawRules.length; i++) {
    const item = rawRules[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`${i + 1}번째 규칙이 올바른 객체 형식이 아닙니다.`);
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.pattern !== "string") {
      throw new Error(`${i + 1}번째 규칙의 pattern이 문자열이 아닙니다.`);
    }
    if (rec.replacement !== undefined && typeof rec.replacement !== "string") {
      throw new Error(`${i + 1}번째 규칙의 replacement가 문자열이 아닙니다.`);
    }

    imported.push({
      id: uuidv4(),
      pattern: rec.pattern,
      replacement: typeof rec.replacement === "string" ? rec.replacement : "",
      isRegex: rec.isRegex === true,
      isEnabled: rec.isEnabled !== false,
      flags: normalizeFlags(rec.flags),
    });
  }

  return imported;
}

export function buildReplacementRulesFilename(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `Risu_Replacement_Rules_${stamp}.json`;
}
