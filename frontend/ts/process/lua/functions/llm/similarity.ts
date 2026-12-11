import { getLogger } from "@logtape/logtape";
import { HypaProcesser } from "../../../memory/hypamemory";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "llm"]);

/**
 * Scripting API definition for `similarity`.
 * Adds the given texts to a hypa memory processor and returns the similarity
 * search results for the given source string. The API is only available for
 * ids present in the context's low level id set.
 *
 * `similarity` 스크립팅 API 정의입니다.
 * 주어진 텍스트들을 하이퍼 메모리 프로세서에 추가하고 주어진 소스 문자열에
 * 대한 유사도 검색 결과를 반환합니다. 이 API는 컨텍스트의 로우 레벨 ID 집합에
 * 포함된 ID에 대해서만 사용할 수 있습니다.
 */
export const similarityApi: ScriptingApiDefinition = {
  name: "similarity",
  /**
   * Creates the `similarity` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `similarity` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return async (id: string, source: string, value: string[]) => {
      logger.debug("similarity called: sourceLength={sourceLength}, valueCount={valueCount}", {
        sourceLength: source?.length ?? 0,
        valueCount: value?.length ?? 0,
        mode: ctx.mode,
      });
      if (!ctx.lowLevelIds.has(id)) {
        logger.debug("similarity: permission denied");
        return;
      }

      const processer = new HypaProcesser();
      await processer.addText(value);
      return await processer.similaritySearch(source);
    };
  },
};