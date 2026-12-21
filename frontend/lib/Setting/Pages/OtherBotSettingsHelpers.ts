import { z } from "zod";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { HypaV3Settings } from "@risuai/protocol/domain/hypav3Preset.ts";
import { normalizeSettingsDefaults } from "src/ts/storage/database/databaseDefaults";
import { createHypaV3Preset } from "src/ts/process/memory/hypav3Preset";

export const otherBotSettingKeys = [
    "useLegacyGUI", "useChatIllustrations", "loreBookToken", "sdProvider",
    "webUiUrl", "sdSteps", "sdCFG", "sdConfig",
    "NAIImgUrl", "NAIApiKey", "NAIImgModel", "NAII2I",
    "NAIImgConfig", "openAIKey", "dallEQuality", "stabilityKey",
    "stabilityModel", "stabllityStyle", "comfyUiUrl", "comfyConfig",
    "falToken", "falModel", "falLora", "falLoraScale",
    "ImagenModel", "ImagenImageSize", "ImagenAspectRatio", "ImagenPersonGeneration",
    "google", "openaiCompatImage", "wavespeedImage", "hideApiKey",
    "ttsAutoSpeech", "elevenLabKey", "voicevoxUrl", "huggingfaceKey",
    "fishSpeechKey", "emotionProcesser", "hypaV3", "hypav2",
    "supaModelType", "hanuraiEnable", "memoryAlgorithmType", "hanuraiTokens",
    "hanuraiSplit", "supaMemoryKey", "supaMemoryPrompt", "hypaChunkSize",
    "hypaAllocatedTokens", "hypaV3Presets", "hypaV3PresetId", "maxSupaChunkSize",
    "hypaMemory", "hypaModel", "hypaCustomSettings", "voyageApiKey",
] as const;

export type OtherBotSettingKey = (typeof otherBotSettingKeys)[number];

export type OtherBotSettingsState = Pick<SettingFields, OtherBotSettingKey>;

/**
 * Creates cloned default values for every other-bot settings key.
 * 모든 기타 봇 설정 키에 대한 복제된 기본값을 생성합니다.
 *
 * @returns Default values for the other-bot settings subset. 기타 봇 설정 부분집합의 기본값입니다.
 */
