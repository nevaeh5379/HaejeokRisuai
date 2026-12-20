import * as m from "src/paraglide/messages";
import type { JsonValue } from "@risuai/protocol/json.ts";

/**
 * Resolves a localized message by its flat key name at runtime.
 * 런타임에 평탄화된 키 이름으로 현지화된 메시지를 조회합니다.
 *
 * @param key - Message key in Paraglide messages. / Paraglide 메시지의 키 이름.
 * @returns The localized string if found, or undefined. / 찾은 경우 현지화된 문자열을, 없으면 undefined를 반환합니다.
 */
export function getMessageByKey(key: string): string | undefined {
  const fn = (m as unknown as Record<string, JsonValue>)[key];
  if (typeof fn === "function") {
    return (fn as () => string)();
  }
  return undefined;
}
