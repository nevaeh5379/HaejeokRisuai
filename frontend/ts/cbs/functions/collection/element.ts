import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { parseJsonValue } from "@risuai/protocol/jsonValue.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * Parses one JSON container step from the current accumulated value.
 * 현재 누적 값에서 다음 JSON 컨테이너 단계를 파싱합니다.
 *
 * @param current - Current nested JSON value. 현재 중첩 JSON 값입니다.
 * @returns Parsed object or array, or `null` when parsing fails. 파싱된 객체·배열이며 실패하면 `null`입니다.
 */
function parseContainer(current: JsonValue): JsonObject | JsonValue[] | null {
  try {
    const raw: unknown = JSON.parse(String(current));
    const parsed = parseJsonValue(raw);
    if (parsed === null || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Looks up a child value on a parsed JSON object or array.
 * 파싱된 JSON 객체·배열에서 자식 값을 조회합니다.
 *
 * @param container - Parsed JSON object or array. 파싱된 JSON 객체·배열입니다.
 * @param key - Property name or array index. 속성 이름 또는 배열 인덱스입니다.
 * @returns Child JSON value, or `null` when missing. 자식 JSON 값이며 없으면 `null`입니다.
 */
function selectChild(
  container: JsonObject | JsonValue[],
  key: string,
): JsonValue | null {
  return parseJsonValue(objectProperty(container, key));
}

/**
 * CBS function `{{element}}`.
 * `{{element}}` CBS 함수입니다.
 */
export class ElementCbsFunction extends CbsFunction {
  readonly name = "element";
  readonly alias = ["ele"];
  readonly description =
    'Retrieves a deeply nested element from a JSON structure using multiple keys/indices. Traverses the object path step by step. Returns "null" if any step fails.\n\nUsage:: {{element::{"user":{"name":"John"}}::user::name}} → John';

  /**
   * Runs `{{element}}` and returns the result.
   * `{{element}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
    const agmts = args.slice(1);
    let current: JsonValue = args[0];
    for (const arg of agmts) {
      const parsed = parseContainer(current);
      if (parsed === null) return "null";

      const next = selectChild(parsed, arg);
      if (!next) return "null";
      current = next;
    }
    if (typeof current === "object") return JSON.stringify(current);
    return String(current);
  }
}
