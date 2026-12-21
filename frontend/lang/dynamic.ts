import * as m from "src/paraglide/messages";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

/**
 * Resolves a localized message by its flat key name at runtime.
 * 런타임에 평탄화된 키 이름으로 현지화된 메시지를 조회합니다.
 *
 * @param key - Message key in Paraglide messages. / Paraglide 메시지의 키 이름.
 * @returns The localized string if found, or undefined. / 찾은 경우 현지화된 문자열을, 없으면 undefined를 반환합니다.
 */
export function getMessageByKey(key: string): string | undefined {
  const value = objectProperty(m, key);
  if (typeof value !== "function") return undefined;
  const result: unknown = Reflect.apply(value, undefined, []);
  return typeof result === "string" ? result : undefined;
}