export function createOtherBotSettingsDefaults(): OtherBotSettingsState {
    const otherSettingsDefaults = normalizeSettingsDefaults({});
    const naiImageConfig: OtherBotSettingsState["NAIImgConfig"] = {
        width: 1024,
        height: 1024,
        sampler: "k_euler_ancestral",
        noise_schedule: "karras",
        steps: 28,
        scale: 5,
        cfg_rescale: 0,
        sm: true,
        sm_dyn: false,
        noise: 0.0,
        strength: 0.6,
        image: "",
        base64image: "",
        InfoExtracted: 1,
        autoSmea: false,
        legacy_uc: false,
        use_coords: false,
        v4_prompt: {
            caption: { base_caption: "", char_captions: [] },
            use_coords: false,
            use_order: true,
        },
        v4_negative_prompt: {
            caption: { base_caption: "", char_captions: [] },
            legacy_uc: false,
        },
        variety_plus: false,
        decrisp: false,
        reference_mode: "",
        character_image: "",
        character_base64image: "",
        style_aware: false,
    };
    return {
        useLegacyGUI: false, useChatIllustrations: structuredClone(otherSettingsDefaults.useChatIllustrations), loreBookToken: structuredClone(otherSettingsDefaults.loreBookToken),
        sdProvider: "", webUiUrl: structuredClone(otherSettingsDefaults.webUiUrl), sdSteps: structuredClone(otherSettingsDefaults.sdSteps),
        sdCFG: structuredClone(otherSettingsDefaults.sdCFG), sdConfig: structuredClone(otherSettingsDefaults.sdConfig), NAIImgUrl: structuredClone(otherSettingsDefaults.NAIImgUrl),
        NAIApiKey: structuredClone(otherSettingsDefaults.NAIApiKey), NAIImgModel: structuredClone(otherSettingsDefaults.NAIImgModel), NAII2I: structuredClone(otherSettingsDefaults.NAII2I),
        NAIImgConfig: structuredClone(naiImageConfig), openAIKey: structuredClone(otherSettingsDefaults.openAIKey), dallEQuality: structuredClone(otherSettingsDefaults.dallEQuality),
        stabilityKey: "", stabilityModel: structuredClone(otherSettingsDefaults.stabilityModel), stabllityStyle: structuredClone(otherSettingsDefaults.stabllityStyle),
        comfyUiUrl: structuredClone(otherSettingsDefaults.comfyUiUrl), comfyConfig: structuredClone(otherSettingsDefaults.comfyConfig), falToken: "",
        falModel: structuredClone(otherSettingsDefaults.falModel), falLora: "", falLoraScale: structuredClone(otherSettingsDefaults.falLoraScale),
        ImagenModel: structuredClone(otherSettingsDefaults.ImagenModel), ImagenImageSize: structuredClone(otherSettingsDefaults.ImagenImageSize), ImagenAspectRatio: structuredClone(otherSettingsDefaults.ImagenAspectRatio),
        ImagenPersonGeneration: structuredClone(otherSettingsDefaults.ImagenPersonGeneration), google: structuredClone(otherSettingsDefaults.google), openaiCompatImage: structuredClone(otherSettingsDefaults.openaiCompatImage),
        wavespeedImage: structuredClone(otherSettingsDefaults.wavespeedImage), hideApiKey: structuredClone(otherSettingsDefaults.hideApiKey), ttsAutoSpeech: structuredClone(otherSettingsDefaults.ttsAutoSpeech),
        elevenLabKey: structuredClone(otherSettingsDefaults.elevenLabKey), voicevoxUrl: structuredClone(otherSettingsDefaults.voicevoxUrl), huggingfaceKey: structuredClone(otherSettingsDefaults.huggingfaceKey),
        fishSpeechKey: structuredClone(otherSettingsDefaults.fishSpeechKey), emotionProcesser: structuredClone(otherSettingsDefaults.emotionProcesser), hypaV3: false,
        hypav2: false, supaModelType: structuredClone(otherSettingsDefaults.supaModelType), hanuraiEnable: structuredClone(otherSettingsDefaults.hanuraiEnable),
        memoryAlgorithmType: "none", hanuraiTokens: structuredClone(otherSettingsDefaults.hanuraiTokens), hanuraiSplit: structuredClone(otherSettingsDefaults.hanuraiSplit),
        supaMemoryKey: structuredClone(otherSettingsDefaults.supaMemoryKey), supaMemoryPrompt: structuredClone(otherSettingsDefaults.supaMemoryPrompt), hypaChunkSize: structuredClone(otherSettingsDefaults.hypaChunkSize),
        hypaAllocatedTokens: structuredClone(otherSettingsDefaults.hypaAllocatedTokens), hypaV3Presets: [createHypaV3Preset("Default")], hypaV3PresetId: structuredClone(otherSettingsDefaults.hypaV3PresetId),
        maxSupaChunkSize: structuredClone(otherSettingsDefaults.maxSupaChunkSize), hypaMemory: false, hypaModel: structuredClone(otherSettingsDefaults.hypaModel),
        hypaCustomSettings: structuredClone(otherSettingsDefaults.hypaCustomSettings), voyageApiKey: structuredClone(otherSettingsDefaults.voyageApiKey),
    };
}

export interface WavespeedModel {
    model_id: string;
    name: string;
    base_price: number;
    type: string;
    supportsImageInput: boolean;
    supportsLoras: boolean;
}

const wavespeedResponseSchema = z.object({
    code: z.number(),
    data: z.array(
        z.object({
            model_id: z.string(),
            name: z.string(),
            base_price: z.number(),
            type: z.string(),
            api_schema: z
                .object({
                    api_schemas: z
                        .array(
                            z.object({
                                request_schema: z
                                    .object({
                                        properties: z
                                            .object({
                                                loras: z.json().optional(),
                                            })
                                            .optional(),
                                    })
                                    .nullish(),
                            }),
                        )
                        .nullish(),
                })
                .nullish(),
        }),
    ),
});

/**
 * Validates and normalizes a WaveSpeed models API response payload.
 * WaveSpeed 모델 API 응답 페이로드를 검증하고 정규화합니다.
 *
 * @param payload - Raw decoded API response. 디코딩된 원본 API 응답입니다.
 * @returns Normalized model list, or null when the response is invalid. 정규화된 모델 목록 또는 응답이 유효하지 않으면 null입니다.
 */
