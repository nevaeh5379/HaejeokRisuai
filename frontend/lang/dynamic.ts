import * as m from "src/paraglide/messages";

/**
 * Union of all zero-argument Paraglide message keys.
 * 인자 없이 호출 가능한 모든 Paraglide 메시지 키의 유니온.
 */
export type ZeroArgMessageKey = {
  [K in keyof typeof m]: (typeof m)[K] extends () => string ? K : never;
}[keyof typeof m];

/**
 * Resolves a localized message by its zero-argument Paraglide key name at runtime.
 * 런타임에 인자 없는 Paraglide 키 이름으로 현지화된 메시지를 조회함.
 *
 * @param key - Zero-argument message key in Paraglide messages. / Paraglide 메시지의 인자 없는 키 이름.
 * @returns The localized string. 현지화된 문자열.
 */
export function getMessageByKey(key: ZeroArgMessageKey): string {
  return m[key]();
}
