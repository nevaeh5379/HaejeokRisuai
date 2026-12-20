import type {
  SummarizationOutput,
  TextToAudioPipeline,
  TextGenerationPipeline,
  TextGenerationOutput,
  ImageToTextOutput,
} from "@huggingface/transformers";
import { unzip, type Unzipped } from "fflate";
import { loadAsset, saveAsset } from "src/ts/core/globalApi.svelte";
import { selectSingleFile, asBuffer } from "src/ts/util/util";
import { v4 } from "uuid";
type TextGenerationConfig = NonNullable<
  Parameters<TextGenerationPipeline["_call"]>[1]
>;

let tfCache: Cache | null = null;
let tfLoaded = false;
const tfMap: { [key: string]: string } = {};
async function initTransformers() {
  if (tfLoaded) return;

  const { env } = await import("@huggingface/transformers");
  const cache = await caches.open("tfCache");
  tfCache = cache;
  env.localModelPath = "https://sv.risuai.xyz/transformers/";
  env.useBrowserCache = false;
  env.useFSCache = false;
  env.useCustomCache = true;
  env.allowLocalModels = true;
  env.customCache = {
    put: async (url: URL | string, response: Response) => {
      await cache.put(url, response);
    },
    match: async (url: URL | string) => {
      if (typeof url === "string") {
        if (Object.keys(tfMap).includes(url)) {
          const assetId = tfMap[url];
          return new Response(asBuffer(await loadAsset(assetId)));
        }
      }

      return await cache.match(url);
    },
  };
  tfLoaded = true;
  console.log("transformers loaded");
}

export const runTransformers = async (
  baseText: string,
  model: string,
  config: TextGenerationConfig,
  device: "webgpu" | "wasm" = "wasm",
) => {
  await initTransformers();
  const { pipeline } = await import("@huggingface/transformers");
  const text = baseText;
  const generator = await pipeline("text-generation", model, {
    device,
  });
  const output = (await generator(text, config)) as TextGenerationOutput;
  const outputOne = output[0];
  return outputOne;
};

export const runSummarizer = async (text: string) => {
  await initTransformers();
  const { pipeline } = await import("@huggingface/transformers");
  const classifier = await pipeline(
    "summarization",
    "Xenova/distilbart-cnn-6-6",
  );
  const v = (await classifier(text)) as SummarizationOutput;
  return v[0].summary_text;
};

export const runImageEmbedding = async (dataurl: string) => {
  await initTransformers();
  const { pipeline } = await import("@huggingface/transformers");
  const captioner = await pipeline(
    "image-to-text",
    "Xenova/vit-gpt2-image-captioning",
  );
  const output = await captioner(dataurl);
  return output as ImageToTextOutput;
};

let synthesizer: TextToAudioPipeline | null = null;
let lastSynth: string | null = null;

import type { OnnxModelFiles } from "../../../../shared/protocol/domain/onnxModelFiles.ts";

export const runVITS = async (
  text: string,
  modelData: string | OnnxModelFiles = "Xenova/mms-tts-eng",
) => {
  await initTransformers();
  const { WaveFile } = await import("wavefile");
  const { pipeline, env } = await import("@huggingface/transformers");
  if (modelData === null) return;

  if (typeof modelData === "string") {
    if (!synthesizer || lastSynth !== modelData) {
      lastSynth = modelData;
      synthesizer = await pipeline<"text-to-speech">(
        "text-to-speech",
        modelData,
      );
    }
  } else if (!synthesizer || lastSynth !== modelData.id) {
    const files = modelData.files;
    const keys = Object.keys(files);
    for (const key of keys) {
      const fileURL = env.localModelPath + modelData.id + "/" + key;
      tfMap[fileURL] = files[key];
      tfMap[location.origin + fileURL] = files[key];
    }
    lastSynth = modelData.id;
    synthesizer = await pipeline<"text-to-speech">(
      "text-to-speech",
      modelData.id,
    );
  }

  if (!synthesizer) {
    throw new Error("Failed to initialize text-to-speech pipeline.");
  }

  const out = await synthesizer(text, {});
  const wav = new WaveFile();
  wav.fromScratch(1, out.sampling_rate, "32f", out.audio);
  const audioContext = new AudioContext();
  audioContext.decodeAudioData(
    asBuffer(wav.toBuffer().buffer),
    (decodedData) => {
      const sourceNode = audioContext.createBufferSource();
      sourceNode.buffer = decodedData;
      sourceNode.connect(audioContext.destination);
      sourceNode.start();
    },
  );
};

export const registerOnnxModel = async (): Promise<
  OnnxModelFiles | undefined
> => {
  const id = v4().replace(/-/g, "");

  const modelFile = await selectSingleFile(["zip"]);

  if (!modelFile) return;

  const unziped = await new Promise<Unzipped>((res, rej) => {
    unzip(
      modelFile.data,
      {
        filter: (file) => {
          return (
            file.name.endsWith(".onnx") ||
            file.size < 10_000_000 ||
            file.name.includes(".git")
          );
        },
      },
      (err, unzipped) => {
        if (err) rej(err);
        else res(unzipped);
      },
    );
  });

  console.log(unziped);

  const fileIdMapped: { [key: string]: string } = {};

  const keys = Object.keys(unziped);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const file = unziped[key];
    const fid = await saveAsset(file);
    let url = key;
    if (url.startsWith("/")) url = url.substring(1);

    fileIdMapped[url] = fid;
  }

  return {
    files: fileIdMapped,
    name: modelFile.name,
    id: id,
  };
};
