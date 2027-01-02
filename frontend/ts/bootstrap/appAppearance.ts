import { updateAnimationSpeed } from "../gui/animation";
import { updateColorScheme, updateTextThemeAndCSS } from "../gui/colorscheme";
import { applyUITheme } from "../gui/uiTheme";
import { updateGuisize } from "../gui/guisize";
import { syncMobileGUI } from "../core/stores.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";

/**
 * Updates the height mode of the document based on the value stored in the
 * database, or an explicit value when supplied.
 * 데이터베이스에 저장된 값 또는 명시적으로 전달된 값을 기준으로 문서의 높이 모드를 갱신함.
 */
export async function updateHeightMode(heightMode?: string): Promise<void> {
  const resolvedHeightMode =
    heightMode ?? (await (await getSqlStorage()).setting.get("heightMode"));
  const root = document.documentElement;
  switch (resolvedHeightMode) {
    case "auto":
      root.style.setProperty("--risu-height-size", "100%");
      break;
    case "vh":
      root.style.setProperty("--risu-height-size", "100vh");
      break;
    case "dvh":
      root.style.setProperty("--risu-height-size", "100dvh");
      break;
    case "lvh":
      root.style.setProperty("--risu-height-size", "100lvh");
      break;
    case "svh":
      root.style.setProperty("--risu-height-size", "100svh");
      break;
    case "percent":
      root.style.setProperty("--risu-height-size", "100%");
      break;
    default:
      break;
  }
}

/**
 * Applies all persisted appearance-related settings (colorscheme, text
 * theme, animation speed, height mode, GUI size, mobile GUI layout).
 * 저장된 모든 외관 관련 설정(색상 체계, 텍스트 테마, 애니메이션 속도, 높이 모드,
 * GUI 크기, 모바일 GUI 레이아웃)을 적용함.
 */
export async function applyStartupAppearance(): Promise<void> {
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "heightMode",
    "betaMobileGUI",
  ]);
  void applyUITheme();
  void updateColorScheme();
  void updateTextThemeAndCSS();
  void updateAnimationSpeed();
  await updateHeightMode(settings.heightMode);
  void updateGuisize();
  syncMobileGUI(settings.betaMobileGUI ?? false);
}
