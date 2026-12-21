import { z } from "zod";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import {
  PRESET_SETTING_KEYS,
  createPresetSettings,
  type PresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { ChatStreamChunk } from "@risuai/chat-core/types.ts";
import { LLMFlags, type LLMModel } from "src/ts/model/modellist";
import { asBuffer, sleep } from "src/ts/util/util";
import { alertSelect } from "src/ts/gui/alert";
import {
  AppendableBuffer,
  downloadFile,
} from "src/ts/core/globalApi.svelte";
import sendSound from "../../etc/send.mp3";

/**
 * Mode used to transcribe and translate media.
 * 미디어를 전사하고 번역하는 데 사용하는 모드입니다.
 */
export type SubtitleMode = "llm" | "whisper" | "whisperLocal";

/**
 * One subtitle cue with start and end timestamps.
 * 시작과 종료 타임스탬프를 가진 자막 큐 하나입니다.
 */
export type TranscribeObj = {
  start: string;
  end: string;
  text: string;
};

/**
 * Subtitle settings read from the root setting store.
 * 루트 설정 저장소에서 읽은 자막 설정입니다.
 */
export type SubtitleSettings = {
  language: string;
  openAIKey: string;
  useStreaming: boolean;
};

/**
 * Summary of the active preset used for model selection.
 * 모델 선택에 사용하는 활성 프리셋의 요약입니다.
 */
export type PresetSummary = {
  id: string | null;
  name: string;
  image: string;
  settings: PresetSettings;
};

/**
 * One Whisper timestamp chunk validated from a local transcription result.
 * 로컬 전사 결과에서 검증된 Whisper 타임스탬프 청크 하나입니다.
 */
export type WhisperChunk = {
  timestamp: [number, number];
  text: string;
};

// Prompt used when the LLM transcribes and translates media.
// LLM이 미디어를 전사하고 번역할 때 사용하는 프롬프트입니다.
export const LLM_MODE_PROMPT =
  "Transcribe and create a caption and timestamp of it, according to the user's audio or video input. inside a markdown code block. (prefix ```webvtt / postfix ```)\n\nFormat\n```\n[TIME] CONTENT\n```\n\nExample\n```\n[00:00] Hildy!\n[00:01] How are you?\n[00:03] Tell me, is the lord of the universe in?\n[00:07] Somebody must've stolen the crown jewels\n```\n\nStep 2. Generate another subtitle, this time, as a translation to {{slot}}, with same format with Step 1., using step 1 as ref.\n\n The translation must be in natural {{slot}}.\n\n Now, start (Hint: media length is {{slot::time}})";

// Prompt used when Whisper provides the source subtitle.
// Whisper가 원본 자막을 제공할 때 사용하는 프롬프트입니다.
export const WHISPER_MODE_PROMPT =
  "```\n{{slot::data}}\n``` Translate the following WEBVTT to natural {{slot}}, with keeping the timestamp and header, inside a markdown code block. (prefix ``` / postfix ```)";

// Media extensions accepted by the file pickers.
// 파일 선택기에서 허용하는 미디어 확장자입니다.
export const MEDIA_FILE_EXTENSIONS: string[] = [
  "mp3",
  "ogg",
  "wav",
  "flac",
  "mp4",
  "webm",
  "mkv",
  "avi",
  "mov",
];

// Extensions treated as video rather than audio.
// 오디오가 아닌 비디오로 취급하는 확장자입니다.
const VIDEO_FILE_EXTENSIONS: readonly string[] = [
  "mp4",
  "webm",
  "mkv",
  "avi",
  "mov",
];

const whisperChunkSchema = z.object({
  timestamp: z.tuple([z.number(), z.number()]),
  text: z.string(),
});

const whisperOutputSchema = z.object({
  text: z.string(),
  chunks: z.array(whisperChunkSchema).optional(),
});

const whisperProgressSchema = z.looseObject({
  name: z.string(),
  file: z.string(),
  status: z.string(),
  progress: z.number().optional(),
});

/**
 * Progress state accumulated while downloading the local Whisper model.
 * 로컬 Whisper 모델을 다운로드하는 동안 누적되는 진행 상태입니다.
 */
type WhisperProgressState = {
  [key: string]: {
    name: string;
    file: string;
    status: string;
    progress?: number;
  };
};

/**
 * Returns the prompt for the selected subtitle mode.
 * 선택한 자막 모드에 맞는 프롬프트를 반환합니다.
 *
 * @param mode - Subtitle mode. 자막 모드입니다.
 * @returns Prompt for the mode. 모드에 맞는 프롬프트입니다.
 */
export function getPromptForMode(mode: SubtitleMode): string {
  return mode === "llm" ? LLM_MODE_PROMPT : WHISPER_MODE_PROMPT;
}

/**
 * Merges stored subtitle settings over their defaults.
 * 저장된 자막 설정을 기본값 위에 병합합니다.
 *
 * @param values - Partial stored values, when loaded. 로드된 부분 저장값입니다.
 * @returns Complete subtitle settings. 완전한 자막 설정입니다.
 */
export function mergeSubtitleSettings(
  values:
    | Partial<Pick<SettingFields, "language" | "openAIKey" | "useStreaming">>
    | undefined,
): SubtitleSettings {
  return {
    language: values?.language ?? "en",
    openAIKey: values?.openAIKey ?? "",
    useStreaming: values?.useStreaming ?? false,
  };
}

/**
 * Preset summary used when no preset can be loaded.
 * 프리셋을 로드할 수 없을 때 사용하는 프리셋 요약입니다.
 *
 * @returns Empty preset summary. 빈 프리셋 요약입니다.
 */
function emptyPresetSummary(): PresetSummary {
  return {
    id: null,
    name: "",
    image: "",
    settings: createPresetSettings(),
  };
}

// Fields read from the active preset.
// 활성 프리셋에서 읽는 필드입니다.
const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] =
  ["id", "position", "name", "image", ...PRESET_SETTING_KEYS];

