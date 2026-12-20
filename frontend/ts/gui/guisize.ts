import { writable } from "svelte/store";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";

export const textAreaSize = writable(0);
export const sideBarSize = writable(0);
export const textAreaTextSize = writable(0);

/**
 * Applies persisted GUI size settings to stores and CSS variables.
 * 저장된 GUI 크기 설정을 스토어와 CSS 변수에 적용합니다.
 */
export async function updateGuisize(): Promise<void> {
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "textAreaSize",
    "sideBarSize",
    "textAreaTextSize",
  ]);
  const root = document.querySelector<HTMLElement>(":root");
  if (!root) return;

  const resolvedTextAreaSize = settings.textAreaSize ?? 0;
  const resolvedSideBarSize = settings.sideBarSize ?? 0;
  const resolvedTextAreaTextSize = settings.textAreaTextSize ?? 0;
  textAreaSize.set(resolvedTextAreaSize);
  sideBarSize.set(resolvedSideBarSize);
  textAreaTextSize.set(resolvedTextAreaTextSize);
  root.style.setProperty(
    "--sidebar-size",
    24 + 4 * resolvedSideBarSize + "rem",
  );
}

const GUI_SIZE_LABELS = new Map<number, string>([
  [0, "Default"],
  [1, "Big"],
  [2, "Bigger"],
  [3, "Huge"],
  [4, "Huger"],
  [5, "Hugest"],
  [-1, "Small"],
  [-2, "Smaller"],
  [-3, "Tiny"],
  [-4, "Tinier"],
  [-5, "Tiniest"],
]);

/**
 * Maps a GUI size number to its display label.
 * GUI 크기 숫자를 표시 라벨로 변환합니다.
 *
 * @param num - GUI size number. GUI 크기 숫자입니다.
 * @returns Display label, falling back to "Default". 표시 라벨이며 기본값은 "Default"입니다.
 */
export function guiSizeText(num: number) {
  return GUI_SIZE_LABELS.get(num) ?? "Default";
}
