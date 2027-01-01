import { z } from "zod";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { alertError } from "../../gui/alert";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { runTranslator, translateVox } from "../../translator/translator";
import { globalFetch, loadAsset } from "../../core/globalApi.svelte";
import type { GlobalFetchResult } from "src/ts/core/globalApi/network/shared.ts";
import * as m from "src/paraglide/messages";
import { sleep } from "../../util/util";
import { runVITS } from "../models/transformers";
import {
  getTTSPreprocessors,
  getTTSPostprocessors,
  runHookPipeline,
  type AfterTTSContext,
  type AfterTTSResult,
  type TTSHookFn,
} from "./ttsHooks";

type TtsCharacter = CharacterFields | character;
type TtsCharacterInput = TtsCharacter | null | undefined;
type GptSoVitsConfig = NonNullable<CharacterFields["gptSoVitsConfig"]>;

interface TtsSettings {
  elevenLabKey: string;
  voicevoxUrl: string;
  openAIKey: string;
  NAIApiKey: string;
  huggingfaceKey: string;
  fishSpeechKey: string;
}

interface TtsHookContext {
  ttsMode: string;
  characterId: string;
}

interface PostprocessOutcome {
  audio: ArrayBuffer;
  mimeType: string;
  skip: boolean;
}

interface GptSoVitsRequestBody {
  text: string;
  text_lang?: GptSoVitsConfig["text_lang"];
  ref_audio_path?: string;
  ref_audio_name: string;
  ref_audio_data: string;
  prompt_text?: string | null;
  prompt_lang?: GptSoVitsConfig["prompt_lang"];
  top_p?: number;
  temperature?: number;
  speed_factor?: number;
  top_k?: number;
  text_split_method?: GptSoVitsConfig["text_split_method"];
  parallel_infer: boolean;
  ref_free: boolean;
}

const ALL_CHARACTER_READ_KEYS: [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
] = [CHARACTER_KEYS[0], ...CHARACTER_KEYS.slice(1)];

const audioBytesSchema = z.instanceof(Uint8Array);

const voicevoxMoraSchema = z.strictObject({
  text: z.string(),
  consonant: z.string().nullable().optional(),
  consonant_length: z.number().nullable().optional(),
  vowel: z.string(),
  vowel_length: z.number(),
  pitch: z.number(),
});
const voicevoxAccentPhraseSchema = z.strictObject({
  accent: z.number(),
  moras: z.array(voicevoxMoraSchema),
  pause_mora: voicevoxMoraSchema.nullable().optional(),
  is_interrogative: z.boolean().optional(),
});
const voicevoxQuerySchema = z.strictObject({
  accent_phrases: z.array(voicevoxAccentPhraseSchema),
  prePhonemeLength: z.number(),
  postPhonemeLength: z.number(),
  outputSamplingRate: z.number(),
  outputStereo: z.boolean(),
  kana: z.string(),
});
type VoicevoxQuery = z.infer<typeof voicevoxQuerySchema>;

const huggingfaceRetrySchema = z.strictObject({ estimated_time: z.number() });
const gptSoVitsPathSchema = z.strictObject({ message: z.string() });
const openAiFailureSchema = z.strictObject({
  error: z.strictObject({ message: z.string() }).partial(),
});
const elevenVoicesSchema = z.strictObject({
  voices: z.array(z.strictObject({ voice_id: z.string(), name: z.string() })),
});
const voicevoxSpeakersSchema = z.array(
  z.strictObject({
    name: z.string(),
    styles: z.array(
      z.strictObject({ name: z.string(), id: z.union([z.number(), z.string()]) }),
    ),
  }),
);

type OpenAiTtsConfig = NonNullable<CharacterFields["oaiTTSConfig"]>;

interface OpenAiSpeechParams {
  model: string;
  voice: string;
  format: string;
}

let sourceNode: AudioBufferSourceNode | null = null;

/**
 * Copies a Uint8Array view into a standalone ArrayBuffer so decoded audio can
 * be handed to WebAudio APIs that require a concrete ArrayBuffer.
 * Uint8Array 뷰를 독립된 ArrayBuffer로 복사해 구체적인 ArrayBuffer를 요구하는
 * WebAudio API에 디코드된 오디오를 넘길 수 있게 함.
 *
 * @param bytes - Source bytes. 원본 바이트.
 * @returns A fresh ArrayBuffer holding the same bytes. 같은 바이트를 담은 새 ArrayBuffer.
 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

/**
 * Decodes an unknown globalFetch payload into text for error reporting,
 * accepting both Uint8Array bodies and stringified error messages.
 * 오류 보고용 텍스트로 알 수 없는 globalFetch 페이로드를 디코드하며,
 * Uint8Array 본문과 문자열화된 오류 메시지 모두 허용함.
 *
 * @param data - Payload to describe. 설명할 페이로드.
 * @returns Decoded text. 디코드된 텍스트.
 */