/**
 * Builds a preset summary from a stored preset record.
 * 저장된 프리셋 레코드로부터 프리셋 요약을 만듭니다.
 *
 * @param id - Preset identifier. 프리셋 식별자입니다.
 * @param raw - Preset fields read from storage. 저장소에서 읽은 프리셋 필드입니다.
 * @returns Preset summary. 프리셋 요약입니다.
 */
function buildPresetSummary(
  id: string,
  raw: Pick<PresetFields, (typeof ALL_PRESET_READ_KEYS)[number]>,
): PresetSummary {
  return {
    id,
    name: raw.name,
    image: raw.image ?? "",
    settings: createPresetSettings(raw),
  };
}

/**
 * Loads the active preset, falling back to the first stored preset.
 * 활성 프리셋을 로드하고, 없으면 저장된 첫 번째 프리셋으로 대체합니다.
 *
 * @param sql - SQL storage handle. SQL 저장소 핸들입니다.
 * @returns Summary of the active or first preset. 활성 또는 첫 번째 프리셋의 요약입니다.
 */
export async function loadActivePresetSummary(
  sql: ISqlStorage,
): Promise<PresetSummary> {
  const active = await sql.preset.active.get();
  if (active) {
    return buildPresetSummary(
      active.id,
      await sql.preset.read(active.id, ...ALL_PRESET_READ_KEYS),
    );
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) {
    return emptyPresetSummary();
  }
  const firstEntry = first[0];
  return buildPresetSummary(
    firstEntry.id,
    await sql.preset.read(firstEntry.id, ...ALL_PRESET_READ_KEYS),
  );
}

/**
 * Returns whether the model supports both audio and video input.
 * 모델이 오디오와 비디오 입력을 모두 지원하는지 반환합니다.
 *
 * @param modelInfo - Model metadata to inspect. 검사할 모델 메타데이터입니다.
 * @returns `true` when both audio and video input flags are present. 오디오와 비디오 입력 플래그가 모두 있을 때 `true`입니다.
 */
export function supportsAudioAndVideo(modelInfo: LLMModel): boolean {
  return (
    modelInfo.flags.includes(LLMFlags.hasAudioInput) &&
    modelInfo.flags.includes(LLMFlags.hasVideoInput)
  );
}

