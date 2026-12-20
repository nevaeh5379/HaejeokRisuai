import { writable } from "svelte/store";

type HubType = import("../realm/hubCatalog").hubType;

export const pendingCharID = writable(-1);
export const CharEmotion = writable(
  {} as { [key: string]: [string, string, number][] },
);
export const CharConfigSubMenu = writable(0);
export const RealmInitialOpenChar = writable<null | HubType>(null);
export const mobileSettingsReturnChar = $state<{
  value: { charId: number; sideBar?: number } | null;
}>({
  value: null,
});
