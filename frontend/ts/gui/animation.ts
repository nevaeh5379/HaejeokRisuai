import { getSqlStorage } from "../storage/sql/sqlStorageFactory";

/**
 * Applies the persisted animation speed setting to the document CSS variables.
 * 저장된 애니메이션 속도 설정을 문서 CSS 변수에 적용합니다.
 */
export async function updateAnimationSpeed(): Promise<void> {
  const sql = await getSqlStorage();
  const animationSpeed = (await sql.setting.get("animationSpeed")) ?? 0;
  document.documentElement.style.setProperty(
    "--risu-animation-speed",
    animationSpeed + "s",
  );
}
