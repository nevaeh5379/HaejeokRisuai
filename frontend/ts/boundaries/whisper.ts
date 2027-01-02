import { z } from "zod";

const whisperTimestampSchema = z.tuple([
  z.number(),
  z.number().nullable(),
]);

const whisperChunkSchema = z.object({
  timestamp: whisperTimestampSchema,
  text: z.string(),
});

const whisperOutputSchema = z.object({
  text: z.string().optional(),
  chunks: z.array(whisperChunkSchema).optional(),
});

const whisperProgressSchema = z.object({
  name: z.string(),
  file: z.string(),
  status: z.string(),
  progress: z.number().optional(),
});

export type WhisperProgressEntry = z.infer<typeof whisperProgressSchema>;
export type WhisperProgressState = Record<string, WhisperProgressEntry>;
export type WhisperChunk = z.infer<typeof whisperChunkSchema>;

/**
 * Parses a local Whisper transcription result into timestamp chunks.
 * 로컬 Whisper 전사 결과를 타임스탬프 청크로 파싱함.
 *
 * @param raw - Unknown transcription result from the pipeline. 파이프라인에서 온 알 수 없는 전사 결과.
 * @returns Validated timestamp chunks. 검증된 타임스탬프 청크 목록.
 */
export function parseWhisperChunks(raw: unknown): WhisperChunk[] {
  const candidate: unknown = Array.isArray(raw) ? raw[0] : raw;
  const parsed = whisperOutputSchema.parse(candidate);
  return parsed.chunks ?? [];
}

/**
 * Builds a progress callback that reports download progress as text.
 * 다운로드 진행 상황을 텍스트로 보고하는 진행 콜백을 만듦.
 *
 * @param stats - Progress state accumulated by the callback. 콜백이 누적하는 진행 상태.
 * @param onProgress - Callback receiving formatted progress text. 형식화된 진행 텍스트를 받는 콜백.
 * @returns Progress callback for the pipeline. 파이프라인용 진행 콜백.
 */
export function createWhisperProgressHandler(
  stats: WhisperProgressState,
  onProgress: (text: string) => void,
): (progress: unknown) => void {
  return (progress: unknown) => {
    const parsed = whisperProgressSchema.safeParse(progress);
    if (!parsed.success) {
      return;
    }
    stats[`${parsed.data.name}${parsed.data.file}`] = parsed.data;
    onProgress(
      Object.values(stats)
        .map(
          (v) =>
            `${v.name}-${v.file}: ${v.status} ${v.progress ? `[${v.progress.toFixed(2)}%]` : ""}`,
        )
        .join("\n"),
    );
  };
}

/**
 * Invokes an untyped Whisper transcriber pipeline and returns parsed chunks.
 * 비정형 Whisper 전사 파이프라인을 호출해 파싱된 청크를 반환함.
 *
 * @param transcriber - Pipeline function returned by `@huggingface/transformers`. `@huggingface/transformers`가 반환한 파이프라인 함수.
 * @param combined - Combined mono audio samples. 합쳐진 모노 오디오 샘플.
 * @param sourceLang - Optional source language code. 선택적 원본 언어 코드.
 * @returns Validated timestamp chunks. 검증된 타임스탬프 청크 목록.
 */
export async function runWhisperTranscriber(
  transcriber: (
    audio: Float32Array,
    options: { return_timestamps: true; language: string | undefined },
  ) => Promise<unknown>,
  combined: Float32Array,
  sourceLang: string | null,
): Promise<WhisperChunk[]> {
  const rawResult: unknown = await transcriber(combined, {
    return_timestamps: true,
    language: sourceLang ?? undefined,
  });
  return parseWhisperChunks(rawResult);
}
