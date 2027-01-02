"use strict";

const DEFAULT_MESSAGE_PAGE_LIMIT = 40;
const MAX_MESSAGE_PAGE_LIMIT = 500;

interface MessagePageOptions {
  limit?: string | number | null;
  before?: string | number | null;
}

interface MessagePage<T> {
  messages: T[];
  offset: number;
  total: number;
  hasMore: boolean;
}

function normalizePageInteger(
  value?: string | number | null,
  fallback?: number,
  maximum: number = Number.MAX_SAFE_INTEGER,
): number | undefined {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, maximum);
}

function paginateMessages<T>(
  messages?: readonly T[],
  options: MessagePageOptions = {},
): MessagePage<T> {
  const source: readonly T[] = Array.isArray(messages) ? messages : [];
  const total = source.length;
  const limit = Math.max(
    1,
    normalizePageInteger(
      options.limit,
      DEFAULT_MESSAGE_PAGE_LIMIT,
      MAX_MESSAGE_PAGE_LIMIT,
    ) ?? DEFAULT_MESSAGE_PAGE_LIMIT,
  );
  const end = normalizePageInteger(options.before, total, total) ?? total;
  const offset = Math.max(0, end - limit);

  return {
    messages: source.slice(offset, end),
    offset,
    total,
    hasMore: offset > 0,
  };
}

export {
  DEFAULT_MESSAGE_PAGE_LIMIT,
  MAX_MESSAGE_PAGE_LIMIT,
  normalizePageInteger,
  paginateMessages,
};