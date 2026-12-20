import { getLogger } from "@logtape/logtape";
import { readImage } from "../../../../core/globalApi.svelte";
import { writeInlayImageFromBytes } from "../../../files/inlays";
import { getUserIcon } from "../../../../util/util";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "persona"]);

/**
 * Scripting API definition for `getPersonaImageMain`.
 * Returns the persona's main image as an inlay reference
 * (`{{inlayed::id}}`), or an empty string when the persona icon is missing,
 * cannot be read, or the inlay creation fails.
 *
 * `getPersonaImageMain` 스크립팅 API 정의입니다.
 * 페르소나의 메인 이미지를 인레이 참조(`{{inlayed::id}}`) 형태로 반환하며,
 * 페르소나 아이콘이 없거나 이미지를 읽을 수 없거나 인레이 생성에 실패한 경우
 * 빈 문자열을 반환합니다.
 */
export const getPersonaImageMainApi: ScriptingApiDefinition = {
  name: "getPersonaImageMain",
  /**
   * Creates the `getPersonaImageMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getPersonaImageMain` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return async (id: string) => {
      logger.debug("getPersonaImageMain called: id={id}", {
        id,
        mode: ctx.mode,
      });
      try {
        const icon = await getUserIcon(ctx.state.chatTarget);

        if (!icon) return "";

        const img = await readImage(icon);
        const extention = icon.split(".").at(-1);

        const imgid = await writeInlayImageFromBytes(img, {
          name: icon,
          ext: extention,
          id: icon,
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