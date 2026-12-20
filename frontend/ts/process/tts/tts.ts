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
import * as m from "src/paraglide/messages";
import { sleep } from "../../util/util";
import { runVITS } from "../models/transformers";
import {
  getTTSPreprocessors,
  getTTSPostprocessors,
  runHookPipeline,
  type BeforeTTSContext,
  type BeforeTTSResult,
  type AfterTTSContext,
  type AfterTTSResult,
} from "./ttsHooks";

type GptSoVitsConfig = NonNullable<CharacterFields["gptSoVitsConfig"]>;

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

let sourceNode: AudioBufferSourceNode | null = null;
const ALL_CHARACTER_READ_KEYS = [...CHARACTER_KEYS] as [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
];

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
 */
async function runPostprocessorPipeline(
  audio: ArrayBuffer,
  mimeType: string,
  ctx: { ttsMode: string; characterId: string },
): Promise<{ audio: ArrayBuffer; mimeType: string; skip: boolean }> {
  const hooks = getTTSPostprocessors();
  if (hooks.length === 0) return { audio, mimeType, skip: false };

  let currentAudio = audio;
  let currentMime = mimeType;

  for (const hook of hooks) {
    const disposable = currentAudio.slice(0); // fresh clone per hook
    let result: AfterTTSResult | void;
    try {
      result = await Promise.resolve().then(() =>
        hook({
          audio: disposable,
          mimeType: currentMime,
          ttsMode: ctx.ttsMode,
          characterId: ctx.characterId,
        }),
      );
    } catch (err) {
      console.error(
        "[TTS postprocessor] threw, continuing with next hook:",
        err,
      );
      continue;
    }

    if (!result) continue;
    if (result.skip) {
      return { audio: currentAudio, mimeType: currentMime, skip: true };
    }
    if (result.audio && result.audio.byteLength > 0) {
      currentAudio = result.audio;
    }
    if (typeof result.mimeType === "string" && result.mimeType) {
      currentMime = result.mimeType;
    }
  }

  return { audio: currentAudio, mimeType: currentMime, skip: false };
}

