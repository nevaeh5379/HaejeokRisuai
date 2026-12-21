import * as m from "src/paraglide/messages";

type ParaglideMessageEntry = (typeof m)[keyof typeof m];

let messageLookup: ReadonlyMap<string, ParaglideMessageEntry> | null = null;

/**
 * Lazily builds a lookup map of callable Paraglide message exports.
 * 호출 가능한 Paraglide 메시지 export의 조회 맵을 지연 생성함.
 *
 * @returns Map from message key to exported message entry. 메시지 키에서 export 항목으로의 맵.
 */
function getMessageLookup(): ReadonlyMap<string, ParaglideMessageEntry> {
  if (messageLookup === null) {
    messageLookup = new Map(
      Object.entries(m).filter(([, value]) => typeof value === "function"),
    );
  }
  return messageLookup;
}

/**
 * Resolves a localized message by its flat key name at runtime.
 * 런타임에 평탄화된 키 이름으로 현지화된 메시지를 조회함.
 *
 * @param key - Message key in Paraglide messages. / Paraglide 메시지의 키 이름.
 * @returns The localized string if found, or undefined. 찾은 경우 현지화된 문자열, 없으면 undefined.
 */
export function getMessageByKey(key: string): string | undefined {
  const value = getMessageLookup().get(key);
  if (typeof value !== "function") return undefined;
  const result: unknown = Reflect.apply(value, undefined, []);
  return typeof result === "string" ? result : undefined;
}
