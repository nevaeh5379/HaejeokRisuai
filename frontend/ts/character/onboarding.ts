import type { ChatExecutionTarget } from "../process/request/requestContracts";
import { v4 } from "uuid";
import * as v from "valibot";
import type {
  CharacterOnboarding,
  groupChat,
  OnboardingQuestion,
} from "@risuai/protocol/domain/database.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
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

/** Multiple-choice answers are stored as a JSON array, the same format CBS array functions use. */
export function parseMultipleValue(value: string | undefined): string[] {
  if (!value) return [];

  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      const result: string[] = [];
      for (const item of parsed) result.push(String(item));
      return result;
    }
  } catch {
    // Malformed JSON is treated as a single plain-text answer.
    // 잘못된 JSON은 하나의 일반 텍스트 답변으로 취급됩니다.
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

/** Coerces an unknown value to a string, empty when not a string.
 * 문자열이 아닌 경우 빈 문자열이 되는 미지 값의 문자열 변환입니다. */
function coerceString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Parses a raw value into an array of unknowns, empty when not an array.
 * 배열이 아닌 경우 빈 배열이 되는 미지 값 배열 파싱입니다. */
function toUnknownArray(value: unknown) {
  const parsed = v.safeParse(v.array(v.unknown()), value);
  return parsed.success ? parsed.output : [];
}

/** Coerces one raw onboarding question into a well-formed shape.
 * 원시 온보딩 질문 하나를 올바른 형태로 변환합니다. */
function normalizeOnboardingQuestion(q: object): OnboardingQuestion {
  const typeValue = objectProperty(q, "type");
  let questionType: OnboardingQuestion["type"] = "single";
  if (typeValue === "multiple") questionType = "multiple";
  else if (typeValue === "text") questionType = "text";

  const optionsValue = toUnknownArray(objectProperty(q, "options"));
  const normalizedOptions: { label: string; value: string }[] = [];
  for (const o of optionsValue) {
    if (!o || typeof o !== "object") continue;
    normalizedOptions.push({
      label: coerceString(objectProperty(o, "label")),
      value: coerceString(objectProperty(o, "value")),
    });
  }

  return {
    id: coerceString(objectProperty(q, "id")) || v4(),
    title: coerceString(objectProperty(q, "title")),
    description: coerceString(objectProperty(q, "description")),
    type: questionType,
    varName: coerceString(objectProperty(q, "varName")),
    required: objectProperty(q, "required") === true,
    placeholder: coerceString(objectProperty(q, "placeholder")),
    options: normalizedOptions,
  };
}

/** Coerces onboarding data from an imported card into a well-formed shape, or undefined. */
export function normalizeOnboarding(
  raw: unknown,
): CharacterOnboarding | undefined {
  if (!raw || typeof raw !== "object") return undefined;

  const questions = toUnknownArray(objectProperty(raw, "questions"));
  const normalizedQuestions: OnboardingQuestion[] = [];
  for (const q of questions) {
    if (!q || typeof q !== "object") continue;
    normalizedQuestions.push(normalizeOnboardingQuestion(q));
  }

  return {
    enabled: objectProperty(raw, "enabled") === true,
    mode: objectProperty(raw, "mode") === "html" ? "html" : "form",
    title: coerceString(objectProperty(raw, "title")),
    description: coerceString(objectProperty(raw, "description")),
    html: coerceString(objectProperty(raw, "html")),
    floatingButton: objectProperty(raw, "floatingButton") === true,
    questions: normalizedQuestions,
  };
}
