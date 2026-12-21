import { writable } from "svelte/store";

type HubType = import("../realm/hubCatalog").hubType;

export const pendingCharID = writable(-1);
/** Empty per-character emotion map used as the initial store value.
 * 초기 스토어 값으로 사용되는 캐릭터별 감정 빈 맵입니다. */
const emptyCharEmotions: { [key: string]: [string, string, number][] } = {};
export const CharEmotion = writable(emptyCharEmotions);
export const CharConfigSubMenu = writable(0);
export const RealmInitialOpenChar = writable<null | HubType>(null);
export const mobileSettingsReturnChar = $state<{
  value: { charId: number; sideBar?: number } | null;
}>({
  value: null,
});
