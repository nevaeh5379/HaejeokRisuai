import { z } from "zod";
import { asBuffer, jsonOutputTrimmer } from "src/ts/util/util";
import type { requestDataArgument } from "src/ts/process/request/requestContracts";

/**
 * Mode that controls whether the whole image or a manual selection is translated.
 * 전체 이미지 또는 수동 선택 영역을 번역할지 제어하는 모드입니다.
 */
export type ImageTransMode = "auto" | "manual";

/**
 * Normalized bounding box in the 0 to 1 range, relative to the source image.
 * 원본 이미지 대비 0부터 1 사이의 정규화된 경계 상자입니다.
 */
export type SelectionBounds = {
  x_min: number;
  y_min: number;
  x_max: number;
  y_max: number;
};

/**
 * One translated text chunk stored in the JSON output.
 * JSON 출력에 저장되는 번역된 텍스트 조각 하나입니다.
 */
export type ImageTransEntry = {
  x_min: number;
  y_min: number;
  x_max: number;
  y_max: number;
  bg_hex_color: string;
  text_hex_color: string;
  content: string;
  translation: string;
  center?: boolean;
  fontSize?: number;
};

/**
 * Translation payload returned for a single manually selected chunk.
 * 수동으로 선택한 조각 하나에 대해 반환되는 번역 페이로드입니다.
 */
export type ManualTranslation = {
  bg_hex_color: string;
  text_hex_color: string;
  content: string;
  translation: string;
};

/**
 * Pixel-space bounding box used while drawing one entry.
 * 항목 하나를 그릴 때 사용하는 픽셀 단위 경계 상자입니다.
 */
export type ScaledBounds = {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
};

/**
 * One line to draw, as text plus its pixel position.
 * 텍스트와 픽셀 위치로 이루어진 그릴 한 줄입니다.
 */
export type TextPlacement = [string, number, number];

/**
 * Result of capturing the image data that should be sent to the model.
 * 모델에 전송할 이미지 데이터를 캡처한 결과입니다.
 */
export type CaptureResult =
  | { ok: true; dataUrl: string; bounds: SelectionBounds }
  | { ok: false; message: string };

// File extensions accepted by the image picker.
// 이미지 선택기에서 허용하는 파일 확장자입니다.
export const IMAGE_FILE_EXTENSIONS: string[] = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
];

// Full-image bounds used when the whole image is translated.
// 전체 이미지를 번역할 때 사용하는 전체 경계입니다.
export const FULL_IMAGE_BOUNDS: SelectionBounds = {
  x_min: 0,
  y_min: 0,
  x_max: 1,
  y_max: 1,
};

// Prompt used when translating the whole image.
// 전체 이미지를 번역할 때 사용하는 프롬프트입니다.
export const AUTO_PROMPT =
  "extract text chunk from the image, with all the positions and background color, and translate them to {{slot}} in a JSON format.Format of: \n\n [\n  {\n    \"bg_hex_color\": string\n    \"content\": string\n    \"text_hex_color\": string,\n    \"x_max\": number,\n    \"x_min\": number,\n    \"y_max\": number,\n    \"y_min\": number\n    \"translation\": string,\n  }\n]\n\n each properties is:\n - x_min, y_min, x_max, y_max: range of 0 (most left/top point of the image) to 1 (most bottom/right point of the image), it is the bounding boxes of the original text chunk.\n - bg_hex_color is the color of the background.\n - text_hex_color is the color of the text.\n - translation is the translated text.\n - content is the original text chunk.".replace(
    /\n/g,
    "\\n",
  );

// Prompt used when translating a manually selected region.
// 수동으로 선택한 영역을 번역할 때 사용하는 프롬프트입니다.
export const MANUAL_PROMPT = `extract text from the image, and translate it to {{slot}} in a JSON format. Format of: \n\n{\n  "content": string,\n  "translation": string\n}\n\n each properties is:\n - content: the original text chunk.\n - translation: the translated text.`.replace(
  /\n/g,
  "\\n",
);

