import { parseChatML } from "../parser/chatML";
import { defaultTranslatorPrompt } from "./presets";
import { getCurrentTranslatorPreset } from "./translatorShared";
import { alertError } from "../gui/alert";
import { requestChatData } from "../process/request/chatRequestOrchestrator";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { LLMCacheStorage } from "./translatorCache";

/** Options accepted by the LLM translation backend.
 * LLM 번역 백엔드가 받는 옵션입니다. */
export type LlmTranslateArg = {
  to: string;
  from: string;
  regenerate?: boolean;
  translatorNote?: string;
};

const styleDecodeRegex = /<risu-style>(.+?)<\/risu-style>/gms;

/**
 * Resolves the translator note: the argument value wins, otherwise the
 * active character's stored note is read.
 * 번역기 노트를 해석합니다: 인자 값이 우선하며, 없으면 활성 캐릭터에
 * 저장된 노트를 읽습니다.
 *
 * @param translatorNote - Note passed by the caller. / 호출자가 전달한 노트.
 * @returns The resolved translator note. / 해석된 번역기 노트.
 */
async function readTranslatorNote(
  translatorNote: string | undefined,
): Promise<string> {
  if (translatorNote) return translatorNote;
  const activeChaId = activeSelection.chaId;
  if (!activeChaId) return "";
  const sql = await getSqlStorage();
  try {
    const currentChar = await sql.character.read(
      activeChaId,
      "type",
      "translatorNote",
    );
    return currentChar.translatorNote ?? "";
  } catch {
    return "";
  }
}

/**
 * Decodes inline `<risu-style>` markup into placeholder tags.
 * 인라인 `<risu-style>` 마크업 자리표시자 태그로 디코딩합니다.
 *
 * @param text - Source text. / 원본 텍스트.
 * @returns Decoded text and the captured style payloads. / 디코딩된 텍스트와 캡처된 스타일 페이로드.
 */
function decodeInlineStyles(text: string): {
  decodedText: string;
  styleDecodes: string[];
} {
  const styleDecodes: string[] = [];
  const decodedText = text.replace(
    styleDecodeRegex,
    (match: string, p1: string) => {
      styleDecodes.push(p1);
      return `<style-data style-index="${styleDecodes.length - 1}"></style-data>`;
    },
  );
  return { decodedText, styleDecodes };
}

/**
 * Restores inline style payloads from placeholder tags.
 * 자리표시자 태그에서 인라인 스타일 페이로드를 복원합니다.
 *
 * @param result - Translated result text. / 번역된 결과 텍스트.
 * @param styleDecodes - Captured style payloads. / 캡처된 스타일 페이로드.
 * @returns The result with styles restored. / 스타일이 복원된 결과.
 */
function restoreInlineStyles(result: string, styleDecodes: string[]): string {
  return result
    .replace(
      /<style-data style-index="(\d+)" ?\/?>/g,
      (match: string, p1: string) => {
        return styleDecodes[parseInt(p1)] ?? "";
      },
    )
    .replace(/<\/style-data>/g, "");
}

/**
 * Builds the OpenAI chat messages for the LLM translation prompt.
 * LLM 번역 프롬프트를 위한 OpenAI 채팅 메시지를 구성합니다.
 *
 * @param arg - Translation options. / 번역 옵션.
 * @param text - Decoded source text. / 디코딩된 원본 텍스트.
 * @param translatorNote - Resolved translator note. / 해석된 번역기 노트.
 * @param prompt - Raw prompt template. / 원본 프롬프트 템플릿.
 * @returns Chat messages for the request. / 요청용 채팅 메시지.
 */
function buildTranslationMessages(
  arg: LlmTranslateArg,
  text: string,
  translatorNote: string,
  prompt: string,
): OpenAIChat[] {
  const parsedPrompt = parseChatML(
    prompt
      .replaceAll("{{slot::from}}", arg.from)
      .replaceAll("{{slot}}", arg.to)
      .replaceAll("{{solt::content}}", text)
      .replaceAll("{{slot::content}}", text)
      .replaceAll("{{slot::tnote}}", translatorNote),
  );
  if (parsedPrompt) return parsedPrompt;
  const fallbackPrompt = prompt
    .replaceAll("{{slot}}", arg.to)
    .replaceAll("{{slot::tnote}}", translatorNote)
    .replaceAll("{{slot::from}}", arg.from);
  return [
    {
      role: "system",
      content: fallbackPrompt,
    },
    {
      role: "user",
      content: text,
    },
  ];
}

//TODO 문법 정의하는 곳에 넣기
/**
 * Translates text through the configured LLM, using the local cache when
 * regeneration is not requested.
 * 재생성이 요청되지 않으면 로컬 캐시를 사용하여 설정된 LLM으로 텍스트를
 * 번역합니다.
 *
 * @param text - Source text. / 원본 텍스트.
 * @param arg - Translation options. / 번역 옵션.
 * @returns The translated text. / 번역된 텍스트.
 */
export async function translateLLM(
  text: string,
  arg: LlmTranslateArg,
): Promise<string> {
  if (!arg.regenerate) {
    const cacheMatch = await LLMCacheStorage.getItem<string>(text);
    if (cacheMatch !== null) return cacheMatch;
  }

  const { decodedText, styleDecodes } = decodeInlineStyles(text);

  // const db = appSettings;
  console.log(arg.translatorNote);
  const translatorNote = await readTranslatorNote(arg.translatorNote);
  console.log(translatorNote);

  const preset = await getCurrentTranslatorPreset();
  const prompt = preset.prompt || defaultTranslatorPrompt;
  const formated = buildTranslationMessages(
    arg,
    decodedText,
    translatorNote,
    prompt,
  );
  const rq = await requestChatData(
    {
      formated,
      bias: {},
      useStreaming: false,
      noMultiGen: true,
      maxTokens: preset.maxResponse,
    },
    "translate",
  );

  if (rq.type === "fail") {
    void alertError(rq.result);
    return decodedText;
  }
  if (rq.type === "streaming" || rq.type === "multiline") {
    void alertError("Unexpected response type");
    return decodedText;
  }
  const result = restoreInlineStyles(rq.result, styleDecodes);
  await LLMCacheStorage.setItem(decodedText, result);
  return result;
}