function decodeResponseText(data: GlobalFetchResult["data"]): string {
  if (data instanceof Uint8Array) return new TextDecoder().decode(data);
  return typeof data === "string" ? data : JSON.stringify(data);
}

/**
 * Builds the hook context handed to TTS pre/postprocessor hooks.
 * TTS 전/후처리기 후크에 전달할 후크 컨텍스트를 생성함.
 *
 * @param character - Character being spoken for. 발화 대상 캐릭터.
 * @returns Hook context. 후크 컨텍스트.
 */
function hookContext(character: TtsCharacter): TtsHookContext {
  return { ttsMode: character.ttsMode ?? "", characterId: character.chaId };
}

/**
 * Applies one postprocessor hook to a fresh disposable copy of the audio and
 * interprets its replacement / mimeType / skip semantics.
 * 오디오의 새로운 소멸 가능 사본에 후처리기 후크 하나를 적용하고 대체 /
 * mimeType / skip 의미를 해석함.
 *
 * @param hook - Postprocessor hook. 후처리기 후크.
 * @param audio - Current base audio. 현재 기본 오디오.
 * @param mimeType - Current MIME type. 현재 MIME 타입.
 * @param ctx - Shared hook context. 공유 후크 컨텍스트.
 * @returns Next audio, MIME type, and skip flag. 다음 오디오, MIME 타입, skip 플래그.
 */
async function applyPostprocessor(
  hook: TTSHookFn<AfterTTSContext, AfterTTSResult>,
  audio: ArrayBuffer,
  mimeType: string,
  ctx: TtsHookContext,
): Promise<PostprocessOutcome> {
  const disposable = audio.slice(0); // fresh clone per hook
  let result: AfterTTSResult | void;
  try {
    result = await Promise.resolve().then(() =>
      hook({
        audio: disposable,
        mimeType,
        ttsMode: ctx.ttsMode,
        characterId: ctx.characterId,
      }),
    );
  } catch (err) {
    console.error(
      "[TTS postprocessor] threw, continuing with next hook:",
      err,
    );
    return { audio, mimeType, skip: false };
  }

  if (!result) return { audio, mimeType, skip: false };
  if (result.skip) return { audio, mimeType, skip: true };
  const nextAudio =
    result.audio && result.audio.byteLength > 0 ? result.audio : audio;
  return { audio: nextAudio, mimeType: result.mimeType || mimeType, skip: false };
}

/**
 * Run every registered TTS postprocessor hook against the audio bytes, honoring
 * replacement audio / mimeType / skip semantics. Before each hook invocation a
 * fresh slice of the current base audio is handed to the hook as its disposable
 * copy — the plugin sandbox postMessage layer transfers that buffer into the
 * iframe and neuters it on the host side, so reusing a single slice across
 * multiple hooks would leave all hooks after the first with a detached buffer.
 *
 * Returns the final audio bytes (possibly replaced by a hook), the final
 * mimeType, and whether a hook requested a skip.
 *
 * 등록된 모든 TTS 후처리기 후크에 오디오 바이트를 전달하며 오디오 대체 /
 * mimeType / skip 의미를 존중함. 각 후크 호출 전에 현재 기본 오디오의
 * 새로운 슬라이스를 소멸 가능 사본으로 전달함 — 플러그인 샌드박스의
 * postMessage 계층이 해당 버퍼를 iframe으로 전이하고 호스트 쪽에서 무력화하므로,
 * 하나의 슬라이스를 여러 후크에서 재사용하면 첫 번째 이후 모든 후크가 분리된
 * 버퍼를 받게 됨.
 *
 * 최종 오디오 바이트(후크에 의해 대체될 수 있음), 최종 mimeType, skip 요청 여부를 반환함.
 *
 * @param audio - Raw encoded audio. 인코딩된 원본 오디오.
 * @param mimeType - Audio MIME type. 오디오 MIME 타입.
 * @param ctx - Shared hook context. 공유 후크 컨텍스트.
 * @returns Final audio, MIME type, and skip flag. 최종 오디오, MIME 타입, skip 플래그.
 */