const manualTranslationSchema = z.looseObject({
  bg_hex_color: z.string(),
  text_hex_color: z.string(),
  content: z.string(),
  translation: z.string(),
});

const imageTransEntrySchema = z.looseObject({
  x_min: z.number(),
  y_min: z.number(),
  x_max: z.number(),
  y_max: z.number(),
  bg_hex_color: z.string(),
  text_hex_color: z.string(),
  content: z.string(),
  translation: z.string(),
  center: z.boolean().optional(),
  fontSize: z.number().optional(),
});

const imageTransEntryArraySchema = z.array(imageTransEntrySchema);

// JSON Schema sent with auto mode requests.
// 자동 모드 요청과 함께 전송하는 JSON 스키마입니다.
export const AUTO_JSON_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  additionalProperties: false,
  type: "ARRAY",
  items: {
    type: "object",
    additionalProperties: false,
    properties: {
      y_min: { type: "number" },
      x_min: { type: "number" },
      y_max: { type: "number" },
      x_max: { type: "number" },
      bg_hex_color: { type: "string" },
      text_hex_color: { type: "string" },
      content: { type: "string" },
      translation: { type: "string" },
    },
    required: [
      "y_min",
      "x_min",
      "y_max",
      "x_max",
      "content",
      "translation",
      "bg_hex_color",
      "text_hex_color",
    ],
  },
} as const;

// JSON Schema sent with manual mode requests.
// 수동 모드 요청과 함께 전송하는 JSON 스키마입니다.
export const MANUAL_JSON_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  properties: {
    content: { type: "string" },
    translation: { type: "string" },
    bg_hex_color: { type: "string" },
    text_hex_color: { type: "string" },
  },
  required: ["content", "translation", "bg_hex_color", "text_hex_color"],
} as const;

// Font sizes tried, largest first, when fitting translated text into a box.
// 번역 텍스트를 상자에 맞추기 위해 큰 크기부터 시도하는 글꼴 크기 목록입니다.
const TEXT_SIZES = [
  288, 216, 192, 144, 120, 108, 96, 84, 76, 72, 68, 64, 60, 56, 52, 48, 44, 40,
  36, 32, 28, 24, 20, 18, 16, 14, 12, 10,
] as const;

/**
 * Returns the JSON Schema for the selected translation mode.
 * 선택한 번역 모드에 맞는 JSON 스키마를 반환합니다.
 *
 * @param mode - Translation mode. 번역 모드입니다.
 * @returns JSON Schema for the mode. 모드에 맞는 JSON 스키마입니다.
 */
export function getImageTransJsonSchema(mode: ImageTransMode) {
  return mode === "auto" ? AUTO_JSON_SCHEMA : MANUAL_JSON_SCHEMA;
}

/**
 * Inputs needed to build an image translation chat request.
 * 이미지 번역 채팅 요청을 만드는 데 필요한 입력입니다.
 */
export type ImageTranslationRequest = {
  prompt: string;
  selLang: string;
  dataUrl: string;
  mode: ImageTransMode;
};

/**
 * Builds the chat request sent for image translation.
 * 이미지 번역을 위해 전송하는 채팅 요청을 만듭니다.
 *
 * @param request - Request inputs. 요청 입력입니다.
 * @returns Request argument for the chat request. 채팅 요청에 사용할 요청 인수입니다.
 */
export function buildImageTranslationRequest(
  request: ImageTranslationRequest,
): requestDataArgument {
  return {
    formated: [
      {
        role: "user",
        content: request.prompt.replace("{{slot}}", request.selLang),
        multimodals: [{ type: "image", base64: request.dataUrl }],
      },
    ],
    bias: {},
    schema: JSON.stringify(getImageTransJsonSchema(request.mode)),
  };
}

