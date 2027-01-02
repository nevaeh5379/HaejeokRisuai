export {
  PROMPT_SETTING_KEYS,
  createCharacterRelations,
  createChatRelations,
  createDbExplorerIdentifierValidator,
  createMessageRelations,
  createSettingColumnMappers,
  pluginExtensionData,
  rebuildDatabaseGraph,
  rebuildPluginRecords,
  type ScalarSettingColumns,
  type ScalarSettingRow,
} from "../../common/sqlStorageCommon.ts";

/**
 * Appends every item of `items` to `target` iteratively without spreading onto the JS call stack.
 * JS 콜 스택에 펼치지 않고 반복문으로 `items`의 모든 원소를 `target`에 추가한다.
 *
 * @param target - Destination array mutated in place. 제자리에서 원소가 추가될 대상 배열.
 * @param items - Source items to append. 추가할 원본 원소 목록.
 */
export function appendAll<T>(target: T[], items: readonly T[]): void {
  for (const item of items) {
    target.push(item);
  }
}
