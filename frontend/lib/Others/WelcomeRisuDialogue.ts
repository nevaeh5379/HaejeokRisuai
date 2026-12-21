import * as m from "src/paraglide/messages";
import type { WelcomeStage } from "./WelcomeRisuConfig";

/** Inputs that determine the companion dialogue. 동반자 대화를 결정하는 입력값입니다. */
export interface WelcomeDialogueInput {
  migrationDone: boolean;
  isMigrating: boolean;
  migrationProgress: string;
  migrationError: string | null;
  currentStage: WelcomeStage;
  quickStep: number;
  hasDetectedLocalDb: boolean;
}

/** Reactive message resolver used by onboarding views. 온보딩 뷰에서 사용하는 반응형 메시지 조회 함수입니다. */
export type WelcomeMessageResolver = (fn: () => string) => string;

/**
 * Returns a localized message or its provided fallback.
 * 지역화 메시지 또는 제공된 대체 문구를 반환합니다.
 *
 * @param t - Reactive message resolver. 반응형 메시지 조회 함수입니다.
 * @param fn - Message lookup function. 메시지 조회 함수입니다.
 * @param fallback - Text used when the lookup is empty. 조회 결과가 비어 있을 때 사용할 문구입니다.
 * @returns Resolved dialogue text. 결정된 대화 문구입니다.
 */
function localized(
  t: WelcomeMessageResolver,
  fn: () => string,
  fallback: string,
): string {
  return t(fn) || fallback;
}

/**
 * Resolves shared migration status dialogue.
 * 공통 마이그레이션 상태 대화를 결정합니다.
 *
 * @param input - Current onboarding dialogue input. 현재 온보딩 대화 입력값입니다.
 * @param t - Reactive message resolver. 반응형 메시지 조회 함수입니다.
 * @param doneFallback - Fallback when migration succeeded. 마이그레이션 성공 시 대체 문구입니다.
 * @param failedFallback - Fallback when migration failed. 마이그레이션 실패 시 대체 문구입니다.
 * @returns Dialogue text, or null when no status override applies. 대화 문구 또는 상태 우선 문구가 없을 때 null입니다.
 */
function resolveStatusDialogue(
  input: WelcomeDialogueInput,
  t: WelcomeMessageResolver,
  doneFallback: string,
  failedFallback: string,
): string | null {
  if (input.migrationDone) {
    return localized(t, m.setup_migrationSuccessDesc, doneFallback);
  }
  if (input.isMigrating) {
    return (
      input.migrationProgress ||
      localized(t, m.setup_migrationInProgress, "열심히 데이터를 변환하고 있어요...")
    );
  }
  if (input.migrationError) {
    return localized(t, m.setup_migrationFailedDesc, failedFallback);
  }
  return null;
}

/**
 * Resolves desktop quick-setup step dialogue.
 * 데스크톱 빠른 설정 단계 대화를 결정합니다.
 *
 * @param quickStep - Active quick setup step. 현재 빠른 설정 단계입니다.
 * @param t - Reactive message resolver. 반응형 메시지 조회 함수입니다.
 * @returns Dialogue text for the current step. 현재 단계의 대화 문구입니다.
 */
function resolveDesktopQuickDialogue(
  quickStep: number,
  t: WelcomeMessageResolver,
): string {
  if (quickStep === 1) {
    return localized(
      t,
      m.setup_irisStep1,
      "대화할 때 불릴 멋진 닉네임을 알려주세요!",
    );
  }
  if (quickStep === 2) {
    return localized(
      t,
      m.setup_irisStep2,
      "사용하실 AI 모델 또는 커스텀 설정을 골라주세요!",
    );
  }
  if (quickStep === 3) {
    return localized(
      t,
      m.setup_irisStep3,
      "API 키와 컨텍스트 용량을 직접 설정해주세요.",
    );
  }
  if (quickStep === 4) {
    return localized(
      t,
      m.setup_irisStep4,
      "모든 준비가 완료되었습니다. 이제 Haejeok RisuAI를 시작합니다.",
    );
  }
  return "";
}

/**
 * Resolves desktop dialogue after status overrides.
 * 상태 우선 문구 이후의 데스크톱 대화를 결정합니다.
 *
 * @param input - Current onboarding dialogue input. 현재 온보딩 대화 입력값입니다.
 * @param t - Reactive message resolver. 반응형 메시지 조회 함수입니다.
 * @returns Desktop dialogue text. 데스크톱 대화 문구입니다.
 */