/**
 * Parses a model response into a single manual translation.
 * 모델 응답을 수동 번역 하나가 되도록 파싱합니다.
 *
 * @param rawResult - Raw model result text. 원본 모델 결과 텍스트입니다.
 * @returns Validated manual translation. 검증된 수동 번역입니다.
 * @throws When the trimmed result is not a valid manual translation object. 다듬은 결과가 유효한 수동 번역 객체가 아닐 때 발생합니다.
 */
export function parseManualTranslation(
  rawResult: string,
): ManualTranslation {
  const parsed: unknown = JSON.parse(jsonOutputTrimmer(rawResult));
  const validated = manualTranslationSchema.parse(parsed);
  return {
    bg_hex_color: validated.bg_hex_color,
    text_hex_color: validated.text_hex_color,
    content: validated.content,
    translation: validated.translation,
  };
}

/**
 * Converts one validated entry record into the stored entry shape.
 * 검증된 항목 레코드를 저장 형태의 항목으로 변환합니다.
 *
 * @param entry - Validated entry record from the schema. 스키마에서 검증된 항목 레코드입니다.
 * @returns Stored entry. 저장된 항목입니다.
 */
function toStoredEntry(entry: z.infer<typeof imageTransEntrySchema>): ImageTransEntry {
  return {
    x_min: entry.x_min,
    y_min: entry.y_min,
    x_max: entry.x_max,
    y_max: entry.y_max,
    bg_hex_color: entry.bg_hex_color,
    text_hex_color: entry.text_hex_color,
    content: entry.content,
    translation: entry.translation,
    center: entry.center,
    fontSize: entry.fontSize,
  };
}

/**
 * Parses the stored JSON output into entries, returning an empty list on failure.
 * 저장된 JSON 출력을 항목으로 파싱하며, 실패하면 빈 목록을 반환합니다.
 *
 * @param output - Stored JSON text edited in the UI. UI에서 편집한 저장된 JSON 텍스트입니다.
 * @returns Parsed entries, or an empty list when parsing or validation fails. 파싱된 항목이며, 파싱이나 검증에 실패하면 빈 목록입니다.
 */
export function parseStoredEntries(output: string): ImageTransEntry[] {
  if (!output) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(output);
    const validated = imageTransEntryArraySchema.safeParse(parsed);
    if (!validated.success) {
      return [];
    }
    return validated.data.map(toStoredEntry);
  } catch {
    return [];
  }
}

/**
 * Parses an auto-mode model response into stored entries.
 * 자동 모드 모델 응답을 저장된 항목으로 파싱합니다.
 *
 * @param rawResult - Raw model result text. 원본 모델 결과 텍스트입니다.
 * @returns Validated entries. 검증된 항목 목록입니다.
 * @throws When the trimmed result is not a valid entry array. 다듬은 결과가 유효한 항목 배열이 아닐 때 발생합니다.
 */
export function parseAutoEntries(rawResult: string): ImageTransEntry[] {
  const parsed: unknown = JSON.parse(jsonOutputTrimmer(rawResult));
  const validated = imageTransEntryArraySchema.parse(parsed);
  return validated.map(toStoredEntry);
}

/**
 * Formats an auto-mode model response as pretty-printed JSON.
 * 자동 모드 모델 응답을 보기 좋게 들여쓴 JSON으로 형식화합니다.
 *
 * @param rawResult - Raw model result text. 원본 모델 결과 텍스트입니다.
 * @returns Pretty-printed JSON for the validated entries. 검증된 항목의 들여쓴 JSON입니다.
 */
export function formatAutoOutput(rawResult: string): string {
  return JSON.stringify(parseAutoEntries(rawResult), null, 2);
}

/**
 * Appends one manual translation to the stored entries.
 * 수동 번역 하나를 저장된 항목 목록에 추가합니다.
 *
 * @param existing - Entries already stored. 이미 저장된 항목 목록입니다.
 * @param parsed - Validated manual translation. 검증된 수동 번역입니다.
 * @param bounds - Normalized bounds of the selected region. 선택한 영역의 정규화된 경계입니다.
 * @param fontSize - User-selected font size, where 0 means auto. 사용자가 선택한 글꼴 크기이며, 0은 자동입니다.
 * @returns New entry list including the appended entry. 추가된 항목을 포함한 새 항목 목록입니다.
 */