async function runPostprocessorPipeline(
  audio: ArrayBuffer,
  mimeType: string,
  ctx: TtsHookContext,
): Promise<PostprocessOutcome> {
  const hooks = getTTSPostprocessors();
  let currentAudio = audio;
  let currentMime = mimeType;

  for (const hook of hooks) {
    const outcome = await applyPostprocessor(
      hook,
      currentAudio,
      currentMime,
      ctx,
    );
    if (outcome.skip) {
      return { audio: currentAudio, mimeType: currentMime, skip: true };
    }
    currentAudio = outcome.audio;
    currentMime = outcome.mimeType;
  }

  return { audio: currentAudio, mimeType: currentMime, skip: false };
}

async function playAudio(
  audio: ArrayBuffer,
  mimeType: string,
  ctx: TtsHookContext,
): Promise<void> {
  const processed = await runPostprocessorPipeline(audio, mimeType, ctx);
  if (processed.skip) return;

  const audioContext = new AudioContext();
  const decoded = await audioContext.decodeAudioData(processed.audio);
  sourceNode = audioContext.createBufferSource();
  sourceNode.buffer = decoded;
  sourceNode.connect(audioContext.destination);
  sourceNode.start();
}

/**
 * Plays decoded audio through a GainNode so a custom volume can be applied.
 * GainNode를 경유해 디코드된 오디오를 재생하며 사용자 지정 볼륨을 적용함.
 *
 * @param audio - Decoded-ready audio bytes. 디코드 가능한 오디오 바이트.
 * @param volume - Gain value applied to playback. 재생에 적용할 게인 값.
 */
async function playAudioWithGain(
  audio: ArrayBuffer,
  volume: number,
): Promise<void> {
  const audioContext = new AudioContext();
  const decoded = await audioContext.decodeAudioData(audio);
  sourceNode = audioContext.createBufferSource();
  sourceNode.buffer = decoded;
  const gainNode = audioContext.createGain();
  gainNode.gain.value = volume;
  sourceNode.connect(gainNode);
  gainNode.connect(audioContext.destination);
  sourceNode.start();
}

/**
 * Resolves the character to speak for, falling back to the resident active
 * selection when no character was passed in.
 * 발화 대상 캐릭터를 해석하며, 캐릭터가 전달되지 않으면 현재 활성 선택을 사용함.
 *
 * @param input - Caller-provided character, if any. 호출자가 전달한 캐릭터(선택적).
 * @returns The character to use, or `null` when unresolvable. 사용할 캐릭터, 없으면 `null`.
 */
async function resolveTtsCharacter(
  input: TtsCharacterInput,
): Promise<TtsCharacter | null> {
  if (input) return input;
  const chaId = activeSelection.chaId;
  if (!chaId) return null;
  const sql = await getSqlStorage();
  return sql.character.read(chaId, ...ALL_CHARACTER_READ_KEYS);
}

/**
 * Loads the TTS provider credentials and endpoints from settings.
 * 설정에서 TTS 프로바이더 자격 증명과 엔드포인트를 불러옴.
 *
 * @returns Populated settings record. 값이 채워진 설정 레코드.
 */
async function loadTtsSettings(): Promise<TtsSettings> {
  const sql = await getSqlStorage();
  const settingValues = await sql.setting.getMany([
    "elevenLabKey",
    "voicevoxUrl",
    "openAIKey",
    "NAIApiKey",
    "huggingfaceKey",
    "fishSpeechKey",
  ]);
  return {
    elevenLabKey: settingValues.elevenLabKey ?? "",
    voicevoxUrl: (settingValues.voicevoxUrl ?? "").trim(),
    openAIKey: settingValues.openAIKey ?? "",
    NAIApiKey: settingValues.NAIApiKey ?? "",
    huggingfaceKey: settingValues.huggingfaceKey ?? "",
    fishSpeechKey: settingValues.fishSpeechKey ?? "",
  };
}

/**
 * Strips emphasis asterisks and, for quote-only characters, keeps just the
 * quoted segments joined together (empty string when nothing is quoted).
 * 강조 별표를 제거하고, 인용문만 읽는 캐릭터의 경우 인용된 구간만 이어 붙여
 * 유지함(인용문이 없으면 빈 문자열).
 *
 * @param character - Character whose reading mode applies. 읽기 모드가 적용될 캐릭터.
 * @param text - Raw message text. 원본 메시지 텍스트.
 * @returns Text ready for the preprocessor pipeline. 전처리 파이프라인용 텍스트.
 */
