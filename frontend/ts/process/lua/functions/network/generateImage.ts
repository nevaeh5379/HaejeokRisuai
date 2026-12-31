import { getLogger } from "@logtape/logtape";
import { z } from "zod";
import { writeInlayImage } from "../../../files/inlays";
import { generateAIImage } from "../../../image/stableDiff";
import type { ImageGenerationOptions } from "../../../image/stableDiff";
import type { ScriptingApiContext, ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "network"]);

const imageOptionsSchema = z.strictObject({
  orientation: z.string().optional(),
});

type ParsedImageOptions =
  | { ok: true; options: ImageGenerationOptions | undefined }
  | { ok: false; message: string };

/**
 * Parses and validates image generation options at the Lua bridge boundary.
 * Lua 브리지 경계에서 이미지 생성 옵션을 해석하고 검증함.
 *
 * @param options - Raw options object from Lua. Lua의 원본 옵션 객체.
 * @returns Validated options or an error message. 검증된 옵션 또는 오류 메시지.
 */
function parseImageOptions(
  options: { orientation?: string } | undefined,
): ParsedImageOptions {
  const parsed = imageOptionsSchema.safeParse(options ?? {});
  const orientation = parsed.success ? parsed.data.orientation : undefined;
  if (orientation === undefined) return { ok: true, options: undefined };
  if (orientation !== "landscape" && orientation !== "portrait") {
    return {
      ok: false,
      message:
        "Error: Image orientation must be landscape or portrait, received " +
        orientation,
    };
  }
  return { ok: true, options: { orientation } };
}

/**
 * Checks low-level access for an image generation invocation.
 * 이미지 생성 호출에 대한 로우 레벨 접근 권한을 확인함.
 *
 * @param ctx - Scripting API context. 스크립팅 API 컨텍스트.
 * @param id - Invocation access key. 실행 접근 키.
 * @returns True when access is granted. 접근 허용 시 true.
 */
function hasImagePermission(ctx: ScriptingApiContext, id: string): boolean {
  if (ctx.lowLevelIds.has(id)) return true;
  logger.debug("generateImage denied: id not allowed: {id}", {
    id,
    mode: ctx.mode,
  });
  return false;
}

/**
 * Scripting API definition for `generateImage`.
 * Generates an AI image using the current scripting character and returns an
 * inlay reference string (`{{inlay::id}}`). The orientation option, when
 * provided, must be "landscape" or "portrait", and generation requires a
 * character that is not a group. The API is only available for ids present in
 * the context's low level id set.
 *
 * `generateImage` 스크립팅 API 정의.
 * 현재 스크립팅 캐릭터를 사용해 AI 이미지를 생성하고 인레이 참조 문자열
 * (`{{inlay::id}}`)을 반환함. 방향 옵션을 지정한 경우 "landscape" 또는
 * "portrait"여야 하며, 이미지 생성에는 그룹이 아닌 캐릭터가 필요함.
 * 컨텍스트의 로우 레벨 ID 집합에 포함된 ID에 대해서만 사용 가능함.
 */
export const generateImageApi: ScriptingApiDefinition = {
  name: "generateImage",
  /**
   * Creates the `generateImage` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `generateImage` 핸들러를 생성함.
   */
  create: (ctx) => {
    return async (
      id: string,
      value: string,
      negValue: string = "",
      options?: { orientation?: string },
    ) => {
      logger.debug(
        "generateImage called: promptLength={promptLength}, mode={mode}",
        {
          promptLength: value.length,
          mode: ctx.mode,
        },
      );

      if (!hasImagePermission(ctx, id)) return;

      const parsedOptions = parseImageOptions(options);
      if (!parsedOptions.ok) return parsedOptions.message;

      const scriptingChar = ctx.getScriptingCharacter();
      if (!scriptingChar || scriptingChar.type === "group") {
        return "Error: Image generation requires a character";
      }

      const gen = await generateAIImage(
        value,
        scriptingChar,
        negValue,
        "inlay",
        parsedOptions.options,
      );
      if (!gen) return "Error: Image generation failed";

      const imgHTML = new Image();
      imgHTML.src = gen;
      const inlay = await writeInlayImage(imgHTML);
      return `{{inlay::${inlay}}}`;
    };
  },
};