export function appendManualEntry(
  existing: ImageTransEntry[],
  parsed: ManualTranslation,
  bounds: SelectionBounds,
  fontSize: number,
): ImageTransEntry[] {
  return [
    ...existing,
    {
      x_min: bounds.x_min,
      y_min: bounds.y_min,
      x_max: bounds.x_max,
      y_max: bounds.y_max,
      bg_hex_color: parsed.bg_hex_color,
      text_hex_color: parsed.text_hex_color,
      content: parsed.content,
      translation: parsed.translation,
      center: true,
      fontSize,
    },
  ];
}

/**
 * Computes the normalized bounds of the current selection on the canvas.
 * 캔버스 위 현재 선택 영역의 정규화된 경계를 계산합니다.
 *
 * @param selection - Selection overlay element. 선택 영역 오버레이 요소입니다.
 * @param canvas - Source canvas element. 원본 캔버스 요소입니다.
 * @returns Normalized bounds of the selection. 선택 영역의 정규화된 경계입니다.
 */
export function getSelectionBounds(
  selection: HTMLDivElement,
  canvas: HTMLCanvasElement,
): SelectionBounds {
  const selectionRect = selection.getBoundingClientRect();
  const canvasRect = canvas.getBoundingClientRect();
  return {
    x_min: (selectionRect.left - canvasRect.left) / canvas.width,
    y_min: (selectionRect.top - canvasRect.top) / canvas.height,
    x_max: (selectionRect.right - canvasRect.left) / canvas.width,
    y_max: (selectionRect.bottom - canvasRect.top) / canvas.height,
  };
}

/**
 * Captures the image data for the selected mode.
 * 선택한 모드에 맞는 이미지 데이터를 캡처합니다.
 *
 * @param mode - Translation mode. 번역 모드입니다.
 * @param canvas - Source canvas element. 원본 캔버스 요소입니다.
 * @param inputImage - Loaded source image, when present. 로드된 원본 이미지이며, 없으면 생략합니다.
 * @param selection - Selection overlay element, when present. 선택 영역 오버레이 요소이며, 없으면 생략합니다.
 * @returns Capture result with data URL and bounds, or an error message. 데이터 URL과 경계를 포함한 캡처 결과 또는 오류 메시지입니다.
 */
export function captureImageData(
  mode: ImageTransMode,
  canvas: HTMLCanvasElement,
  inputImage: HTMLImageElement | undefined,
  selection: HTMLDivElement | undefined,
): CaptureResult {
  if (mode === "auto") {
    return {
      ok: true,
      dataUrl: canvas.toDataURL("image/png"),
      bounds: FULL_IMAGE_BOUNDS,
    };
  }
  if (!inputImage || !selection) {
    return { ok: false, message: "Please select an image first" };
  }
  const slicedCanvas = document.createElement("canvas");
  slicedCanvas.width = canvas.width;
  slicedCanvas.height = canvas.height;
  const slicedContext = slicedCanvas.getContext("2d");
  if (!slicedContext) {
    return { ok: false, message: "Failed to create canvas context" };
  }
  const bounds = getSelectionBounds(selection, canvas);
  slicedContext.drawImage(
    inputImage,
    bounds.x_min * canvas.width,
    bounds.y_min * canvas.height,
    (bounds.x_max - bounds.x_min) * canvas.width,
    (bounds.y_max - bounds.y_min) * canvas.height,
    0,
    0,
    slicedCanvas.width,
    slicedCanvas.height,
  );
  return {
    ok: true,
    dataUrl: slicedCanvas.toDataURL("image/png"),
    bounds,
  };
}

/**
 * Creates an object URL from selected file bytes.
 * 선택한 파일 바이트로 객체 URL을 만듭니다.
 *
 * @param data - File bytes returned by the file picker. 파일 선택기에서 반환한 파일 바이트입니다.
 * @returns Object URL for the file bytes. 파일 바이트를 위한 객체 URL입니다.
 */
