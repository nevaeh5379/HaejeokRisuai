/**
 * Decoding of submodel tag responses.
 * 보조 모델 태그 응답 디코딩 모듈.
 */
import { z } from "zod";

const outputTextPartSchema = z.object({
  type: z.literal("output_text"),
  text: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

const responseBlockSchema = z.object({
  type: z.string().optional().catch(undefined),
  thought: z.boolean().optional().catch(undefined),
  text: z.union([z.string(), z.number(), z.boolean()]).optional().catch(undefined),
  content: z.array(outputTextPartSchema.optional().catch(undefined)).optional().catch(undefined),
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

const responseBlocksSchema = z.array(
  responseBlockSchema.optional().catch(undefined),
);

type ResponseBlock = z.infer<typeof responseBlockSchema>;

/** Extracts visible text from one response block, skipping reasoning/thinking blocks. */
function extractBlockText(block: ResponseBlock | undefined): string | null {
  if (!block) return "";
  if (block.type === "thinking" || block.thought) return null;
  if (block.text !== undefined) return String(block.text);
  if (!block.content) return "";
  return block.content
    .flatMap((part) => (part ? [String(part.text ?? "")] : []))
    .join("\n");
}

function firstText(
  items: readonly ({ text?: unknown } | undefined)[] | undefined,
): unknown {
  return items?.at(0)?.text;
}

/** Picks the first present tag candidate from a parsed provider response. */
function firstCandidate(data: ParsedTagResponse): unknown {
  const firstChoice = data.choices?.at(0);
  const candidates = [
    firstChoice?.message?.content,
    firstChoice?.text,
    data.message?.content,
    data.output_text,
    data.text,
    data.output,
    firstText(data.results),
    firstText(data.generations),
    data.data?.at(0),
  ];
  return candidates.find((item) => item !== undefined && item !== null);
}

function resolveBlocks(
  data: ParsedTagResponse,
  candidate: unknown,
): (ResponseBlock | undefined)[] | null {
  const raw = Array.isArray(candidate)
    ? candidate
    : (data.content ?? data.candidates?.at(0)?.content?.parts);
  const parsed = responseBlocksSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Extracts tag text from supported provider response shapes, excluding thinking blocks.
 *
 * 한국어: 지원하는 제공자 응답 형식에서 사고 블록을 제외한 태그 텍스트를 추출하는 함수.
 *
 * @param data - Parsed JSON response from the submodel. / 보조 모델의 파싱된 JSON 응답.
 * @returns Joined visible text; final tag cleanup runs in the shared runner. / 합쳐진 표시 텍스트.
 * @throws When no supported text field or block list exists. / 지원하는 텍스트 필드나 블록 목록이 없을 때 예외를 던진다.
 */
export function decodeIllustrationTagResponse(data: unknown): string {
  const parsed = tagResponseSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error("The submodel returned no image tags");
  }
  const result = firstCandidate(parsed.data);
  if (typeof result === "string") return result;
  const blocks = resolveBlocks(parsed.data, result);
  if (!blocks) {
    throw new Error("The submodel returned no image tags");
  }
  const texts: string[] = [];
  for (const block of blocks) {
    const text = extractBlockText(block);
    if (text !== null) texts.push(text);
  }
  return texts.join("\n");
}
