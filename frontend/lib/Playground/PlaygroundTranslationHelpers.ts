import { z } from "zod";
import { runTranslator } from "src/ts/translator/translator";
import { tokenize } from "src/ts/tokenizer/tokenizer";

const PREVIOUS_CONTENT_NOTE =
  "Previous Content is the content that was translated before the current content. This is used to keep the context of the translation. do not retranslate or return it.";

const bulkJsonItemSchema = z.looseObject({
  text: z.string().optional(),
});

const bulkJsonValueSchema = z.json();
const bulkJsonArraySchema = z.array(bulkJsonValueSchema);
type BulkJsonValue = z.infer<typeof bulkJsonValueSchema>;

type BulkInput = {
  chunks: string[];
  jsonMode: boolean;
};

type BulkChunkContext = {
  sourceLang: string;
  outputLang: string;
  keepContext: boolean;
  prContexts: string[];
  baseLabel: string;
  onProgress: (text: string) => void;
};

export type BulkTranslationOptions = {
  rawInput: string;
  sourceLang: string;
  outputLang: string;
  keepContext: boolean;
  onProgress: (text: string) => void;
  onOutput: (text: string) => void;
};

/**
 * Extracts the `text` field from one parsed JSON array entry when it is a string.
 * 파싱된 JSON 배열 항목에서 문자열 `text` 필드를 추출합니다.
 *
 * @param item - Parsed JSON value from the array. 배열에서 파싱된 JSON 값입니다.
 * @returns The text field or an empty string. 텍스트 필드 또는 빈 문자열입니다.
 */
function getBulkItemText(item: BulkJsonValue): string {
  const parsed = bulkJsonItemSchema.safeParse(item);
  if (!parsed.success) {
    return "";
  }
  return parsed.data.text ?? "";
}

/**
 * Splits bulk translator input into chunks while preserving the legacy JSON/plain-text mode.
 * 벌크 번역기 입력을 분할하며 기존 JSON/일반 텍스트 모드를 유지합니다.
 *
 * @param rawInput - Raw text entered by the user. 사용자가 입력한 원본 텍스트입니다.
 * @returns Parsed chunks and whether JSON mode is active. 파싱된 청크와 JSON 모드 활성화 여부입니다.
 */
function parseBulkInput(rawInput: string): BulkInput {
  try {
    const parsed: unknown = JSON.parse(rawInput.trim());
    const arrayResult = bulkJsonArraySchema.safeParse(parsed);
    if (arrayResult.success) {
      return {
        chunks: arrayResult.data.map(getBulkItemText),
        jsonMode: true,
      };
    }
    return { chunks: [], jsonMode: true };
  } catch {
    return { chunks: rawInput.split("\n\n"), jsonMode: false };
  }
}

/**
 * Formats translated chunks back into either pretty JSON or double-newline text.
 * 번역된 청크를 들여쓰기된 JSON 또는 빈 줄 두 개로 구분된 텍스트로 되돌립니다.
 *
 * @param rawInput - Original raw input used for JSON mode. JSON 모드에 사용한 원본 입력입니다.
 * @param translatedChunks - Chunks translated so far. 지금까지 번역된 청크입니다.
 * @param jsonMode - Whether the input is handled as JSON. 입력을 JSON으로 처리할지 여부입니다.
 * @returns Formatted output text. 형식화된 출력 텍스트입니다.
 */
function formatBulkOutput(
  rawInput: string,
  translatedChunks: readonly string[],
  jsonMode: boolean,
): string {
  if (!jsonMode) {
    const joined = translatedChunks.join("\n\n");
    console.log(joined);
    return joined;
  }

  const parsed: unknown = JSON.parse(rawInput);
  const arrayResult = bulkJsonArraySchema.safeParse(parsed);
  if (!arrayResult.success) {
    return JSON.stringify(parsed, null, 2);
  }

  const items = arrayResult.data;
  for (let i = 0; i < items.length; i++) {
    const translated = translatedChunks[i];
    const item = items[i];
    if (
      translated &&
      typeof item === "object" &&
      item !== null &&
      !Array.isArray(item)
    ) {
      item.text = translated;
    }
  }
  return JSON.stringify(items, null, 2);
}

/**
 * Translates one non-empty chunk with optional previous-context notes.
 * 선택적 이전 문맥 메모와 함께 비어 있지 않은 청크 하나를 번역합니다.
 *
 * @param chunk - Chunk text to translate. 번역할 청크 텍스트입니다.
 * @param context - Translation settings, context buffer, and progress callback. 번역 설정, 문맥 버퍼, 진행 콜백입니다.
 * @returns Translated chunk text. 번역된 청크 텍스트입니다.
 */
async function translateChunkWithContext(
  chunk: string,
  context: BulkChunkContext,
): Promise<string> {
  const prContext = context.prContexts.join("\n\n");
  context.onProgress(context.baseLabel);

  if (prContext) {
    const tokenCount = await tokenize(prContext);
    context.onProgress(`${context.baseLabel} (previous ${tokenCount} tokens)`);
  }

  const translatedChunk = await runTranslator(
    chunk,
    context.sourceLang,
    context.outputLang,
    {
      translatorNote: prContext
        ? `<Previous Content>${prContext.trim()}</Previous Content>\n${PREVIOUS_CONTENT_NOTE}`
        : "",
    },
  );

  if (context.keepContext) {
    context.prContexts.push(
      `<Original>${chunk}</Original><Translated>${translatedChunk}</Translated>`,
    );
  }

  return translatedChunk;
}

/**
 * Runs the bulk translation flow while reporting progress and incremental output.
 * 진행 상황과 점진적 출력을 보고하면서 벌크 번역 흐름을 실행합니다.
 *
 * @param options - Bulk translation input, settings, and callbacks. 벌크 번역 입력, 설정, 콜백입니다.
 * @returns Resolves when all chunks and the final output have been processed. 모든 청크와 최종 출력 처리가 끝나면 완료됩니다.
 */
export async function translateBulk(
  options: BulkTranslationOptions,
): Promise<void> {
  const parsedInput = parseBulkInput(options.rawInput);
  const prContexts: string[] = [];
  const translatedChunks: string[] = [];
  const format = (): string =>
    formatBulkOutput(options.rawInput, translatedChunks, parsedInput.jsonMode);

  for (let i = 0; i < parsedInput.chunks.length; i++) {
    const chunk = parsedInput.chunks[i];
    if (chunk.trim().length === 0) {
      translatedChunks.push(chunk);
      continue;
    }

    if (prContexts.length > 10) {
      prContexts.shift();
    }

    const baseLabel = `(${i + 1} of ${parsedInput.chunks.length})`;
    try {
      const translatedChunk = await translateChunkWithContext(chunk, {
        sourceLang: options.sourceLang,
        outputLang: options.outputLang,
        keepContext: options.keepContext,
        prContexts,
        baseLabel,
        onProgress: options.onProgress,
      });
      translatedChunks.push(translatedChunk);
    } catch (error) {
      console.error(error);
      translatedChunks.push(chunk);
    }

    try {
      options.onOutput(format());
    } catch {
      // Incremental formatting errors are intentionally ignored.
      // 증분 형식화 오류는 의도적으로 무시합니다.
    }
  }

  options.onOutput(format());
}
