import pick from "lodash/pick.js";
import type { customscript } from "../../shared/protocol/domain/database.ts";
import type { PromptFields } from "../../shared/protocol/domain/prompt.ts";
import protocolSettings from "../../shared/protocol/settings.ts";
import { promptFieldsBase } from "./projectionBases.ts";

const { PROMPT_SETTING_KEYS } = protocolSettings;

/**
 * Returns a copy of `target` with `key` set to `value`.
 * `target`의 `key`를 `value`로 설정한 복사본을 반환한다.
 */
export function withProperty<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K],
): T {
  return { ...target, [key]: value };
}

/**
 * Projects only the requested keys from `full`.
 * `full`에서 요청한 키만 투영한다.
 */
export function projectFields<T extends object, K extends keyof T>(
  full: T,
  keys: readonly K[],
): Pick<T, K> {
  return pick(full, ...keys);
}

/**
 * Overlays requested runtime JSON values onto `base` and projects `keys`.
 * 요청한 런타임 JSON 값을 `base`에 덮어쓰고 `keys`를 투영한다.
 */
export function projectRuntimeFields<T extends object, K extends keyof T>(
  base: T,
  values: Partial<T>,
  keys: readonly K[],
): Pick<T, K> {
  return projectFields({ ...base, ...values }, keys);
}

function applyPromptSetting<K extends keyof PromptFields>(
  target: PromptFields,
  values: Partial<PromptFields>,
  key: K,
): PromptFields {
  const value = values[key];
  return value === undefined ? target : withProperty(target, key, value);
}

/**
 * Builds a complete `PromptFields` object by overlaying defined root settings onto protocol defaults.
 * 정의된 루트 설정을 프로토콜 기본값 위에 덮어써 완전한 `PromptFields` 객체를 만든다.
 */
export function buildPromptFields(
  values: Partial<PromptFields>,
): PromptFields {
  let result = promptFieldsBase();
  for (const key of PROMPT_SETTING_KEYS) {
    result = applyPromptSetting(result, values, key);
  }
  return result;
}

function applyRequiredScriptFields(
  base: customscript,
  patch: Partial<customscript>,
): Pick<customscript, "comment" | "in" | "out" | "type"> {
  return {
    comment: patch.comment ?? base.comment,
    in: patch.in ?? base.in,
    out: patch.out ?? base.out,
    type: patch.type ?? base.type,
  };
}

function applyOptionalScriptFields(
  base: customscript,
  patch: Partial<customscript>,
): Pick<customscript, "flag" | "ableFlag"> {
  const flag = Object.hasOwn(patch, "flag") ? patch.flag : base.flag;
  const ableFlag = Object.hasOwn(patch, "ableFlag")
    ? patch.ableFlag
    : base.ableFlag;
  return {
    ...(flag !== undefined ? { flag } : {}),
    ...(ableFlag !== undefined ? { ableFlag } : {}),
  };
}

/**
 * Merges a partial regex script patch onto an existing script, omitting optional keys set to `undefined`.
 * 기존 정규식 스크립트에 부분 패치를 병합하며 `undefined`로 명시된 선택 키는 제거한다.
 */
export function applyScriptPatch(
  base: customscript,
  patch: Partial<customscript>,
): customscript {
  return {
    ...applyRequiredScriptFields(base, patch),
    ...applyOptionalScriptFields(base, patch),
  };
}
