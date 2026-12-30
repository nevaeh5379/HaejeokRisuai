/**
 * Decoding of submodel tag responses.
 * 보조 모델 태그 응답 디코딩 모듈.
 */
import { z } from "zod";

const textValueSchema = z.union([z.string(), z.number(), z.boolean()]);
type TextValue = z.infer<typeof textValueSchema>;

const outputTextPartSchema = z.strictObject({
  type: z.literal("output_text"),
  text: textValueSchema.optional(),
});

const responseBlockSchema = z.strictObject({
  type: z.string().optional(),
  thought: z.boolean().optional(),
  text: textValueSchema.optional(),
  content: z.array(outputTextPartSchema).optional(),
});
type ResponseBlock = z.infer<typeof responseBlockSchema>;

const responseContentSchema = z.union([
  textValueSchema,
  z.array(responseBlockSchema),
]);
type ResponseContent = z.infer<typeof responseContentSchema>;

const tagResponseChoiceSchema = z.strictObject({
  message: z
    .strictObject({ content: responseContentSchema.optional() })
    .optional(),
  text: responseContentSchema.optional(),
});

const tagResponseTextItemSchema = z.strictObject({
  text: textValueSchema.optional(),
});

const tagResponseCandidateSchema = z.strictObject({
  content: z
    .strictObject({ parts: z.array(responseBlockSchema).optional() })
    .optional(),
});

const tagResponseSchema = z.strictObject({
  choices: z.array(tagResponseChoiceSchema).optional(),
  message: z
    .strictObject({ content: responseContentSchema.optional() })
    .optional(),
  output_text: textValueSchema.optional(),
  text: textValueSchema.optional(),
  output: responseContentSchema.optional(),
  results: z.array(tagResponseTextItemSchema).optional(),
  generations: z.array(tagResponseTextItemSchema).optional(),
  data: z.array(responseContentSchema).optional(),
  content: responseContentSchema.optional(),
  candidates: z.array(tagResponseCandidateSchema).optional(),
});

type ParsedTagResponse = z.infer<typeof tagResponseSchema>;

const responseBlocksSchema = z.array(responseBlockSchema);

/** Extracts visible text from one response block, skipping reasoning/thinking blocks. */
function extractBlockText(block: ResponseBlock): string | null {
  if (block.type === "thinking" || block.thought) return null;
  if (block.text !== undefined) return String(block.text);
  if (!block.content) return "";
  return block.content
    .flatMap((part) => [String(part.text ?? "")])
    .join("\n");
}

function firstText(
  items: readonly { text?: TextValue }[] | undefined,
): TextValue | undefined {
  return items?.at(0)?.text;
}

/** Picks the first present tag candidate from a parsed provider response. */
function firstCandidate(data: ParsedTagResponse): ResponseContent | undefined {
  const firstChoice = data.choices?.at(0);
  const candidates: (ResponseContent | undefined)[] = [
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
  return candidates.find((item) => item !== undefined);
}

function resolveBlocks(
  data: ParsedTagResponse,
  candidate: ResponseContent,
): ResponseBlock[] | null {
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
  if (result === undefined) {
    throw new Error("The submodel returned no image tags");
  }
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