/**
 * Returns whether the model and settings enable streaming.
 * 모델과 설정이 스트리밍을 활성화하는지 반환합니다.
 *
 * @param modelInfo - Model metadata to inspect. 검사할 모델 메타데이터입니다.
 * @param settings - Subtitle settings to inspect. 검사할 자막 설정입니다.
 * @returns `true` when streaming is supported and enabled. 스트리밍을 지원하고 활성화했을 때 `true`입니다.
 */
export function supportsStreaming(
  modelInfo: LLMModel,
  settings: SubtitleSettings,
): boolean {
  return (
    modelInfo.flags.includes(LLMFlags.hasStreaming) && settings.useStreaming
  );
}

/**
 * Extracts the lower-case extension from a file name.
 * 파일 이름에서 소문자 확장자를 추출합니다.
 *
 * @param fileName - File name to inspect. 검사할 파일 이름입니다.
 * @returns Extension without the dot, or an empty string when absent. 점이 없는 확장자이며, 없으면 빈 문자열입니다.
 */
export function getFileExtension(fileName: string): string {
  return fileName.split(".").pop() ?? "";
}

/**
 * Returns whether a file extension denotes a video file.
 * 파일 확장자가 비디오 파일을 나타내는지 반환합니다.
 *
 * @param extension - File extension without the dot. 점이 없는 파일 확장자입니다.
 * @returns `true` when the extension is a known video extension. 알려진 비디오 확장자일 때 `true`입니다.
 */
export function isVideoExtension(extension: string): boolean {
  return VIDEO_FILE_EXTENSIONS.includes(extension);
}

/**
 * Classifies a file as video or audio from its name.
 * 파일 이름을 기준으로 파일을 비디오 또는 오디오로 분류합니다.
 *
 * @param fileName - File name to inspect. 검사할 파일 이름입니다.
 * @returns Media kind for the file. 파일의 미디어 종류입니다.
 */
export function getMediaKind(fileName: string): "video" | "audio" {
  return isVideoExtension(getFileExtension(fileName)) ? "video" : "audio";
}

/**
 * Builds a data URL for a picked media file.
 * 선택한 미디어 파일에 대한 데이터 URL을 만듭니다.
 *
 * @param file - Picked file with name and bytes. 이름과 바이트를 가진 선택한 파일입니다.
 * @returns Data URL containing the base64 file bytes. Base64 파일 바이트를 담은 데이터 URL입니다.
 */
export function buildMediaDataUrl(file: {
  name: string;
  data: Uint8Array;
}): string {
  return `data:${getMediaKind(file.name)}/${getFileExtension(file.name)};base64,${Buffer.from(file.data).toString("base64")}`;
}

/**
 * Builds the multimodal payload for a picked media file.
 * 선택한 미디어 파일에 대한 멀티모달 페이로드를 만듭니다.
 *
 * @param file - Picked file with name and bytes. 이름과 바이트를 가진 선택한 파일입니다.
 * @returns Multimodal payload with kind and data URL. 종류와 데이터 URL을 가진 멀티모달 페이로드입니다.
 */
export function buildMediaMultimodal(file: {
  name: string;
  data: Uint8Array;
}): { type: "video" | "audio"; base64: string } {
  return {
    type: getMediaKind(file.name),
    base64: buildMediaDataUrl(file),
  };
}

/**
 * Formats a duration in seconds as minutes and seconds.
 * 초 단위 시간을 분과 초로 형식화합니다.
 *
 * @param seconds - Duration in seconds. 초 단위 지속 시간입니다.
 * @returns Formatted duration, or `unknown` when it is not a number. 형식화된 지속 시간이며, 숫자가 아니면 `unknown`입니다.
 */