export function parseWavespeedModels(payload: unknown): WavespeedModel[] | null {
    const parsed = wavespeedResponseSchema.safeParse(payload);
    if (!parsed.success || parsed.data.code !== 200) return null;
    return parsed.data.data
        .filter(
            (model) =>
                model.type === "text-to-image" ||
                model.type === "image-to-image",
        )
        .map((model) => {
            const supportsLoras =
                model.api_schema?.api_schemas?.some(
                    (schema) =>
                        schema.request_schema?.properties?.loras !== undefined,
                ) ?? false;
            return {
                model_id: model.model_id,
                name: model.name,
                base_price: model.base_price,
                type: model.type,
                supportsImageInput: model.type === "image-to-image",
                supportsLoras,
            };
        })
        .sort((a, b) => a.name.localeCompare(b.model_id));
}

/**
 * Builds the display label for one WaveSpeed model.
 * WaveSpeed 모델 하나의 표시 라벨을 생성합니다.
 *
 * @param model - Model to describe. 설명할 모델입니다.
 * @returns Human-readable model label. 사람이 읽을 수 있는 모델 라벨입니다.
 */
export function getWavespeedModelDisplayName(model: WavespeedModel): string {
    const imageInputIcon = model.supportsImageInput ? "✓" : "✗";
    const loraIcon = model.supportsLoras ? "✓" : "✗";
    return `${model.name} (price: ${model.base_price}) [${imageInputIcon} Image] [${loraIcon} LoRA]`;
}

/**
 * Filters WaveSpeed models by whitespace-separated search terms.
 * 공백으로 구분된 검색어로 WaveSpeed 모델을 필터링합니다.
 *
 * @param models - Available WaveSpeed models. 사용 가능한 WaveSpeed 모델입니다.
 * @param query - Search text entered by the user. 사용자가 입력한 검색 텍스트입니다.
 * @returns Models matching every search term. 모든 검색어와 일치하는 모델입니다.
 */
export function filterWavespeedModels(
    models: WavespeedModel[],
    query: string,
): WavespeedModel[] {
    if (query === "") return models;
    const searchTerms = query.toLowerCase().trim().split(/\s+/);
    return models.filter((model) => {
        const modelText = (model.name + " " + model.model_id).toLowerCase();
        return searchTerms.every((term) => modelText.includes(term));
    });
}

export type NaiVibeData = NonNullable<SettingFields["NAIImgConfig"]["vibe_data"]>;
export type NaiVibeEncoding = NaiVibeData["encodings"][string][string];

const naiVibeEncodingSchema = z.object({
    encoding: z.string(),
    params: z.object({
        information_extracted: z.number(),
    }),
});

const naiVibeDataSchema = z.object({
    identifier: z.string(),
    version: z.number(),
    type: z.string(),
    image: z.string(),
    id: z.string(),
    encodings: z.record(
        z.string(),
        z.record(z.string(), naiVibeEncodingSchema),
    ),
    name: z.string(),
    thumbnail: z.string(),
    createdAt: z.number(),
    importInfo: z.object({
        model: z.string(),
        information_extracted: z.number(),
        strength: z.number(),
    }),
});

/**
 * Parses and validates a NovelAI vibe transfer JSON file.
 * NovelAI 바이브 전송 JSON 파일을 파싱하고 검증합니다.
 *
 * @param source - UTF-8 JSON text from the selected file. 선택한 파일의 UTF-8 JSON 텍스트입니다.
 * @returns Validated vibe data. 검증된 바이브 데이터입니다.
 */
export function parseNaiVibeData(source: string): NaiVibeData {
    const raw: unknown = JSON.parse(source);
    return naiVibeDataSchema.parse(raw);
}

/**
 * Maps a NovelAI image model ID to its vibe encoding key.
 * NovelAI 이미지 모델 ID를 바이브 인코딩 키에 매핑합니다.
 *
 * @param model - Selected NovelAI model ID. 선택된 NovelAI 모델 ID입니다.
 * @returns Vibe encoding key, or undefined when unsupported. 바이브 인코딩 키 또는 지원되지 않으면 undefined입니다.
 */
export function getNaiVibeModelSelection(model: string): string | undefined {
    if (model.includes("nai-diffusion-4-full")) return "v4full";
    if (model.includes("nai-diffusion-4-curated")) return "v4curated";
    if (model.includes("nai-diffusion-4-5-full")) return "v4-5full";
    if (model.includes("nai-diffusion-4-5-curated")) return "v4-5curated";
    return undefined;
}

/**
 * Extracts information_extracted from the first encoding for a vibe model.
 * 바이브 모델의 첫 번째 인코딩에서 information_extracted 값을 추출합니다.
 *
 * @param vibeData - Loaded vibe data. 불러온 바이브 데이터입니다.
 * @param model - Selected vibe encoding key. 선택된 바이브 인코딩 키입니다.
 * @returns Extracted information value, or undefined when absent. 추출된 정보 값 또는 없으면 undefined입니다.
 */
