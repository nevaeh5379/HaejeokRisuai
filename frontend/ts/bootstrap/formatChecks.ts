import { checkCharOrder } from "../character/order";

/**
 * Checks and updates the database format to the latest version.
 * 데이터베이스 포맷을 최신 버전으로 확인하고 갱신합니다.
 */
export function checkNewFormat(): void {
  // Runtime storage is SQL-only. Legacy aggregate migrations are completed
  // before startup data is installed, so format checks must never reach into
  // domain-owned state through SettingsStore.
  // 런타임 저장소는 SQL 전용입니다. 레거시 통합 마이그레이션은 시작 데이터가
  // 설치되기 전에 완료되므로, 포맷 확인은 SettingsStore를 통해 도메인 소유
  // 상태에 접근하면 안 됩니다.
  void checkCharOrder();
}

/**
 * No-op: SQL storage assigns unique character and chat IDs at creation time,
 * so startup ID assignment is no longer needed. Kept as a named bootstrap
 * step for symmetry with the legacy migration pipeline.
 * 동작 없음: SQL 저장소는 생성 시점에 고유한 캐릭터/채팅 ID를 부여하므로
 * 시작 시 ID 할당이 더 이상 필요하지 않습니다. 레거시 마이그레이션 파이프라인
 * 과의 대칭을 유지하기 위해 이름 있는 부트스트랩 단계로 남겨 둡니다.
 */
export function assignIds(): void {
  return;
}