export function formatVideoDuration(seconds: number): string {
  if (Number.isNaN(seconds)) {
    return "unknown";
  }
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60)}`;
}

/**
 * Reads the duration of a media data URL.
 * 미디어 데이터 URL의 지속 시간을 읽습니다.
 *
 * @param dataUrl - Media data URL to probe. 확인할 미디어 데이터 URL입니다.
 * @returns Formatted media duration. 형식화된 미디어 지속 시간입니다.
 */
export async function getVideoDuration(dataUrl: string): Promise<string> {
  const video = document.createElement("video");
  video.src = dataUrl;
  video.preload = "metadata";
  video.muted = true;
  try {
    await video.play();
    return formatVideoDuration(video.duration);
  } finally {
    video.pause();
    video.remove();
  }
}

/**
 * Returns whether a video file reports a usable duration.
 * 비디오 파일이 사용할 수 있는 지속 시간을 보고하는지 반환합니다.
 *
 * @param file - Video file to probe. 확인할 비디오 파일입니다.
 * @returns `true` when the duration is a number. 지속 시간이 숫자일 때 `true`입니다.
 */
export async function ensureVideoHasDuration(file: File): Promise<boolean> {
  const video = document.createElement("video");
  const objectUrl = URL.createObjectURL(file);
  video.src = objectUrl;
  video.preload = "metadata";
  video.muted = true;
  try {
    await video.play();
    return !Number.isNaN(video.duration);
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Reads a streaming chat response, keeping the latest chunk value.
 * 스트리밍 채팅 응답을 읽고 가장 최근 청크 값을 유지합니다.
 *
 * @param reader - Reader for the streaming response. 스트리밍 응답의 리더입니다.
 * @param initial - Text used when the stream yields no chunks. 청크가 없을 때 사용할 텍스트입니다.
 * @returns Latest streamed text. 가장 최근에 스트리밍된 텍스트입니다.
 */
export async function readStreamingText(
  reader: ReadableStreamDefaultReader<ChatStreamChunk>,
  initial: string,
): Promise<string> {
  let current = initial;
  for (;;) {
    const result = await reader.read();
    if (result.done) {
      break;
    }
    const firstKey = Object.keys(result.value)[0];
    current = result.value[firstKey];
  }
  return current;
}

/**
 * Returns the last fenced code block body in the text.
 * 텍스트에서 마지막 펜스 코드 블록 본문을 반환합니다.
 *
 * @param text - Text that may contain fenced code blocks. 펜스 코드 블록이 있을 수 있는 텍스트입니다.
 * @returns Trimmed body of the last code block, or an empty string. 마지막 코드 블록 본문의 다듬은 값이며, 없으면 빈 문자열입니다.
 */
export function extractLatestCodeBlock(text: string): string {
  let latest = "";
  for (const match of text.matchAll(/```(web)?(vtt)?\n(.*?)\n```/gs)) {
    latest = match[3].trim();
  }
  return latest;
}

/**
 * Appends a closing fence when the trimmed text does not end with one.
 * 다듬은 텍스트가 닫는 펜스로 끝나지 않을 때 닫는 펜스를 추가합니다.
 *
 * @param text - Text to normalize. 정규화할 텍스트입니다.
 * @returns Text with a closing fence when needed. 필요하면 닫는 펜스가 붙은 텍스트입니다.
 */
export function ensureClosingFence(text: string): string {
  if (!text.trim().endsWith("```")) {
    return `${text.trim()}\n\`\`\``;
  }
  return text;
}

/**
 * Builds a base64 WebVTT data URL from subtitle text.
 * 자막 텍스트로부터 Base64 WebVTT 데이터 URL을 만듭니다.
 *
 * @param text - WebVTT text. WebVTT 텍스트입니다.
 * @returns Base64 WebVTT data URL. Base64 WebVTT 데이터 URL입니다.
 */
export function toVttDataUrl(text: string): string {
  return `data:text/vtt;base64,${Buffer.from(text).toString("base64")}`;
}

/**
 * Builds a base64 WAV data URL from file bytes.
 * 파일 바이트로부터 Base64 WAV 데이터 URL을 만듭니다.
 *
 * @param buffer - File bytes. 파일 바이트입니다.
 * @returns Base64 WAV data URL. Base64 WAV 데이터 URL입니다.
 */
export function toAudioWavDataUrl(buffer: ArrayBuffer): string {
  return `data:audio/wav;base64,${Buffer.from(buffer).toString("base64")}`;
}