function applyTtsTextPreparation(character: TtsCharacter, text: string): string {
  const stripped = text.replace(/\*/g, "");
  if (!character.ttsReadOnlyQuoted) return stripped;
  const matches = stripped.match(/["「]([^"」\n]*)["」]/g);
  if (!matches || matches.length === 0) return "";
  return matches.map((match) => match.slice(1, -1)).join("");
}

function speakWithWebSpeech(text: string, character: TtsCharacter): void {
  const utterance = new SpeechSynthesisUtterance(text);
  const voices = speechSynthesis.getVoices();
  let voiceIndex = 0;
  for (let index = 0; index < voices.length; index++) {
    if (voices[index].name === character.ttsSpeech) voiceIndex = index;
  }
  utterance.voice = voices[voiceIndex];
  speechSynthesis.speak(utterance);
}

async function speakWithElevenLab(
  text: string,
  character: TtsCharacter,
  settings: TtsSettings,
): Promise<void> {
  const response = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${character.ttsSpeech}`,
    {
      body: JSON.stringify({ text, model_id: "eleven_multilingual_v2" }),
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(settings.elevenLabKey
          ? { "xi-api-key": settings.elevenLabKey }
          : {}),
      },
    },
  );
  if (response.status < 200 || response.status >= 300) {
    await alertError(await response.text());
    return;
  }
  const buffer = await response.arrayBuffer();
  const mimeType = response.headers.get("content-type") || "audio/mpeg";
  await playAudio(buffer, mimeType, hookContext(character));
}

function buildVoicevoxSynthesisBody(
  query: VoicevoxQuery,
  character: TtsCharacter,
) {
  const config = character.voicevoxConfig;
  return {
    accent_phrases: query.accent_phrases,
    speedScale: config?.SPEED_SCALE,
    pitchScale: config?.PITCH_SCALE,
    volumeScale: config?.VOLUME_SCALE,
    intonationScale: config?.INTONATION_SCALE,
    prePhonemeLength: query.prePhonemeLength,
    postPhonemeLength: query.postPhonemeLength,
    outputSamplingRate: query.outputSamplingRate,
    outputStereo: query.outputStereo,
    kana: query.kana,
  };
}

async function speakWithVoicevox(
  text: string,
  character: TtsCharacter,
  settings: TtsSettings,
): Promise<void> {
  const jpText = await translateVox(text);
  const queryResponse = await fetch(
    `${settings.voicevoxUrl}/audio_query?text=${jpText}&speaker=${character.ttsSpeech}`,
    { method: "POST", headers: { "Content-Type": "application/json" } },
  );
  if (queryResponse.status !== 200) return;
  const query = voicevoxQuerySchema.parse(await queryResponse.json());
  const synthesisResponse = await fetch(
    `${settings.voicevoxUrl}/synthesis?speaker=${character.ttsSpeech}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildVoicevoxSynthesisBody(query, character)),
    },
  );
  if (
    synthesisResponse.status !== 200 ||
    synthesisResponse.headers.get("content-type") !== "audio/wav"
  ) {
    return;
  }
  const buffer = await synthesisResponse.arrayBuffer();
  await playAudio(buffer, "audio/wav", hookContext(character));
}

/**
 * Plays a successful OpenAI speech response or reports its failure payload.
 * 성공한 OpenAI 음성 응답을 재생하거나 실패 페이로드를 보고함.
 *
 * @param response - globalFetch result. globalFetch 결과.
 * @param ctx - Hook context for playback. 재생용 후크 컨텍스트.
 */
async function reportOpenAiAudioResult(
  response: GlobalFetchResult,
  ctx: TtsHookContext,
): Promise<void> {
  if (response.ok) {
    try {
      const bytes = audioBytesSchema.parse(response.data);
      await playAudio(toArrayBuffer(bytes), "audio/mpeg", ctx);
    } catch (error) {
      await alertError(m.errors_httpError() + String(error));
    }
    return;
  }
  const failure = openAiFailureSchema.safeParse(response.data);
  if (failure.success && failure.data.error.message) {
    await alertError(m.errors_httpError() + failure.data.error.message);
    return;
  }
  await alertError(m.errors_httpError() + decodeResponseText(response.data));
}

/**
 * Resolves the OpenAI-compatible endpoint and API key for speech synthesis,
 * preferring the enabled per-character config over global settings.
 * 음성 합성용 OpenAI 호환 엔드포인트와 API 키를 해석하며, 활성화된
 * 캐릭터별 설정을 전역 설정보다 우선함.
 *
 * @param cfg - Enabled per-character config, if any. 활성화된 캐릭터별 설정(선택적).
 * @param settings - Global TTS settings. 전역 TTS 설정.
 * @returns Base URL and API key. 기본 URL과 API 키.
 */
