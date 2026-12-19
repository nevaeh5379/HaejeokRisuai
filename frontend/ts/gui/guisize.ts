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
  const root = document.querySelector(":root") as HTMLElement;
  if (!root) return;

  //TODO 이거 optional 변수가 아닌데 ?? 0 넣을 필요가 없는 것 같은데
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

export function guiSizeText(num: number) {
  switch (num) {
    case 0:
      return "Default";
    case 1:
      return "Big";
    case 2:
      return "Bigger";
    case 3:
      return "Huge";
    case 4:
      return "Huger";
    case 5:
      return "Hugest";
    case -1:
      return "Small";
    case -2:
      return "Smaller";
    case -3:
      return "Tiny";
    case -4:
      return "Tinier";
    case -5:
      return "Tiniest";
    default:
      return "Default";
  }
}
