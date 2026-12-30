import { z } from "zod";

/**
 * Schema for one chat request entry inspected or mutated by trigger IO effects.
 * 트리거 IO 이펙트가 조회·수정하는 채팅 요청 항목의 스키마.
 */
export const displayChatEntrySchema = z.strictObject({
  role: z.string().optional(),
  content: z.unknown().optional(),
});
export type DisplayChatEntry = z.infer<typeof displayChatEntrySchema>;

type OpaqueBox = { value: unknown };

/**
 * Mutable array container for opaque user-authored JSON array trigger variables.
 * 불투명한 사용자 작성 JSON 배열 트리거 변수를 위한 가변 배열 컨테이너.
 */
export class TriggerJsonArray {
  private readonly items: OpaqueBox[];

  constructor(boxes: OpaqueBox[]) {
    this.items = boxes;
  }

  get length(): number {
    return this.items.length;
  }

  at(index: number): unknown {
    return this.items[index]?.value;
  }

  set(index: number, value: unknown): void {
    this.items[index] = { value };
  }

  push(value: unknown): void {
    this.items.push({ value });
  }

  pop(): unknown {
    return this.items.pop()?.value;
  }

  shift(): unknown {
    return this.items.shift()?.value;
  }

  unshift(value: unknown): void {
    this.items.unshift({ value });
  }

  splice(start: number, deleteCount: number, ...values: string[]): void {
    this.items.splice(
      start,
      deleteCount,
      ...values.map((value): OpaqueBox => ({ value })),
    );
  }

  slice(start?: number, end?: number): TriggerJsonArray {
    return new TriggerJsonArray(this.items.slice(start, end));
  }

  indexOf(value: unknown): number {
    return this.items.findIndex((box) => box.value === value);
  }

  join(separator?: string): string {
    return this.items.map((box) => box.value).join(separator);
  }

  toJSON(): unknown {
    return this.items.map((box) => box.value);
  }
}

type JsonParseResult =
  | { ok: true; value: unknown }
  | { ok: false };

function parseJsonRaw(text: string): JsonParseResult {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

export function parseJsonTextValue(text: string): unknown {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  return parsed.value;
}

export function parseJsonArrayText(text: string): TriggerJsonArray | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok || !Array.isArray(parsed.value)) return null;
  const boxes: OpaqueBox[] = [];
  for (const item of parsed.value) {
    boxes.push({ value: item });
  }
  return new TriggerJsonArray(boxes);
}

export function parseJsonObjectText(text: string): object | null {
  const parsed = parseJsonRaw(text);
  if (
    !parsed.ok ||
    parsed.value === null ||
    typeof parsed.value !== "object" ||
    Array.isArray(parsed.value)
  ) {
    return null;
  }
  return parsed.value;
}

export function parseJsonChatArrayText(
  text: string,
): DisplayChatEntry[] | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  const arr = z.array(displayChatEntrySchema).safeParse(parsed.value);
  return arr.success ? arr.data : null;
}

export function parseJsonIncludesText(
  text: string,
  needle: string,
): boolean | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  if (Array.isArray(parsed.value)) return parsed.value.includes(needle);
  if (typeof parsed.value === "string") return parsed.value.includes(needle);
  return null;
}

export function getArrayItem<T>(
  items: ArrayLike<T>,
  index: number,
): T | undefined {
  return items[index];
}

export function getRecordItem<T>(
  record: Record<string, T>,
  key: string,
): T | undefined {
  return record[key];
}

export function getOptionalJsonItem(record: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(record, key)?.value;
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function getStringItem(
  value: string,
  index: number,
): string | undefined {
  return value[index];
}

export function jsonValueToVarString(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (typeof value === "string") return value;
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
