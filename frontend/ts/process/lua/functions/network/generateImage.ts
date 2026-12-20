import { getLogger } from "@logtape/logtape";
import { writeInlayImage } from "../../../files/inlays";
import { generateAIImage } from "../../../image/stableDiff";
import type { ImageGenerationOptions } from "../../../image/stableDiff";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "network"]);

/**
 * Scripting API definition for `generateImage`.
 * Generates an AI image using the current scripting character and returns an
 * inlay reference string (`{{inlay::id}}`). The orientation option, when
 * provided, must be "landscape" or "portrait", and generation requires a
 * character that is not a group. The API is only available for ids present in
 * the context's low level id set.
 *
 * `generateImage` 스크립팅 API 정의입니다.
 * 현재 스크립팅 캐릭터를 사용해 AI 이미지를 생성하고 인레이 참조 문자열
 * (`{{inlay::id}}`)을 반환합니다. 방향 옵션을 지정한 경우 "landscape" 또는
 * "portrait"여야 하며, 이미지 생성에는 그룹이 아닌 캐릭터가 필요합니다.
 * 이 API는 컨텍스트의 로우 레벨 ID 집합에 포함된 ID에 대해서만 사용할 수 있습니다.
 */
export const generateImageApi: ScriptingApiDefinition = {
  name: "generateImage",
  /**
   * Creates the `generateImage` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `generateImage` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return async (
      id: string,
      value: string,
      negValue: string = "",
      options?: ImageGenerationOptions,
    ) => {
      logger.debug(
        "generateImage called: promptLength={promptLength}, mode={mode}",
        {
          promptLength: value?.length ?? 0,
          mode: ctx.mode,
        },
      );

      if (!ctx.lowLevelIds.has(id)) {
        logger.debug("generateImage denied: id not allowed: {id}", {
          id,
          mode: ctx.mode,
        });
        return;
      }

      const orientation = options?.orientation;
      if (
        orientation !== undefined &&
        orientation !== "landscape" &&
        orientation !== "portrait"
      ) {
        return (
          "Error: Image orientation must be landscape or portrait, received " +
          orientation
        );
      }

      const scriptingChar = ctx.getScriptingCharacter();
      if (!scriptingChar || scriptingChar.type === "group") {
        return "Error: Image generation requires a character";
      }

      const gen = await generateAIImage(
        value,
        scriptingChar,
        negValue,
        "inlay",
        options,
      );
      if (!gen) return "Error: Image generation failed";

      const imgHTML = new Image();
      imgHTML.src = gen;
      const inlay = await writeInlayImage(imgHTML);
      return `{{inlay::${inlay}}}`;
    };
  },
};