export function getNaiVibeInfoExtracted(
    vibeData: NaiVibeData | undefined,
    model: string | undefined,
): number | undefined {
    if (!vibeData || !model || !Object.hasOwn(vibeData.encodings, model)) {
        return undefined;
    }
    const firstEncoding = Object.values(vibeData.encodings[model]).at(0);
    if (!firstEncoding) return undefined;
    return Number(firstEncoding.params.information_extracted);
}

/**
 * Lists keyed vibe encodings for the selected model.
 * 선택된 모델의 키가 지정된 바이브 인코딩 목록을 반환합니다.
 *
 * @param vibeData - Loaded vibe data. 불러온 바이브 데이터입니다.
 * @param model - Selected vibe encoding key. 선택된 바이브 인코딩 키입니다.
 * @returns Encoding entries for rendering. 렌더링용 인코딩 항목입니다.
 */
export function getNaiVibeEncodings(
    vibeData: NaiVibeData,
    model: string | undefined,
): Array<{ key: string; value: NaiVibeEncoding }> {
    if (!model || !Object.hasOwn(vibeData.encodings, model)) return [];
    return Object.entries(vibeData.encodings[model]).map(([key, value]) => ({
        key,
        value,
    }));
}

/**
 * Checks whether vibe data contains an encoding for a model key.
 * 바이브 데이터에 모델 키에 대한 인코딩이 있는지 확인합니다.
 *
 * @param vibeData - Loaded vibe data. 불러온 바이브 데이터입니다.
 * @param model - Vibe encoding key to check. 확인할 바이브 인코딩 키입니다.
 * @returns Whether the encoding key exists. 인코딩 키 존재 여부입니다.
 */
export function hasNaiVibeEncoding(vibeData: NaiVibeData, model: string): boolean {
    return Object.hasOwn(vibeData.encodings, model);
}

const hypaV3SettingsImportSchema = z.object({
    summarizationPrompt: z.string().optional().catch(undefined),
    reSummarizationPrompt: z.string().optional().catch(undefined),
    memoryTokensRatio: z.number().optional().catch(undefined),
    extraSummarizationRatio: z.number().optional().catch(undefined),
    maxChatsPerSummary: z.number().optional().catch(undefined),
    recentMemoryRatio: z.number().optional().catch(undefined),
    similarMemoryRatio: z.number().optional().catch(undefined),
    enableSimilarityCorrection: z.boolean().optional().catch(undefined),
    preserveOrphanedMemory: z.boolean().optional().catch(undefined),
    processRegexScript: z.boolean().optional().catch(undefined),
    doNotSummarizeUserMessage: z.boolean().optional().catch(undefined),
    summaryChunkSeparator: z.string().optional().catch(undefined),
    useExperimentalImpl: z.boolean().optional().catch(undefined),
    summarizationRequestsPerMinute: z.number().optional().catch(undefined),
    summarizationMaxConcurrent: z.number().optional().catch(undefined),
    embeddingRequestsPerMinute: z.number().optional().catch(undefined),
    embeddingMaxConcurrent: z.number().optional().catch(undefined),
    alwaysToggleOn: z.boolean().optional().catch(undefined),
    queryChatCount: z.number().optional().catch(undefined),
});

const hypaV3ImportSchema = z.object({
    type: z.literal("risu"),
    data: z.object({
        name: z.string().optional().catch(undefined),
        settings: hypaV3SettingsImportSchema.optional().catch(undefined),
    }),
});

/**
 * Parses a HypaV3 preset import JSON file.
 * HypaV3 프리셋 가져오기 JSON 파일을 파싱합니다.
 *
 * @param source - UTF-8 JSON text from the selected file. 선택한 파일의 UTF-8 JSON 텍스트입니다.
 * @returns Imported preset name and partial settings, or null when invalid. 가져온 프리셋 이름과 부분 설정 또는 유효하지 않으면 null입니다.
 */
export function parseHypaV3Import(
    source: string,
): { name: string; settings: Partial<HypaV3Settings> } | null {
    const raw: unknown = JSON.parse(source);
    const parsed = hypaV3ImportSchema.safeParse(raw);
    if (!parsed.success) return null;
    return {
        name: parsed.data.data.name || "Imported Preset",
        settings: parsed.data.data.settings ?? {},
    };
}