export function createFileObjectUrl(data: Uint8Array): string {
  return URL.createObjectURL(new Blob([asBuffer(data)]));
}

/**
 * Draws the loaded image onto the canvas, returning whether drawing succeeded.
 * 로드된 이미지를 캔버스에 그려 성공 여부를 반환합니다.
 *
 * @param canvas - Target canvas element. 대상 캔버스 요소입니다.
 * @param image - Loaded source image. 로드된 원본 이미지입니다.
 * @returns `true` when a 2D context was available and the image was drawn. 2D 컨텍스트가 있고 이미지를 그렸을 때 `true`입니다.
 */
export function drawImageToCanvas(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
): boolean {
  const context = canvas.getContext("2d");
  if (!context) {
    return false;
  }
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return true;
}

/**
 * Scales entry bounds to pixels when they use the 0 to 1 range.
 * 0부터 1 범위를 사용하는 항목 경계를 픽셀로 변환합니다.
 *
 * @param entry - Entry whose bounds should be scaled. 경계를 변환할 항목입니다.
 * @param canvas - Canvas whose dimensions provide the scale. 배율의 기준이 되는 캔버스입니다.
 * @returns Pixel-space bounds. 픽셀 단위 경계입니다.
 */
export function scaleEntryBounds(
  entry: ImageTransEntry,
  canvas: HTMLCanvasElement,
): ScaledBounds {
  if (entry.x_min <= 1) {
    return {
      xMin: entry.x_min * canvas.width,
      yMin: entry.y_min * canvas.height,
      xMax: entry.x_max * canvas.width,
      yMax: entry.y_max * canvas.height,
    };
  }
  return {
    xMin: entry.x_min,
    yMin: entry.y_min,
    xMax: entry.x_max,
    yMax: entry.y_max,
  };
}

/**
 * Resolves the font size to try, honoring a smaller user-selected size.
 * 시도할 글꼴 크기를 정하며, 더 작은 사용자 선택 크기를 존중합니다.
 *
 * @param candidate - Candidate size from the size list. 크기 목록에서 온 후보 크기입니다.
 * @param requested - User-selected size, when set. 설정된 사용자 선택 크기입니다.
 * @returns Font size to use for this attempt. 이번 시도에 사용할 글꼴 크기입니다.
 */
export function resolveLayoutFontSize(
  candidate: number,
  requested: number | undefined,
): number {
  if (requested && requested < candidate) {
    return requested;
  }
  return candidate;
}

/**
 * Computes the horizontal position for a line, centering it when requested.
 * 줄의 수평 위치를 계산하며, 요청되면 가운데 정렬합니다.
 *
 * @param context - 2D canvas context used to measure text. 텍스트 측정에 사용하는 2D 캔버스 컨텍스트입니다.
 * @param entry - Entry being drawn. 그리고 있는 항목입니다.
 * @param bounds - Pixel-space bounds of the entry. 항목의 픽셀 단위 경계입니다.
 * @param line - Line text to position. 배치할 줄 텍스트입니다.
 * @returns Horizontal pixel position of the line. 줄의 수평 픽셀 위치입니다.
 */
export function centeredLineX(
  context: CanvasRenderingContext2D,
  entry: ImageTransEntry,
  bounds: ScaledBounds,
  line: string,
): number {
  if (!entry.center) {
    return bounds.xMin;
  }
  const maxWidth = bounds.xMax - bounds.xMin;
  return bounds.xMin + (maxWidth - context.measureText(line).width) / 2;
}

/**
 * Intermediate result of laying out one font size.
 * 글꼴 크기 하나를 배치한 중간 결과입니다.
 */
export type LayoutAttempt = {
  placements: TextPlacement[];
  y: number;
  line: string;
};

