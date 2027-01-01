import { z } from "zod";

/**
 * Strict translator preset payload schema shared across storage defaults and
 * `.risutl` import/export validation.
 * 저장소 기본값과 `.risutl` 가져오기/내보내기 검증이 공유하는 엄격 번역기 프리셋 스키마.
 */
export const translatorPresetValueSchema = z.strictObject({
  name: z.string(),
  prompt: z.string(),
  maxResponse: z.number().finite(),
});

/**
 * Translator preset record inferred from {@link translatorPresetValueSchema}.
 * {@link translatorPresetValueSchema}에서 추론한 번역기 프리셋 레코드 타입.
 */
export type TranslatorPreset = z.infer<typeof translatorPresetValueSchema>;
