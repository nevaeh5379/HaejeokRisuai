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

const RawOptionSchema = z.strictObject({
  label: z.string().catch(""),
  value: z.string().catch(""),
});

const RawOnboardingQuestionSchema = z.strictObject({
  id: z.string().catch(""),
  title: z.string().catch(""),
  description: z.string().catch(""),
  type: z.enum(["single", "multiple", "text"]).catch("single"),
  varName: z.string().catch(""),
  required: z.boolean().catch(false),
  placeholder: z.string().catch(""),
  options: z.array(z.unknown()).catch([]),
});

const RawOnboardingSchema = z.strictObject({
  enabled: z.boolean().catch(false),
  mode: z.enum(["form", "html"]).catch("form"),
  title: z.string().catch(""),
  description: z.string().catch(""),
  html: z.string().catch(""),
  floatingButton: z.boolean().catch(false),
  questions: z.array(z.unknown()).catch([]),
});

/** Coerces one raw onboarding question into a well-formed shape.
 * 원시 온보딩 질문 하나를 올바른 형태로 변환함. */
function normalizeOnboardingQuestion(raw: unknown): OnboardingQuestion | null {
  const parsed = RawOnboardingQuestionSchema.safeParse(raw);
  if (!parsed.success) return null;
  const q = parsed.data;
  const options: { label: string; value: string }[] = [];
  for (const item of q.options) {
    const option = RawOptionSchema.safeParse(item);
    if (option.success) options.push(option.data);
  }

  return {
    id: q.id || v4(),
    title: q.title,
    description: q.description,
    type: q.type,
    varName: q.varName,
    required: q.required,
    placeholder: q.placeholder,
    options,
  };
}

/** Coerces onboarding data from an imported card into a well-formed shape, or undefined. */
export function normalizeOnboarding(
  raw: unknown,
): CharacterOnboarding | undefined {
  const parsed = RawOnboardingSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const data = parsed.data;
  const questions: OnboardingQuestion[] = [];
  for (const item of data.questions) {
    const question = normalizeOnboardingQuestion(item);
    if (question) questions.push(question);
  }

  return {
    enabled: data.enabled,
    mode: data.mode,
    title: data.title,
    description: data.description,
    html: data.html,
    floatingButton: data.floatingButton,
    questions,
  };
}