/**
 * Converts bracketed timestamp lines into subtitle cues.
 * 대괄호 타임스탬프 줄을 자막 큐로 변환합니다.
 *
 * @param raw - Raw bracketed subtitle text. 원본 대괄호 자막 텍스트입니다.
 * @returns Subtitle cues in input order. 입력 순서의 자막 큐 목록입니다.
 */
export function convertTransToObj(raw: string): TranscribeObj[] {
  const lines = raw
    .split("\n")
    .map((v) => v.trim())
    .filter((v) => v);
  const obj: TranscribeObj[] = [];
  for (const line of lines) {
    if (!line.startsWith("[")) {
      continue;
    }
    const [timePart, ...text] = line.split("]");
    const time = timePart.slice(1);
    if (obj.length > 0) {
      obj[obj.length - 1].end = `${time}.000`;
    }
    obj.push({
      start: `${time}.000`,
      end: "",
      text: text.join(" "),
    });
  }
  if (obj.length > 0) {
    obj[obj.length - 1].end = "99:99.000";
  }
  return obj;
}

/**
 * Converts WebVTT text into subtitle cues.
 * WebVTT 텍스트를 자막 큐로 변환합니다.
 *
 * @param raw - Raw WebVTT text. 원본 WebVTT 텍스트입니다.
 * @returns Subtitle cues in input order. 입력 순서의 자막 큐 목록입니다.
 */
export function convertWebVTTtoObj(raw: string): TranscribeObj[] {
  const chunks = raw
    .split("\n\n")
    .map((v) => v.trim())
    .filter((v) => v);
  const obj: TranscribeObj[] = [];
  for (const chunk of chunks) {
    if (chunk.startsWith("WEBVTT")) {
      continue;
    }
    const [time, ...text] = chunk.split("\n");
    const [start, end] = time.split(" --> ");
    obj.push({
      start,
      end,
      text: text.join("\n"),
    });
  }
  return obj;
}

/**
 * Formats subtitle cues as WebVTT text.
 * 자막 큐를 WebVTT 텍스트로 형식화합니다.
 *
 * @param obj - Subtitle cues to format. 형식화할 자막 큐 목록입니다.
 * @returns WebVTT text. WebVTT 텍스트입니다.
 */
export function makeWebVtt(obj: TranscribeObj[]): string {
  let vtt = "WEBVTT\n\n";
  for (const line of obj) {
    vtt += `${line.start} --> ${line.end}\n${line.text}\n\n`;
  }
  return vtt;
}

/**
 * Converts WebVTT text into numbered SRT blocks.
 * WebVTT 텍스트를 번호가 매겨진 SRT 블록으로 변환합니다.
 *
 * @param text - WebVTT text to convert. 변환할 WebVTT 텍스트입니다.
 * @returns SRT blocks in input order. 입력 순서의 SRT 블록 목록입니다.
 */
export function webVttToSrt(text: string): string[] {
  return text
    .replace("WEBVTT", "")
    .trim()
    .split("\n\n")
    .map((v, i) => {
      const [time, ...textParts] = v.split("\n");
      const [start, end] = time.split(" --> ");
      return `${i + 1}\n${start.replace(".", ",")} --> ${end.replace(".", ",")}\n${textParts.join("\n")}`;
    });
}

/**
 * Parses a local Whisper transcription result into timestamp chunks.
 * 로컬 Whisper 전사 결과를 타임스탬프 청크로 파싱합니다.
 *
 * @param raw - Unknown transcription result from the pipeline. 파이프라인에서 온 알 수 없는 전사 결과입니다.
 * @returns Validated timestamp chunks. 검증된 타임스탬프 청크 목록입니다.
 * @throws When the result is not a valid transcription output. 결과가 유효한 전사 출력이 아닐 때 발생합니다.
 */
export function parseWhisperChunks(raw: unknown): WhisperChunk[] {
  const candidate: unknown = Array.isArray(raw) ? raw[0] : raw;
  const parsed = whisperOutputSchema.parse(candidate);
  return parsed.chunks ?? [];
}