function resolveDesktopStageDialogue(
  input: WelcomeDialogueInput,
  t: WelcomeMessageResolver,
): string {
  if (input.currentStage === "migration") {
    if (input.hasDetectedLocalDb) {
      return localized(
        t,
        m.setup_detectedLegacyDbDesc,
        "기존 database.bin을 찾았어요! 바로 마이그레이션할까요?",
      );
    }
    return localized(
      t,
      m.setup_irisMigrationDrop,
      "백업 파일(.bin, .risubackup)을 올려주시면 캐릭터와 대화를 고성능 SQL로 척척 복원해드릴게요!",
    );
  }
  if (input.currentStage === "quick-setup") {
    return resolveDesktopQuickDialogue(input.quickStep, t);
  }
  if (input.hasDetectedLocalDb) {
    return localized(
      t,
      m.setup_irisGatewayDetected,
      "이전 데이터(database.bin)를 발견했습니다. 바로 복원하시겠습니까?",
    );
  }
  return localized(
    t,
    m.setup_irisGatewayDefault,
    "원하시는 시작 방식을 선택해 주세요.",
  );
}

/**
 * Resolves the desktop companion speech bubble text.
 * 데스크톱 동반자 말풍선 문구를 결정합니다.
 *
 * @param input - Current onboarding dialogue input. 현재 온보딩 대화 입력값입니다.
 * @param t - Reactive message resolver. 반응형 메시지 조회 함수입니다.
 * @returns Dialogue text for the Iris bubble. 아이리스 말풍선용 대화 문구입니다.
 */
export function resolveDesktopIrisDialogue(
  input: WelcomeDialogueInput,
  t: WelcomeMessageResolver,
): string {
  const status = resolveStatusDialogue(
    input,
    t,
    "성공적으로 이전되었어요! 이제 즐겨보세요~ 🎉",
    "앗, 파일을 읽는 도중 오류가 발생했어요...",
  );
  if (status !== null) {
    return status;
  }
  return resolveDesktopStageDialogue(input, t);
}

/**
 * Resolves mobile quick-setup step dialogue.
 * 모바일 빠른 설정 단계 대화를 결정합니다.
 *
 * @param quickStep - Active quick setup step. 현재 빠른 설정 단계입니다.
 * @param t - Reactive message resolver. 반응형 메시지 조회 함수입니다.
 * @returns Dialogue text for the current step. 현재 단계의 대화 문구입니다.
 */
function resolveMobileQuickDialogue(
  quickStep: number,
  t: WelcomeMessageResolver,
): string {
  if (quickStep === 1) {
    return localized(
      t,
      m.setup_irisStep1,
      "대화할 때 불릴 멋진 닉네임을 알려주세요!",
    );
  }
  if (quickStep === 2) {
    return "사용하실 AI 모델을 골라주세요. 나중에 설정하셔도 돼요!";
  }
  if (quickStep === 3) {
    return localized(
      t,
      m.setup_irisStep4,
      "모든 준비가 끝났어요! 이제 함께 시작해봐요.",
    );
  }
  return "";
}

/**
 * Resolves mobile dialogue after status overrides.
 * 상태 우선 문구 이후의 모바일 대화를 결정합니다.
 *
 * @param input - Current onboarding dialogue input. 현재 온보딩 대화 입력값입니다.
 * @param t - Reactive message resolver. 반응형 메시지 조회 함수입니다.
 * @returns Mobile dialogue text. 모바일 대화 문구입니다.
 */
function resolveMobileStageDialogue(
  input: WelcomeDialogueInput,
  t: WelcomeMessageResolver,
): string {
  if (input.currentStage === "migration") {
    if (input.hasDetectedLocalDb) {
      return localized(
        t,
        m.setup_detectedLegacyDbDesc,
        "기존 database.bin을 찾았어요! 바로 복원해드릴까요?",
      );
    }
    return localized(
      t,
      m.setup_irisMigrationDrop,
      "백업 파일(.bin, .risubackup)을 선택하시면 캐릭터와 대화를 복원해 드릴게요!",
    );
  }
  if (input.currentStage === "quick-setup") {
    return resolveMobileQuickDialogue(input.quickStep, t);
  }
  if (input.hasDetectedLocalDb) {
    return localized(
      t,
      m.setup_irisGatewayDetected,
      "이전 데이터(database.bin)를 찾았어요! 바로 복원해드릴까요?",
    );
  }
  return localized(
    t,
    m.setup_irisGatewayDefault,
    "만나서 반가워요! 원하는 시작 방식을 골라주세요. 처음이시라면 빠른 설정을 추천해요!",
  );
}

/**
 * Resolves the mobile companion speech bubble text.
 * 모바일 동반자 말풍선 문구를 결정합니다.
 *
 * @param input - Current onboarding dialogue input. 현재 온보딩 대화 입력값입니다.
 * @param t - Reactive message resolver. 반응형 메시지 조회 함수입니다.
 * @returns Dialogue text for the Iris bubble. 아이리스 말풍선용 대화 문구입니다.
 */
export function resolveMobileIrisDialogue(
  input: WelcomeDialogueInput,
  t: WelcomeMessageResolver,
): string {
  const status = resolveStatusDialogue(
    input,
    t,
    "성공적으로 이전되었어요! 이제 즐겁게 대화해 보세요.",
    "파일을 읽는 도중 오류가 발생했어요...",
  );
  if (status !== null) {
    return status;
  }
  return resolveMobileStageDialogue(input, t);
}