/**
 * Inputs needed to lay out wrapped lines for one font size.
 * 글꼴 크기 하나에 대한 줄 바꿈 줄 배치를 위한 입력입니다.
 */
export type LayoutRequest = {
  context: CanvasRenderingContext2D;
  entry: ImageTransEntry;
  bounds: ScaledBounds;
  fontFamily: string;
  fontSize: number;
};

/**
 * Lays out wrapped lines for one font size without adding the final line.
 * 최종 줄을 추가하지 않고 글꼴 크기 하나에 대한 줄 바꿈 줄을 배치합니다.
 *
 * @param request - Layout inputs for this attempt. 이번 시도의 배치 입력입니다.
 * @returns Wrapped placements, final cursor, and pending line. 줄 바꿈된 배치, 최종 커서, 그리고 대기 중인 줄입니다.
 */
export function tryLayoutAtSize(request: LayoutRequest): LayoutAttempt {
  const { context, entry, bounds, fontFamily, fontSize } = request;
  context.font = `${fontSize}px ${fontFamily}`;
  const lineHeight = fontSize * 1.2;
  const maxWidth = bounds.xMax - bounds.xMin;
  const words = entry.translation.split(/[\n\r\s]+/);
  let line = "";
  let y = bounds.yMin + lineHeight;
  const placements: TextPlacement[] = [];
  for (let n = 0; n < words.length; n++) {
    const word = words[n];
    const testLine = line + word + " ";
    if (context.measureText(word).width > maxWidth) {
      y = bounds.yMax + 1;
      continue;
    }
    if (context.measureText(testLine).width > maxWidth && n > 0) {
      context.fillStyle = entry.text_hex_color;
      placements.push([
        line,
        centeredLineX(context, entry, bounds, line),
        y,
      ]);
      line = word + " ";
      y += lineHeight;
    } else {
      line = testLine;
    }
  }
  return { placements, y, line };
}

/**
 * Finds a font size and layout that fits the translation inside the entry box.
 * 번역 텍스트가 항목 상자 안에 들어가도록 글꼴 크기와 배치를 찾습니다.
 *
 * @param context - 2D canvas context used to measure and style text. 텍스트 측정과 스타일링에 사용하는 2D 캔버스 컨텍스트입니다.
 * @param entry - Entry whose translation should be fitted. 맞출 항목입니다.
 * @param bounds - Pixel-space bounds of the entry. 항목의 픽셀 단위 경계입니다.
 * @param fontFamily - Font family to use. 사용할 글꼴 패밀리입니다.
 * @returns Lines to draw with their pixel positions. 픽셀 위치와 함께 그릴 줄 목록입니다.
 */
export function findTextLayout(
  context: CanvasRenderingContext2D,
  entry: ImageTransEntry,
  bounds: ScaledBounds,
  fontFamily: string,
): TextPlacement[] {
  let placements: TextPlacement[] = [];
  for (const candidateSize of TEXT_SIZES) {
    const fontSize = resolveLayoutFontSize(candidateSize, entry.fontSize);
    const attempt = tryLayoutAtSize({
      context,
      entry,
      bounds,
      fontFamily,
      fontSize,
    });
    if (attempt.y > bounds.yMax) {
      placements = attempt.placements;
      continue;
    }
    context.fillStyle = entry.text_hex_color;
    placements = [
      ...attempt.placements,
      [
        attempt.line,
        centeredLineX(context, entry, bounds, attempt.line),
        attempt.y,
      ],
    ];
    break;
  }
  return placements;
}

/**
 * Draws one entry's background and fitted translation on the canvas.
 * 캔버스에 항목 하나의 배경과 맞춘 번역을 그립니다.
 *
 * @param context - 2D canvas context. 2D 캔버스 컨텍스트입니다.
 * @param canvas - Canvas whose dimensions scale normalized bounds. 정규화된 경계를 배율 변환하는 캔버스입니다.
 * @param entry - Entry to draw. 그릴 항목입니다.
 * @param fontFamily - Font family to use. 사용할 글꼴 패밀리입니다.
 */