function resolveOpenAiCredentials(
  cfg: OpenAiTtsConfig | null,
  settings: TtsSettings,
): { baseURL: string; apiKey: string } {
  let baseURL = cfg?.baseURL?.trim() || "https://api.openai.com/v1";
  while (baseURL.endsWith("/")) baseURL = baseURL.slice(0, -1);
  const apiKey = (cfg?.apiKey || settings.openAIKey || "").trim();
  return { baseURL, apiKey };
}

/**
 * Resolves the OpenAI speech model, voice, and response format, applying the
 * same legacy fallbacks as the original single-config path.
 * OpenAI 음성 모델, 음성, 응답 형식을 해석하며 기존과 동일한 레거시 대체값을
 * 적용함.
 *
 * @param cfg - Enabled per-character config, if any. 활성화된 캐릭터별 설정(선택적).
 * @param character - Character whose `oaiVoice` is the voice fallback. `oaiVoice`가 음성 대체값인 캐릭터.
 * @returns Model, voice, and format. 모델, 음성, 형식.
 */
function resolveOpenAiSpeechParams(
  cfg: OpenAiTtsConfig | null,
  character: TtsCharacter,
): OpenAiSpeechParams {
  return {
    model: cfg?.model || "tts-1",
    voice: cfg?.voice || character.oaiVoice || "alloy",
    format: cfg?.format || "mp3",
  };
}

async function speakWithOpenAi(
  text: string,
  character: TtsCharacter,
  settings: TtsSettings,
): Promise<void> {
  const cfg = character.oaiTTSConfig?.enabled ? character.oaiTTSConfig : null;
  const { baseURL, apiKey } = resolveOpenAiCredentials(cfg, settings);
  const params = resolveOpenAiSpeechParams(cfg, character);
  const response = await globalFetch(`${baseURL}/audio/speech`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: {
      model: params.model,
      input: text,
      voice: params.voice,
      response_format: params.format,
    },
    rawResponse: true,
  });
  await reportOpenAiAudioResult(response, hookContext(character));
}

async function speakWithNovelAi(
  text: string,
  character: TtsCharacter,
  settings: TtsSettings,
): Promise<void> {
  if (text === "") return;
  const encodedText = encodeURIComponent(text);
  const encodedSeed = encodeURIComponent(character.naittsConfig?.voice ?? "");
  const version = character.naittsConfig?.version ?? "v2";
  const url = `https://api.novelai.net/ai/generate-voice?text=${encodedText}&voice=-1&seed=${encodedSeed}&opus=false&version=${version}`;
  const response = await globalFetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${settings.NAIApiKey}` },
    rawResponse: true,
  });
  const bytes = audioBytesSchema.safeParse(response.data);
  if (!response.ok || !bytes.success) {
    await alertError("Error fetching or decoding audio data");
    return;
  }
  await playAudio(
    toArrayBuffer(bytes.data),
    "audio/wav",
    hookContext(character),
  );
}

/**
 * Handles one Hugging Face inference response: retries after the server's
 * estimated delay on 503, otherwise plays or reports the outcome.
 * Hugging Face 추론 응답 하나를 처리함: 503이면 서버가 안내한 예상 지연 후
 * 재시도하고, 그 외에는 재생 또는 보고함.
 *
 * @param response - Inference response. 추론 응답.
 * @param character - Character being spoken for. 발화 대상 캐릭터.
 * @returns `"retry"` when the caller should loop, otherwise `"done"`. 반복 필요 시 `"retry"`, 아니면 `"done"`.
 */
async function handleHfAudioResponse(
  response: Response,
  character: TtsCharacter,
): Promise<"retry" | "done"> {
  if (
    response.status === 503 &&
    response.headers.get("content-type") === "application/json"
  ) {
    const retry = huggingfaceRetrySchema.safeParse(await response.json());
    if (retry.success && retry.data.estimated_time > 0) {
      await sleep(retry.data.estimated_time * 1000);
      return "retry";
    }
    return "done";
  }
  if (response.status >= 400) {
    await alertError(m.errors_httpError() + (await response.text()));
    return "done";
  }
  if (response.status === 200) {
    const buffer = await response.arrayBuffer();
    const mimeType = response.headers.get("content-type") || "audio/wav";
    await playAudio(buffer, mimeType, hookContext(character));
    return "done";
  }
  await alertError("Error fetching or decoding audio data");
  return "done";
}

/**
 * Requests Hugging Face inference audio, recursively retrying while the
 * server answers 503 with an estimated load time.
 * 서버가 예상 로딩 시간과 함께 503으로 응답하는 동안 재귀적으로 재시도하며
 * Hugging Face 추론 오디오를 요청함.
 *
 * @param spokenText - Text to synthesize. 합성할 텍스트.
 * @param character - Character being spoken for. 발화 대상 캐릭터.
 * @param settings - Provider credentials. 프로바이더 자격 증명.
 * @param hfTTS - Hugging Face TTS config. Hugging Face TTS 설정.
 */
async function requestHfAudio(
  spokenText: string,
  character: TtsCharacter,
  settings: TtsSettings,
  hfTTS: NonNullable<CharacterFields["hfTTS"]>,
): Promise<void> {
  const response = await fetch(
    `https://api-inference.huggingface.co/models/${hfTTS.model}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${settings.huggingfaceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ inputs: spokenText }),
    },
  );
  const outcome = await handleHfAudioResponse(response, character);
  if (outcome === "retry") {
    await requestHfAudio(spokenText, character, settings, hfTTS);
  }
}