/**
 * Formats Whisper timestamp chunks as WebVTT text.
 * Whisper 타임스탬프 청크를 WebVTT 텍스트로 형식화합니다.
 *
 * @param chunks - Timestamp chunks to format. 형식화할 타임스탬프 청크 목록입니다.
 * @returns WebVTT text. WebVTT 텍스트입니다.
 */
export function formatWhisperChunks(chunks: WhisperChunk[]): string {
  let vtt = "WEBVTT\n\n";
  for (const chunk of chunks) {
    vtt += `${chunk.timestamp[0]} --> ${chunk.timestamp[1]}\n${chunk.text}\n\n`;
  }
  return vtt;
}

/**
 * Selects the local Whisper device from WebGPU availability.
 * WebGPU 사용 가능 여부를 기준으로 로컬 Whisper 장치를 선택합니다.
 *
 * @returns `webgpu` when available, otherwise `wasm`. 사용할 수 있으면 `webgpu`, 아니면 `wasm`입니다.
 */
export function detectWhisperDevice(): "webgpu" | "wasm" {
  return "gpu" in navigator ? "webgpu" : "wasm";
}

/**
 * Builds a progress callback that reports download progress as text.
 * 다운로드 진행 상황을 텍스트로 보고하는 진행 콜백을 만듭니다.
 *
 * @param stats - Progress state accumulated by the callback. 콜백이 누적하는 진행 상태입니다.
 * @param onProgress - Callback receiving formatted progress text. 형식화된 진행 텍스트를 받는 콜백입니다.
 * @returns Progress callback for the pipeline. 파이프라인용 진행 콜백입니다.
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
 * Converts one float audio channel to 16-bit samples.
 * 부동소수점 오디오 채널 하나를 16비트 샘플로 변환합니다.
 *
 * @param data - Float channel samples. 부동소수점 채널 샘플입니다.
 * @returns 16-bit samples for the channel. 채널의 16비트 샘플입니다.
 */
export function toInt16Channel(data: Float32Array): Int16Array {
  const samples = new Int16Array(data.length);
  for (let i = 0; i < data.length; i++) {
    samples[i] = data[i] * 0x7fff;
  }
  return samples;
}

/**
 * Combines all channels of an audio buffer into one clamped mono channel.
 * 오디오 버퍼의 모든 채널을 하나의 제한된 모노 채널로 합칩니다.
 *
 * @param audioBuffer - Decoded audio buffer. 디코딩된 오디오 버퍼입니다.
 * @returns Combined mono samples clamped to -1 and 1. -1과 1로 제한된 합친 모노 샘플입니다.
 */
export function combineChannels(audioBuffer: AudioBuffer): Float32Array {
  const combined = new Float32Array(audioBuffer.getChannelData(0).length);
  for (let j = 0; j < combined.length; j++) {
    for (let i = 0; i < audioBuffer.numberOfChannels; i++) {
      combined[j] += audioBuffer.getChannelData(i)[j];
    }
    if (combined[j] > 1) {
      combined[j] = 1;
    }
    if (combined[j] < -1) {
      combined[j] = -1;
    }
  }
  return combined;
}

/**
 * Decodes a video file and encodes its audio as an MP3 file.
 * 비디오 파일을 디코딩하고 오디오를 MP3 파일로 인코딩합니다.
 *
 * @param file - Video file to convert. 변환할 비디오 파일입니다.
 * @param onProgress - Callback receiving conversion progress text. 변환 진행 텍스트를 받는 콜백입니다.
 * @returns MP3 file containing the extracted audio. 추출된 오디오를 담은 MP3 파일입니다.
 */
export async function encodeVideoToMp3File(
  file: File,
  onProgress: (text: string) => void,
): Promise<File> {
  const audioContext = new AudioContext();
  const audioBuffer = await audioContext.decodeAudioData(
    await file.arrayBuffer(),
  );
  const left = toInt16Channel(audioBuffer.getChannelData(0));
  const right = toInt16Channel(audioBuffer.getChannelData(1));
  const { Mp3Encoder } = await import("@breezystack/lamejs");
  const encoder = new Mp3Encoder(2, 44100, 128);
  const buffer = new AppendableBuffer();
  for (let pointer = 0; pointer < left.length; pointer += 1152) {
    buffer.append(
      encoder.encodeBuffer(
        left.subarray(pointer, pointer + 1152),
        right.subarray(pointer, pointer + 1152),
      ),
    );
    if (pointer % 115200 === 0) {
      onProgress(
        `Converting  video to audio... ${((pointer / left.length) * 100).toFixed(2)}%\n`,
      );
      await sleep(1);
    }
  }
  buffer.append(encoder.flush());
  return new File([asBuffer(buffer.buffer)], "audio.mp3", {
    type: "audio/mp3",
  });
}