export function drawEntry(
  context: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  entry: ImageTransEntry,
  fontFamily: string,
): void {
  const bounds = scaleEntryBounds(entry, canvas);
  context.fillStyle = entry.bg_hex_color;
  context.fillRect(
    bounds.xMin,
    bounds.yMin,
    bounds.xMax - bounds.xMin,
    bounds.yMax - bounds.yMin,
  );
  const placements = findTextLayout(context, entry, bounds, fontFamily);
  for (const [textLine, x, y] of placements) {
    context.fillText(textLine, x, y);
  }
}

/**
 * Redraws the source image and all parsed entries on the canvas.
 * 캔버스에 원본 이미지와 파싱된 모든 항목을 다시 그립니다.
 *
 * @param canvas - Target canvas element. 대상 캔버스 요소입니다.
 * @param inputImage - Loaded source image. 로드된 원본 이미지입니다.
 * @param output - Stored JSON text to parse. 파싱할 저장된 JSON 텍스트입니다.
 * @param fontFamily - Font family to use. 사용할 글꼴 패밀리입니다.
 */
export function renderImageTrans(
  canvas: HTMLCanvasElement | undefined,
  inputImage: HTMLImageElement | undefined,
  output: string,
  fontFamily: string,
): void {
  if (!canvas || !inputImage) {
    return;
  }
  const context = canvas.getContext("2d");
  if (!context) {
    return;
  }
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(inputImage, 0, 0, canvas.width, canvas.height);
  for (const entry of parseStoredEntries(output)) {
    drawEntry(context, canvas, entry, fontFamily);
  }
  console.log("rendered");
}

/**
 * Begins a selection drag on the canvas.
 * 캔버스에서 선택 드래그를 시작합니다.
 *
 * @param canvas - Source canvas element. 원본 캔버스 요소입니다.
 * @param selection - Selection overlay element. 선택 영역 오버레이 요소입니다.
 * @param clientX - Pointer client X coordinate. 포인터의 클라이언트 X 좌표입니다.
 * @param clientY - Pointer client Y coordinate. 포인터의 클라이언트 Y 좌표입니다.
 */
export function startSelection(
  canvas: HTMLCanvasElement,
  selection: HTMLDivElement,
  clientX: number,
  clientY: number,
): void {
  selection.classList.remove("hidden");
  selection.style.width = "0px";
  selection.style.height = "0px";
  selection.style.left = "0px";
  selection.style.top = "0px";
  const rect = canvas.getBoundingClientRect();
  selection.style.left = `${clientX - rect.left}px`;
  selection.style.top = `${clientY - rect.top}px`;
}

/**
 * Updates the selection overlay while dragging.
 * 드래그하는 동안 선택 영역 오버레이를 업데이트합니다.
 *
 * @param canvas - Source canvas element. 원본 캔버스 요소입니다.
 * @param selection - Selection overlay element. 선택 영역 오버레이 요소입니다.
 * @param clientX - Pointer client X coordinate. 포인터의 클라이언트 X 좌표입니다.
 * @param clientY - Pointer client Y coordinate. 포인터의 클라이언트 Y 좌표입니다.
 */
export function updateSelection(
  canvas: HTMLCanvasElement,
  selection: HTMLDivElement,
  clientX: number,
  clientY: number,
): void {
  const rect = canvas.getBoundingClientRect();
  const currentX = clientX - rect.left;
  const currentY = clientY - rect.top;
  const startLeft = Number.parseFloat(selection.style.left);
  const startTop = Number.parseFloat(selection.style.top);
  selection.style.width = `${Math.abs(currentX - startLeft)}px`;
  selection.style.height = `${Math.abs(currentY - startTop)}px`;
  selection.style.left = `${Math.min(currentX, startLeft)}px`;
  selection.style.top = `${Math.min(currentY, startTop)}px`;
  console.log(
    selection.style.left,
    selection.style.top,
    selection.style.width,
    selection.style.height,
  );
}
