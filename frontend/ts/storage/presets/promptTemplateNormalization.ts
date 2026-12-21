import type {
  PromptItem,
  PromptItemAuthorNote,
  PromptItemCache,
  PromptItemPlain,
  PromptItemTyped,
} from "@risuai/protocol/domain/promptTypes.ts";
import { safeStructuredClone } from "../../util/polyfill";

function normalizePromptRole(role: unknown): "user" | "bot" | "system" | null {
  if (role === "user" || role === "bot" || role === "system") return role;

  if (role === "assistant" || role === "char") return "bot";

  return null;
}

function normalizeCacheRole(
  role: unknown,
): "user" | "assistant" | "system" | "all" {
  if (
    role === "user" ||
    role === "assistant" ||
    role === "system" ||
    role === "all"
  ) {
    return role;
  }

  if (role === "bot" || role === "char") return "assistant";

  return "all";
}

/**
 * Normalizes the role of a plain-style prompt item.
 * 일반 프롬프트 항목의 역할을 정규화합니다.
 */
function normalizePlainLikeItem(item: PromptItemPlain): void {
  item.role = normalizePromptRole(item.role) ?? "system";
}

/**
 * Normalizes the secondary role of a prompt item when present.
 * 보조 역할이 있는 프롬프트 항목의 역할을 정규화합니다.
 */
function normalizeRole2Item(
  item: PromptItemTyped | PromptItemAuthorNote,
): void {
  const role2: unknown = item.role2;
  if (role2 === undefined || role2 === null) return;
  item.role2 = normalizePromptRole(role2) ?? "system";
}

/**
 * Normalizes the role of a cached prompt item.
 * 캐시 프롬프트 항목의 역할을 정규화합니다.
 */
function normalizeCacheItem(item: PromptItemCache): void {
  item.role = normalizeCacheRole(item.role);
}

/**
 * Normalizes a plain-like prompt item after checking its discriminator.
 * 판별자를 확인한 뒤 일반 계열 프롬프트 항목을 정규화합니다.
 */
function normalizePlainPromptItem(item: PromptItem): void {
  if (item.type === "plain" || item.type === "jailbreak" || item.type === "cot") {
    normalizePlainLikeItem(item);
  }
}

/**
 * Normalizes a role2 prompt item after checking its discriminator.
 * 판별자를 확인한 뒤 보조 역할 프롬프트 항목을 정규화합니다.
 */
function normalizeRole2PromptItem(item: PromptItem): void {
  if (
    item.type === "persona" ||
    item.type === "description" ||
    item.type === "authornote" ||
    item.type === "memory"
  ) {
    normalizeRole2Item(item);
  }
}

/**
 * Normalizes a cache prompt item after checking its discriminator.
 * 판별자를 확인한 뒤 캐시 프롬프트 항목을 정규화합니다.
 */
function normalizeCachePromptItem(item: PromptItem): void {
  if (item.type === "cache") normalizeCacheItem(item);
}

const PROMPT_ITEM_NORMALIZERS = new Map<string, (item: PromptItem) => void>([
  ["plain", normalizePlainPromptItem],
  ["jailbreak", normalizePlainPromptItem],
  ["cot", normalizePlainPromptItem],
  ["persona", normalizeRole2PromptItem],
  ["description", normalizeRole2PromptItem],
  ["authornote", normalizeRole2PromptItem],
  ["memory", normalizeRole2PromptItem],
  ["cache", normalizeCachePromptItem],
]);

/**
 * Normalizes one prompt item in place using its discriminator.
 * 판별자를 사용해 프롬프트 항목 하나를 제자리에서 정규화합니다.
 */
function normalizePromptItem(item: PromptItem | null | undefined): void {
  if (!item || typeof item !== "object") return;
  PROMPT_ITEM_NORMALIZERS.get(item.type)?.(item);
}

export function normalizePromptTemplate(
  template: PromptItem[] | null | undefined,
): PromptItem[] | null {
  if (!Array.isArray(template)) return null;

  const normalized = safeStructuredClone(template);
  for (const item of normalized) normalizePromptItem(item);
  return normalized;
}
