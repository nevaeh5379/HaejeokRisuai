/**
 * Decoding of submodel tag responses.
 * 보조 모델 태그 응답 디코딩 모듈.
 */
import { z } from "zod";

/** One step of a candidate path: an object key or an array index. 후보 경로의 한 단계 (객체 키 또는 배열 인덱스). */
export type CandidateSegment = string | number;

const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const outputTextPartSchema = z.object({
  type: z.unknown().optional(),
  text: z.unknown().optional(),
});

const responseBlockSchema = z.object({
  type: z.unknown().optional(),
  thought: z.unknown().optional(),
  text: z.unknown().optional(),
  content: z.unknown().optional(),
});

const tagResponseChoiceSchema = z.object({
  message: z
    .object({ content: z.unknown().optional() })
    .optional()
    .catch(undefined),
  text: z.unknown().optional(),
});

const tagResponseTextItemSchema = z.object({
  text: z.unknown().optional(),
});

const tagResponseCandidateSchema = z.object({
  content: z
    .object({ parts: z.unknown().optional() })
    .optional()
    .catch(undefined),
});

const tagResponseSchema = z.object({
  choices: z
    .array(tagResponseChoiceSchema.optional().catch(undefined))
    .optional()
    .catch(undefined),
  message: z
    .object({ content: z.unknown().optional() })
    .optional()
    .catch(undefined),
  output_text: z.unknown().optional(),
  text: z.unknown().optional(),
  output: z.unknown().optional(),
  results: z
    .array(tagResponseTextItemSchema.optional().catch(undefined))
    .optional()
    .catch(undefined),
  generations: z
    .array(tagResponseTextItemSchema.optional().catch(undefined))
    .optional()
    .catch(undefined),
  data: z.array(z.unknown()).optional().catch(undefined),
  content: z.unknown().optional(),
  candidates: z
    .array(tagResponseCandidateSchema.optional().catch(undefined))
    .optional()
    .catch(undefined),
});

type ParsedTagResponse = z.infer<typeof tagResponseSchema>;

/** Reads an own enumerable property while blocking prototype-chain keys. 프로토타입 체인 키를 차단하며 자체 열거 속성을 읽는다. */
function readOwnProperty(target: object, key: string): unknown {
  if (BLOCKED_KEYS.has(key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(target)) {
    if (entryKey === key) {
      const value: unknown = entryValue;
      return value;
    }
  }
  return undefined;
}

/** Walks a value along a path of object keys and array indices. 객체 키와 배열 인덱스 경로로 값을 탐색한다. */
export function readCandidate(
  value: unknown,
  path: CandidateSegment[],
): unknown {
  let current: unknown = value;
  for (const segment of path) {
    if (current === null || current === undefined) return undefined;
    if (typeof segment === "number") {
      if (!Array.isArray(current)) return undefined;
      const item: unknown = current[segment];
      current = item;
      continue;
    }
    if (typeof current !== "object") return undefined;
    current = readOwnProperty(current, segment);
  }
  return current;
}

/** Checks whether a response block is visible text rather than reasoning. 응답 블록이 추론 블록이 아닌 표시 텍스트인지 확인한다. */
function isVisibleBlock(block: unknown): boolean {
  const parsed = responseBlockSchema.safeParse(block);
  if (!parsed.success) return true;
  return parsed.data.type !== "thinking" && !parsed.data.thought;
}

/** Extracts the visible text of a response block. 응답 블록의 표시 텍스트를 추출한다. */
function blockText(block: unknown): string {
  const parsed = responseBlockSchema.safeParse(block);
  if (!parsed.success) return "";
  const direct = parsed.data.text;
  if (direct !== undefined && direct !== null) return String(direct);
  const parts = parsed.data.content;
  if (!Array.isArray(parts)) return "";
  const texts: string[] = [];
  for (const part of parts) {
    const parsedPart = outputTextPartSchema.safeParse(part);
    if (!parsedPart.success || parsedPart.data.type !== "output_text") continue;
    const text = parsedPart.data.text;
    texts.push(text === undefined || text === null ? "" : String(text));
  }
  return texts.join("\n");
}

/** Reads the text field of the first item in a candidate list. 후보 목록 첫 항목의 text 필드를 읽는다. */
function firstItemText(
  items: readonly ({ text?: unknown } | undefined)[] | undefined,
): unknown {
  return items?.at(0)?.text;
}

/** Picks the first present tag candidate from a parsed provider response. 파싱된 제공자 응답에서 첫 번째 유효 태그 후보를 선택한다. */
function firstCandidate(data: ParsedTagResponse): unknown {
  const firstChoice = data.choices?.at(0);
  const candidates = [
    firstChoice?.message?.content,
    firstChoice?.text,
    data.message?.content,
    data.output_text,
    data.text,
    data.output,
    firstItemText(data.results),
    firstItemText(data.generations),
    data.data?.at(0),
  ];
  return candidates.find((item) => item !== undefined && item !== null);
}

/**
 * Extracts tag text from supported provider response shapes, excluding thinking blocks.
 * 지원하는 제공자 응답 형식에서 사고 블록을 제외한 태그 텍스트를 추출한다.
 *
 * @param data - Parsed JSON response from the submodel. 보조 모델의 파싱된 JSON 응답.
 * @returns Joined visible text; final tag cleanup runs in the shared runner. 합쳐진 표시 텍스트 (최종 태그 정리는 공통 실행기에서 처리).
 * @throws When no supported text field or block list exists. 지원하는 텍스트 필드나 블록 목록이 없을 때 예외를 던진다.
 */
export function decodeIllustrationTagResponse(data: unknown): string {
  const parsed = tagResponseSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error("The submodel returned no image tags");
  }
  const result = firstCandidate(parsed.data);
  if (typeof result === "string") return result;
  const blocks = Array.isArray(result)
    ? result
    : (parsed.data.content ??
      parsed.data.candidates?.at(0)?.content?.parts);
  if (!Array.isArray(blocks)) {
    throw new Error("The submodel returned no image tags");
  }
  return blocks
    .filter((block) => isVisibleBlock(block))
    .map((block) => blockText(block))
    .join("\n");
}