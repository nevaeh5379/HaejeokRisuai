import { getLogger } from "@logtape/logtape";
import { readImage } from "../../../../core/globalApi.svelte";
import { writeInlayImageFromBytes } from "../../../files/inlays";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "character"]);

/**
 * Scripting API definition for `getCharacterImageMain`.
 * Returns the character's main image as an inlay reference
 * (`{{inlayed::id}}`), or an empty string when the character is missing,
 * is a group, has no image, or the inlay creation fails.
 *
 * `getCharacterImageMain` 스크립팅 API 정의입니다.
 * 캐릭터의 메인 이미지를 인레이 참조(`{{inlayed::id}}`) 형태로 반환하며,
 * 캐릭터가 없거나 그룹이거나 이미지가 없거나 인레이 생성에 실패한 경우
 * 빈 문자열을 반환합니다.
 */
export const getCharacterImageMainApi: ScriptingApiDefinition = {
  name: "getCharacterImageMain",
  /**
   * Creates the `getCharacterImageMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getCharacterImageMain` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return async (id: string) => {
      logger.debug("getCharacterImageMain called: id={id}", {
        id,
        mode: ctx.mode,
      });
      try {
        const character = ctx.getScriptingCharacter();
        if (!character || character.type === "group" || !character.image) {
          return "";
        }

        const img = await readImage(character.image);
        const extention = character.image.split(".").at(-1);

        const imgid = await writeInlayImageFromBytes(img, {
          name: character.image,
          ext: extention,
          id: character.image,
        });

        if (imgid) return `{{inlayed::${imgid}}}`;

        console.warn("Failed to create character image inlay");
        return "";
      } catch (error) {
        console.error("Error in getCharacterImageMain:", error);
        return "";
      }
    };
  },
};