async function speakWithHuggingface(
  text: string,
  character: TtsCharacter,
  settings: TtsSettings,
): Promise<void> {
  const hfTTS = character.hfTTS;
  if (!hfTTS) return;
  let spokenText = text;
  if (hfTTS.language !== "en") {
    spokenText = await runTranslator(text, "en", hfTTS.language);
  }
  await requestHfAudio(spokenText, character, settings, hfTTS);
}

/**
 * Resolves the GPT-SoVITS reference-audio path, querying the server's
 * `/get_path` endpoint when the auto-path option is enabled.
 * GPT-SoVITS 참조 오디오 경로를 해석함. 자동 경로 옵션이 켜져 있으면 서버의
 * `/get_path` 엔드포인트를 조회함.
 *
 * @param cfg - GPT-SoVITS config. GPT-SoVITS 설정.
 * @param refAudioFileName - Reference audio file name. 참조 오디오 파일 이름.
 * @returns Full reference-audio path, if configured. 설정된 경우 전체 참조 오디오 경로.
 */
async function resolveGptSoVitsRefAudioPath(
  cfg: GptSoVitsConfig,
  refAudioFileName: string,
): Promise<string | undefined> {
  if (!cfg.use_auto_path) {
    return `${cfg.ref_audio_path}/public/audio/${refAudioFileName}`;
  }
  const response = await globalFetch(`${cfg.url}/get_path`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
    rawResponse: false,
    plainFetchDeforce: true,
  });
  const parsed = gptSoVitsPathSchema.safeParse(response.data);
  if (!response.ok || !parsed.success) {
    throw new Error("Failed to Auto get path");
  }
  return `${parsed.data.message}/public/audio/${refAudioFileName}`;
}

/**
 * Plays GPT-SoVITS audio, routing through a GainNode graph when a custom
 * volume is configured so plugin postprocessors still run first.
 * 사용자 지정 볼륨이 설정된 경우 GainNode 그래프를 경유해 GPT-SoVITS 오디오를
 * 재생하되, 플러그인 후처리기가 먼저 실행되도록 함.
 *
 * @param audio - Encoded audio bytes. 인코딩된 오디오 바이트.
 * @param volume - Configured volume (1 means passthrough). 설정된 볼륨(1은 통과).
 * @param ctx - Hook context. 후크 컨텍스트.
 */
async function playGptSoVitsAudio(
  audio: Uint8Array,
  volume: number,
  ctx: TtsHookContext,
): Promise<void> {
  const buffer = toArrayBuffer(audio);
  if (volume === 1) {
    await playAudio(buffer, "audio/wav", ctx);
    return;
  }
  // Volume != 1.0 requires a GainNode in the graph, so we can't route through
  // playAudio directly. Run the postprocessor pipeline first to honor plugin
  // hooks consistently, then build the gain-enabled graph with the final bytes.
  // 볼륨이 1.0이 아니면 오디오 그래프에 GainNode가 필요하므로 playAudio로 직접
  // 라우팅할 수 없음. 플러그인 후크를 일관되게 적용하기 위해 먼저 후처리
  // 파이프라인을 실행한 뒤, 최종 바이트로 게인이 포함된 그래프를 생성함.
  const processed = await runPostprocessorPipeline(buffer, "audio/wav", ctx);
  if (processed.skip) return;
  await playAudioWithGain(processed.audio, volume);
}

