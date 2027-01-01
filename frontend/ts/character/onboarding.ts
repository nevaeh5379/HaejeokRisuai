import type { ChatExecutionTarget } from "../process/request/requestContracts";
import { v4 } from "uuid";
import { z } from "zod";
import type {
  CharacterOnboarding,
  groupChat,
  OnboardingQuestion,
} from "@risuai/protocol/domain/database.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type {
  OnboardingPayload,
  OnboardingQuestionPayload,
} from "./cards/importTypes";
import { getChatVar, setChatVar } from "../parser/chatVar.svelte";

export const onboardingVarNameAttr = "risu-change-var-name";
export const onboardingVarValueAttr = "risu-change-var-value";

export function createOnboarding(): CharacterOnboarding {
  return {
    enabled: true,
    mode: "form",
    title: "",
    description: "",
    questions: [],
    html: "",
  };
}

export function createOnboardingQuestion(): OnboardingQuestion {
  return {
    id: v4(),
    title: "",
    description: "",
    type: "single",
    varName: "",
    required: false,
    options: [{ label: "", value: "" }],
  };
}

/** The character's onboarding, or null when it is disabled or has nothing to show. */
export function getActiveOnboarding(
  char: CharacterFields | groupChat | undefined | null,
): CharacterOnboarding | null {
  if (!char || char.type === "group") return null;

  const onboarding = char.onboarding;
  if (!onboarding?.enabled) return null;

  if (onboarding.mode === "html") {
    return onboarding.html?.trim() ? onboarding : null;
  }

  return onboarding.questions.length > 0 ? onboarding : null;
}

export function isOnboardingPending(
  char: CharacterFields | groupChat | undefined,
  chat: ChatFields | null | undefined,
): boolean {
  return (
    !!chat &&
    !chat.onboardingDone &&
    getActiveOnboarding(char) !== null
  );
}

/** Reads the current value of a chat variable, or undefined when it is unset. */
export function readOnboardingVar(
  varName: string,
  target?: ChatExecutionTarget,
): string | undefined {
  const value = getChatVar(varName, target);
  return value === "null" ? undefined : value;
}

const multipleValueArraySchema = z.array(
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

/** Multiple-choice answers are stored as a JSON array, the same format CBS array functions use. */
export function parseMultipleValue(value: string | undefined): string[] {
  if (!value) return [];

  try {
    const parsed = multipleValueArraySchema.safeParse(JSON.parse(value));
    if (parsed.success) {
      return parsed.data.map(String);
    }
  } catch {
    // Malformed JSON is treated as a single plain-text answer.
    // 잘못된 JSON은 하나의 일반 텍스트 답변으로 취급함.
  }
  return [value];
}

export function stringifyMultipleValue(values: string[]): string {
  return JSON.stringify(values);
}

export function getOptionValue(option: {
  label: string;
  value: string;
}): string {
  return option.value !== "" ? option.value : option.label;
}

export function readFormAnswers(
  questions: OnboardingQuestion[],
  target?: ChatExecutionTarget,
): Record<string, string> {
  const answers: Record<string, string> = {};
  for (const question of questions) {
    if (!question.varName) continue;

    const value = readOnboardingVar(question.varName, target);
    if (value !== undefined) answers[question.varName] = value;
  }
  return answers;
}

export function isQuestionAnswered(
  question: OnboardingQuestion,
  answers: Record<string, string>,
): boolean {
  const value = answers[question.varName];
  if (question.type === "multiple") return parseMultipleValue(value).length > 0;

  return !!value && value.trim() !== "";
}

/** Writes the answers to the current chat's variables; mark onboarding done via updateActiveChat. */
export function applyOnboardingAnswers(
  answers: Record<string, string>,
  target?: ChatExecutionTarget,
) {
  for (const [varName, value] of Object.entries(answers)) {
    if (varName) setChatVar(varName, value, target);
  }
}

/**
 * Normalizes one boundary-validated onboarding question payload into the
 * internal `OnboardingQuestion` domain shape.
 * 경계에서 검증된 온보딩 질문 페이로드 하나를 내부 `OnboardingQuestion`
 * 도메인 형태로 정규화함.
 *
 * @param q - Parsed onboarding question payload. 파싱된 온보딩 질문 페이로드.
 * @returns Normalized onboarding question. 정규화된 온보딩 질문.
 */
function normalizeOnboardingQuestion(
  q: OnboardingQuestionPayload,
): OnboardingQuestion {
  const options = (q.options ?? []).map((item) => ({
    label: item.label ?? "",
    value: item.value ?? "",
  }));

  return {
    id: q.id || v4(),
    title: q.title ?? "",
    description: q.description ?? "",
    type: q.type ?? "single",
    varName: q.varName ?? "",
    required: q.required ?? false,
    placeholder: q.placeholder ?? "",
    options,
  };
}

/**
 * Normalizes boundary-validated onboarding data from an imported card into the
 * internal `CharacterOnboarding` shape, or `undefined` when absent.
 * 가져온 카드의 경계 검증된 온보딩 데이터를 내부 `CharacterOnboarding`
 * 형태로 정규화하며, 없으면 `undefined`를 반환함.
 *
 * @param raw - Parsed onboarding payload, if present. 파싱된 온보딩 페이로드(있는 경우).
 * @returns Normalized onboarding config, or `undefined`. 정규화된 온보딩 설정 또는 `undefined`.
 */
export function normalizeOnboarding(
  raw: OnboardingPayload | null | undefined,
): CharacterOnboarding | undefined {
  if (!raw) return undefined;

  return {
    enabled: raw.enabled ?? false,
    mode: raw.mode ?? "form",
    title: raw.title ?? "",
    description: raw.description ?? "",
    html: raw.html ?? "",
    floatingButton: raw.floatingButton ?? false,
    questions: (raw.questions ?? []).map(normalizeOnboardingQuestion),
  };
}
