import {
  settingKeySchema,
  type SettingKey,
} from "../../shared/protocol/domain/settingSchema.ts";

export { settingKeySchema, type SettingKey };

/**
 * Filters raw setting keys down to keys recognized by the protocol, ignoring removed or legacy keys.
 * 저장된 원시 설정 키 목록에서 현재 프로토콜이 인식하는 키만 남기고 제거되거나 레거시인 키는 무시한다.
 */
export function parseKnownSettingKeys(keys: readonly string[]): SettingKey[] {
  const result: SettingKey[] = [];
  for (const key of keys) {
    const parsed = settingKeySchema.safeParse(key);
    if (parsed.success) result.push(parsed.data);
  }
  return result;
}