async function speakWithGptSoVits(
  text: string,
  character: TtsCharacter,
): Promise<void> {
  const cfg = character.gptSoVitsConfig;
  const refAudio = cfg?.ref_audio_data;
  if (!cfg || !refAudio) return;
  const audio = await loadAsset(refAudio.assetId);
  const base64Audio = btoa(
    audio.reduce((data, byte) => data + String.fromCharCode(byte), ""),
  );
  const refAudioPath = await resolveGptSoVitsRefAudioPath(
    cfg,
    refAudio.fileName,
  );
  const body: GptSoVitsRequestBody = {
    text,
    text_lang: cfg.text_lang,
    ref_audio_name: refAudio.fileName,
    ref_audio_data: base64Audio,
    prompt_lang: cfg.prompt_lang,
    top_p: cfg.top_p,
    temperature: cfg.temperature,
    speed_factor: cfg.speed,
    top_k: cfg.top_k,
    text_split_method: cfg.text_split_method,
    parallel_infer: true,
    ref_free: cfg.use_long_audio || !cfg.use_prompt,
    ...(cfg.use_prompt ? { prompt_text: cfg.prompt } : {}),
    ...(refAudioPath !== undefined ? { ref_audio_path: refAudioPath } : {}),
  };
  const response = await globalFetch(`${cfg.url}/tts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    rawResponse: true,
  });
  const bytes = audioBytesSchema.safeParse(response.data);
  if (!response.ok || !bytes.success) {
    throw new Error(decodeResponseText(response.data));
  }
  await playGptSoVitsAudio(
    bytes.data,
    cfg.volume ?? 1,
    hookContext(character),
  );
}

async function speakWithFishSpeech(
  text: string,
  character: TtsCharacter,
  settings: TtsSettings,
): Promise<void> {
  const fishSpeechConfig = character.fishSpeechConfig;
  const modelId = fishSpeechConfig?.model?._id;
  if (!fishSpeechConfig || !modelId) {
    throw new Error("FishSpeech Model is not selected");
  }
  const response = await globalFetch("https://api.fish.audio/v1/tts", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${settings.fishSpeechKey}`,
    },
    body: {
      text,
      reference_id: modelId,
      chunk_length: fishSpeechConfig.chunk_length,
      normalize: fishSpeechConfig.normalize,
      format: "mp3",
      mp3_bitrate: 192,
    },
    rawResponse: true,
  });
  const bytes = audioBytesSchema.safeParse(response.data);
  if (!response.ok || !bytes.success) {
    throw new Error(decodeResponseText(response.data));
  }
  await playAudio(
    toArrayBuffer(bytes.data),
    "audio/mpeg",
    hookContext(character),
  );
}

/**
 * Dispatches the prepared text to the character's configured TTS provider.
 * 준비된 텍스트를 캐릭터에 설정된 TTS 프로바이더로 전달함.
 *
 * @param text - Text ready for synthesis. 합성 준비가 된 텍스트.
 * @param character - Character whose `ttsMode` selects the provider. `ttsMode`가 프로바이더를 선택하는 캐릭터.
 * @param settings - Provider credentials. 프로바이더 자격 증명.
 */
async function dispatchTtsMode(
  text: string,
  character: TtsCharacter,
  settings: TtsSettings,
): Promise<void> {
  switch (character.ttsMode) {
    case "webspeech":
      speakWithWebSpeech(text, character);
      return;
    case "elevenlab":
      await speakWithElevenLab(text, character, settings);
      return;
    case "VOICEVOX":
      await speakWithVoicevox(text, character, settings);
      return;
    case "openai":
      await speakWithOpenAi(text, character, settings);
      return;
    case "novelai":
      await speakWithNovelAi(text, character, settings);
      return;
    case "huggingface":
      await speakWithHuggingface(text, character, settings);
      return;
    case "vits":
      await runVITS(text, character.vits);
      return;
    case "gptsovits":
      await speakWithGptSoVits(text, character);
      return;
    case "fishspeech":
      await speakWithFishSpeech(text, character, settings);
      return;
    default:
      return;
  }
}

export async function sayTTS(
  input: TtsCharacterInput,
  text: string,
): Promise<void> {
  try {
    const character = await resolveTtsCharacter(input);
    if (!character || !text) return;
    const preparedText = applyTtsTextPreparation(character, text);
    const settings = await loadTtsSettings();
    const beforeResult = await runHookPipeline(getTTSPreprocessors(), {
      text: preparedText,
      ttsMode: character.ttsMode ?? "",
      characterId: character.chaId,
    });
    if (beforeResult.skip) return;
    await dispatchTtsMode(beforeResult.ctx.text, character, settings);
  } catch (error) {
    await alertError(`TTS Error: ${String(error)}`);
  }
}