/**
 * Transcribes audio with the OpenAI Whisper API.
 * OpenAI Whisper API로 오디오를 전사합니다.
 *
 * @param requestFile - Audio file to transcribe. 전사할 오디오 파일입니다.
 * @param openAIKey - OpenAI API key. OpenAI API 키입니다.
 * @returns WebVTT text returned by the API. API가 반환한 WebVTT 텍스트입니다.
 */
export async function transcribeWithOpenAI(
  requestFile: File,
  openAIKey: string,
): Promise<string> {
  const formData = new FormData();
  formData.append("file", requestFile);
  formData.append("model", "whisper-1");
  formData.append("response_format", "vtt");
  const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${openAIKey}`,
    },
    body: formData,
  });
  return response.text();
}

/**
 * Transcribes audio locally with the timestamped Whisper model.
 * 타임스탬프 Whisper 모델로 로컬에서 오디오를 전사합니다.
 *
 * @param file - Audio file to transcribe. 전사할 오디오 파일입니다.
 * @param sourceLang - Source language code, or `null` for auto-detection. 소스 언어 코드이며, `null`이면 자동 감지입니다.
 * @param onProgress - Callback receiving status and progress text. 상태와 진행 텍스트를 받는 콜백입니다.
 * @returns WebVTT text built from the transcription chunks. 전사 청크로 만든 WebVTT 텍스트입니다.
 */
export async function transcribeLocally(
  file: File,
  sourceLang: string | null,
  onProgress: (text: string) => void,
): Promise<string> {
  const { pipeline } = await import("@huggingface/transformers");
  const device = detectWhisperDevice();
  const stats: WhisperProgressState = {};
  const transcriber = await pipeline(
    "automatic-speech-recognition",
    "onnx-community/whisper-large-v3-turbo_timestamped",
    {
      device,
      progress_callback: createWhisperProgressHandler(stats, onProgress),
      dtype: "q8",
    },
  );
  const audioContext = new AudioContext();
  const audioBuffer = await audioContext.decodeAudioData(
    await file.arrayBuffer(),
  );
  const combined = combineChannels(audioBuffer);
  const message =
    "Transcribing... (This may take a while. Do not close the tab.)";
  if (device !== "webgpu") {
    onProgress(
      `${message}\nYour browser or OS do not support WebGPU, so the transcription may be slower.`,
    );
  } else {
    onProgress(message);
  }
  await sleep(10);
  const rawResult: unknown = await transcriber(combined, {
    return_timestamps: true,
    language: sourceLang ?? undefined,
  });
  return formatWhisperChunks(parseWhisperChunks(rawResult));
}

/**
 * Plays the send sound, ignoring playback failures.
 * 보내기 사운드를 재생하며 재생 실패는 무시합니다.
 */
export function playSendSound(): void {
  const audio = new Audio(sendSound);
  void audio.play().catch(() => {});
}

/**
 * Asks for a download format and downloads the current subtitle text.
 * 다운로드 형식을 묻고 현재 자막 텍스트를 다운로드합니다.
 *
 * @param outputText - WebVTT text to download. 다운로드할 WebVTT 텍스트입니다.
 */
export async function downloadSubtitle(outputText: string): Promise<void> {
  const selection = await alertSelect(["WebVTT", "SRT"]);
  const index = parseInt(selection, 10);
  if (index === 0) {
    await downloadFile("subtitle.vtt", outputText);
    return;
  }
  if (index === 1) {
    await downloadFile("subtitle.srt", webVttToSrt(outputText).join("\n\n"));
  }
}