async function playAudio(
  audio: ArrayBuffer,
  mimeType: string,
  ctx: { ttsMode: string; characterId: string },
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

export async function sayTTS(
  character: CharacterFields | character | null | undefined,
  text: string,
) {
  try {
    const sql = await getSqlStorage();
    if (!character) {
      const chaId = activeSelection.chaId;
      if (!chaId) return;

      character = await sql.character.read(
        chaId,
        ...ALL_CHARACTER_READ_KEYS,
      );
    }

    if (!text) return;

    const settingValues = await sql.setting.getMany([
      "elevenLabKey",
      "voicevoxUrl",
      "openAIKey",
      "NAIApiKey",
      "huggingfaceKey",
      "fishSpeechKey",
    ]);
    const db = {
      elevenLabKey: settingValues.elevenLabKey ?? "",
      voicevoxUrl: settingValues.voicevoxUrl ?? "",
      openAIKey: settingValues.openAIKey ?? "",
      NAIApiKey: settingValues.NAIApiKey ?? "",
      huggingfaceKey: settingValues.huggingfaceKey ?? "",
      fishSpeechKey: settingValues.fishSpeechKey ?? "",
    };
    text = text.replace(/\*/g, "");

    if (character.ttsReadOnlyQuoted) {
      const matches = text.match(/["「](.*?)["」]/g);
      if (matches && matches.length > 0) {
        text = matches.map((match) => match.slice(1, -1)).join("");
      } else text = "";
    }

    const beforeResult = await runHookPipeline<
      BeforeTTSContext,
      BeforeTTSResult
    >(getTTSPreprocessors(), {
      text,
      ttsMode: character.ttsMode ?? "",
      characterId: character.chaId,
    });
    if (beforeResult.skip) return;

    text = beforeResult.ctx.text;

    switch (character.ttsMode) {
      case "webspeech": {
        if (speechSynthesis && SpeechSynthesisUtterance) {
          const utterThis = new SpeechSynthesisUtterance(text);
          const voices = speechSynthesis.getVoices();
          let voiceIndex = 0;
          for (let i = 0; i < voices.length; i++) {
            if (voices[i].name === character.ttsSpeech) voiceIndex = i;
          }

          utterThis.voice = voices[voiceIndex];
          const speak = speechSynthesis.speak(utterThis);
        }
        break;
      }
      case "elevenlab": {
        const da = await fetch(
          `https://api.elevenlabs.io/v1/text-to-speech/${character.ttsSpeech}`,
          {
            body: JSON.stringify({
              text: text,
              model_id: "eleven_multilingual_v2",
            }),
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(db.elevenLabKey ? { "xi-api-key": db.elevenLabKey } : {}),
            },
          },
        );
        if (da.status >= 200 && da.status < 300) {
          const buffer = await da.arrayBuffer();
          const mimeType = da.headers.get("content-type") || "audio/mpeg";
          await playAudio(buffer, mimeType, {
            ttsMode: character.ttsMode ?? "",
            characterId: character.chaId,
          });
        } else alertError(await da.text());

        break;
      }
      case "VOICEVOX": {
        const jpText = await translateVox(text);
        const query = await fetch(
          `${db.voicevoxUrl}/audio_query?text=${jpText}&speaker=${character.ttsSpeech}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
          },
        );
        if (query.status == 200) {
          const queryJson = await query.json();
          const bodyData = {
            accent_phrases: queryJson.accent_phrases,
            speedScale: character.voicevoxConfig?.SPEED_SCALE,
            pitchScale: character.voicevoxConfig?.PITCH_SCALE,
            volumeScale: character.voicevoxConfig?.VOLUME_SCALE,
            intonationScale: character.voicevoxConfig?.INTONATION_SCALE,
            prePhonemeLength: queryJson.prePhonemeLength,
            postPhonemeLength: queryJson.postPhonemeLength,
            outputSamplingRate: queryJson.outputSamplingRate,
            outputStereo: queryJson.outputStereo,
            kana: queryJson.kana,
          };
          const getVoice = await fetch(
            `${db.voicevoxUrl}/synthesis?speaker=${character.ttsSpeech}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(bodyData),
            },
          );
          if (
            getVoice.status == 200 &&
            getVoice.headers.get("content-type") === "audio/wav"
          ) {
            await playAudio(await getVoice.arrayBuffer(), "audio/wav", {
              ttsMode: character.ttsMode ?? "",
              characterId: character.chaId,
            });
          }
        }
        break;
      }
      case "openai": {
        const cfg = character.oaiTTSConfig?.enabled
          ? character.oaiTTSConfig
          : null;
        const baseURL = (
          cfg?.baseURL?.trim() || "https://api.openai.com/v1"
        ).replace(/\/+$/, "");
        const apiKey = (cfg?.apiKey || db.openAIKey || "").trim();
        const model = cfg?.model || "tts-1";
        const voice = cfg?.voice || character.oaiVoice || "alloy";
        const format = cfg?.format || "mp3";

        const res = await globalFetch(`${baseURL}/audio/speech`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}),
          },
          body: {
            model,
            input: text,
            voice,
            response_format: format,
          },
          rawResponse: true,
        });
        const dat = res.data;

        if (res.ok) {
          try {
            const audio = Buffer.from(dat).buffer;
            await playAudio(audio, "audio/mpeg", {
              ttsMode: character.ttsMode ?? "",
              characterId: character.chaId,
            });
          } catch (error) {
            alertError(m.errors_httpError() + `${error}`);
          }
        } else if (dat.error && dat.error.message) {
          alertError(m.errors_httpError() + `${dat.error.message}`);
        } else {
          alertError(
            m.errors_httpError() + `${Buffer.from(res.data).toString()}`,
          );
        }

        break;
      }
      case "novelai": {
        if (text === "") break;

        const encodedText = encodeURIComponent(text);
        const encodedSeed = encodeURIComponent(character.naittsConfig?.voice ?? "");

        const url = `https://api.novelai.net/ai/generate-voice?text=${encodedText}&voice=-1&seed=${encodedSeed}&opus=false&version=${character.naittsConfig?.version ?? "v2"}`;

        const response = await globalFetch(url, {
          method: "GET",
          headers: {
            Authorization: "Bearer " + db.NAIApiKey,
          },
          rawResponse: true,
        });

        if (response.ok) {
          await playAudio(response.data.buffer, "audio/wav", {
            ttsMode: character.ttsMode ?? "",
            characterId: character.chaId,
          });
        } else alertError("Error fetching or decoding audio data");

        break;
      }
      case "huggingface": {
        const hfTTS = character.hfTTS;
        if (!hfTTS) break;
        if (hfTTS.language !== "en") {
          text = await runTranslator(text, "en", hfTTS.language);
        }

        while (true) {
          const response = await fetch(
            `https://api-inference.huggingface.co/models/${hfTTS.model}`,
            {
              method: "POST",
              headers: {
                Authorization: "Bearer " + db.huggingfaceKey,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                inputs: text,
              }),
            },
          );

          if (
            response.status === 503 &&
            response.headers.get("content-type") === "application/json"
          ) {
            const json = await response.json();
            if (json.estimated_time) {
              await sleep(json.estimated_time * 1000);
              continue;
            }
          } else if (response.status >= 400) {
            alertError(m.errors_httpError() + `${await response.text()}`);
            return;
          } else if (response.status === 200) {
            const buffer = await response.arrayBuffer();
            const mimeType =
              response.headers.get("content-type") || "audio/wav";
            await playAudio(buffer, mimeType, {
              ttsMode: character.ttsMode ?? "",
              characterId: character.chaId,
            });
          } else alertError("Error fetching or decoding audio data");

          return;
        }
      }
      case "vits": {
        await runVITS(text, character.vits);
        break;
      }
      case "gptsovits": {
        const cfg = character.gptSoVitsConfig;
        if (!cfg?.ref_audio_data) break;
        const audio: Uint8Array = await loadAsset(
          cfg.ref_audio_data.assetId,
        );
        const base64Audio = btoa(
          new Uint8Array(audio).reduce(
            (data, byte) => data + String.fromCharCode(byte),
            "",
          ),
        );

        const body: GptSoVitsRequestBody = {
          text: text,
          text_lang: cfg.text_lang,
          ref_audio_path: undefined,
          ref_audio_name: cfg.ref_audio_data.fileName,
          ref_audio_data: base64Audio,
          prompt_text: undefined,
          prompt_lang: cfg.prompt_lang,
          top_p: cfg.top_p,
          temperature: cfg.temperature,
          speed_factor: cfg.speed,
          top_k: cfg.top_k,
          text_split_method: cfg.text_split_method,
          parallel_infer: true,
          ref_free: cfg.use_long_audio || !cfg.use_prompt,
        };

        if (cfg.use_prompt) {
          body.prompt_text = cfg.prompt;
        }

        if (cfg.use_auto_path) {
          console.log("auto");
          const path = await globalFetch(`${cfg.url}/get_path`, {
            method: "GET",
            headers: {
              "Content-Type": "application/json",
            },
            rawResponse: false,
            plainFetchDeforce: true,
          });
          console.log(path);
          if (path.ok) {
            body.ref_audio_path =
              path.data.message +
              "/public/audio/" +
              cfg.ref_audio_data.fileName;
          } else throw new Error("Failed to Auto get path");
        } else {
          body.ref_audio_path =
            cfg.ref_audio_path +
            "/public/audio/" +
            cfg.ref_audio_data.fileName;
        }

        console.log(body);

        const response = await globalFetch(`${cfg.url}/tts`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: body,
          rawResponse: true,
        });
        console.log(response);

        if (response.ok) {
          const mimeType = "audio/wav";
          const hookCtx = {
            ttsMode: character.ttsMode ?? "",
            characterId: character.chaId,
          };
          const volume = cfg.volume;
          if (volume !== undefined && volume !== 1.0) {
            // Volume != 1.0 requires a GainNode in the graph, so we can't
            // route through playAudio directly. Run the postprocessor
            // pipeline first to honor plugin hooks consistently, then
            // build the gain-enabled graph with the final bytes.
            const processed = await runPostprocessorPipeline(
              response.data.buffer,
              mimeType,
              hookCtx,
            );
            if (!processed.skip) {
              const audioContext = new AudioContext();
              const decoded = await audioContext.decodeAudioData(
                processed.audio,
              );
              sourceNode = audioContext.createBufferSource();
              sourceNode.buffer = decoded;
              const gainNode = audioContext.createGain();
              gainNode.gain.value = volume;
              sourceNode.connect(gainNode);
              gainNode.connect(audioContext.destination);
              sourceNode.start();
            }
          } else await playAudio(response.data.buffer, mimeType, hookCtx);
        } else {
          const textBuffer: Uint8Array = response.data.buffer;
          const text = Buffer.from(textBuffer).toString("utf-8");
          throw new Error(text);
        }
        break;
      }
      case "fishspeech": {
        const fishSpeechConfig = character.fishSpeechConfig;
        const modelId = fishSpeechConfig?.model?._id;
        if (!fishSpeechConfig || !modelId) {
          throw new Error("FishSpeech Model is not selected");
        }

        const body = {
          text: text,
          reference_id: modelId,
          chunk_length: fishSpeechConfig.chunk_length,
          normalize: fishSpeechConfig.normalize,
          format: "mp3",
          mp3_bitrate: 192,
        };

        console.log(body);

        const response = await globalFetch(`https://api.fish.audio/v1/tts`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${db.fishSpeechKey}`,
          },
          body: body,
          rawResponse: true,
        });
        console.log(response);

        if (response.ok) {
          await playAudio(response.data.buffer, "audio/mpeg", {
            ttsMode: character.ttsMode ?? "",
            characterId: character.chaId,
          });
        } else {
          const textBuffer: Uint8Array = response.data.buffer;
          const text = Buffer.from(textBuffer).toString("utf-8");
          throw new Error(text);
        }
        break;
      }
    }
  } catch (error) {
    alertError(`TTS Error: ${error}`);
  }
}

export const oaiVoices = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"];

export function stopTTS() {
  if (sourceNode) sourceNode.stop();

  if (speechSynthesis && SpeechSynthesisUtterance) speechSynthesis.cancel();
}

export function getWebSpeechTTSVoices() {
  return speechSynthesis.getVoices().map((v) => {
    return v.name;
  });
}

export async function getElevenTTSVoices() {
  const sql = await getSqlStorage();
  const elevenLabKey = (await sql.setting.get("elevenLabKey")) ?? "";

  const data = await fetch("https://api.elevenlabs.io/v1/voices", {
    headers: elevenLabKey ? { "xi-api-key": elevenLabKey } : undefined,
  });
  const res = await data.json();

  console.log(res);
  return res.voices;
}

export async function getVOICEVOXVoices() {
  const sql = await getSqlStorage();
  const voicevoxUrl = (await sql.setting.get("voicevoxUrl")) ?? "";
  const speakerData = await fetch(`${voicevoxUrl}/speakers`);
  const speakerList = (await speakerData.json()) as Array<{
    name: string;
    styles: Array<{ name: string; id: number | string }>;
  }>;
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
  if (data.naittsConfig === undefined)
  // Mirror the defaults used by CharConfig.svelte's $effect.pre
  // initializer so that the NovelAI request URL — which templates
  // in `version` and branches on `customvoice` — gets valid values
  // instead of the literal string "undefined".
  {
    data.naittsConfig = {
      customvoice: false,
      voice: "Anananan",
      version: "v2",
    };
  }

  return data;
}