export const oaiVoices = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"];

export function stopTTS() {
  if (sourceNode) sourceNode.stop();

  speechSynthesis.cancel();
}

export function getWebSpeechTTSVoices() {
  return speechSynthesis.getVoices().map((v) => {
    return v.name;
  });
}

/**
 * Fetches a TTS voice list response body as text, returning `null` on network,
 * transport, or non-OK HTTP failures while keeping JSON/schema parsing outside
 * so malformed payloads still fail fast.
 * TTS 음성 목록 응답 본문을 텍스트로 가져오며, 네트워크·전송·비정상 HTTP 실패 시
 * `null`을 반환하고 JSON/스키마 파싱은 외부에 두어 잘못된 페이로드는 즉시 실패하게 함.
 *
 * @param url - Endpoint URL to fetch. 요청할 엔드포인트 URL.
 * @param init - Optional fetch request options. 선택적 fetch 요청 옵션.
 * @param warningLabel - Warning message prefix logged on transport failure. 전송 실패 시 기록할 경고 메시지 접두사.
 * @returns Response body text, or `null` when the request or body stream failed. 응답 본문 텍스트, 요청 또는 본문 스트림 실패 시 `null`.
 */
async function fetchVoiceListText(
  url: string,
  init: RequestInit | undefined,
  warningLabel: string,
): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    console.warn(warningLabel, error);
    return null;
  }
  if (!response.ok) {
    console.warn(warningLabel, response.status);
    return null;
  }
  try {
    return await response.text();
  } catch (error) {
    console.warn(warningLabel, error);
    return null;
  }
}

export async function getElevenTTSVoices() {
  const sql = await getSqlStorage();
  const settingValues = await sql.setting.getMany(["elevenLabKey"]);
  const elevenLabKey = settingValues.elevenLabKey ?? "";

  const bodyText = await fetchVoiceListText(
    "https://api.elevenlabs.io/v1/voices",
    { headers: elevenLabKey ? { "xi-api-key": elevenLabKey } : undefined },
    "Failed to load ElevenLabs TTS voices:",
  );
  if (bodyText === null) return [];
  const parsed = elevenVoicesSchema.parse(JSON.parse(bodyText));
  return parsed.voices;
}

export async function getVOICEVOXVoices() {
  const defaultSpeakers: Array<{ name: string; list: string | null }> = [
    { name: "None", list: null },
  ];
  const sql = await getSqlStorage();
  const settingValues = await sql.setting.getMany(["voicevoxUrl"]);
  const voicevoxUrl = (settingValues.voicevoxUrl ?? "").trim();
  if (!voicevoxUrl) return defaultSpeakers;

  const bodyText = await fetchVoiceListText(
    `${voicevoxUrl}/speakers`,
    undefined,
    "Failed to load VOICEVOX speakers:",
  );
  if (bodyText === null) return defaultSpeakers;
  const speakerList = voicevoxSpeakersSchema.parse(JSON.parse(bodyText));
  const speakersInfo: Array<{ name: string; list: string | null }> =
    speakerList.map((speaker) => {
      const styles = speaker.styles.map((style) => {
        return { name: style.name, id: `${style.id}` };
      });
      return { name: speaker.name, list: JSON.stringify(styles) };
    });
  speakersInfo.unshift({ name: "None", list: null });
  return speakersInfo;
}

export function getNovelAIVoices() {
  return [
    {
      gender: "UNISEX",
      voices: ["Anananan"],
    },
    {
      gender: "FEMALE",
      voices: ["Aini", "Orea", "Claea", "Lim", "Aurae", "Naia"],
    },
    {
      gender: "MALE",
      voices: ["Aulon", "Elei", "Ogma", "Raid", "Pega", "Lam"],
    },
  ];
}

export function FixNAITTS(data: character) {
  if (data.naittsConfig === undefined) {
    // Mirror the defaults used by CharConfig.svelte's $effect.pre initializer
    // so that the NovelAI request URL — which templates in `version` and
    // branches on `customvoice` — gets valid values instead of the literal
    // string "undefined".
    // CharConfig.svelte의 $effect.pre 초기화기가 사용하는 기본값을 그대로
    // 반영하여, `version`을 삽입하고 `customvoice`로 분기하는 NovelAI 요청 URL이
    // 문자열 "undefined" 대신 유효한 값을 받도록 함.
    data.naittsConfig = {
      customvoice: false,
      voice: "Anananan",
      version: "v2",
    };
  }

  return data;
}