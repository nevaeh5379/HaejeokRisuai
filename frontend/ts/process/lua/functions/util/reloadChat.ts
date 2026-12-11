import { getLogger } from "@logtape/logtape";
import { ReloadChatPointer } from "../../../../stores.svelte";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "util"]);

/**
 * Scripting API definition for `reloadChat`.
 * Increments the reload counter of the chat at the given index, asking the
 * frontend to refresh that chat message. The API is only available for ids
 * present in the context's safe id set.
 *
 * `reloadChat` 스크립팅 API 정의입니다.
 * 주어진 인덱스의 채팅 새로고침 카운터를 증가시켜 프론트엔드가 해당 채팅
 * 메시지를 새로고침하도록 요청합니다. 이 API는 컨텍스트의 안전(id) ID
 * 집합에 포함된 ID에 대해서만 사용할 수 있습니다.
 */
export const reloadChatApi: ScriptingApiDefinition = {
  name: "reloadChat",
  /**
   * Creates the `reloadChat` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `reloadChat` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string, index: number) => {
      logger.debug("reloadChat called: index={index}, mode={mode}", {
        index,
        mode: ctx.mode,
      });

      if (!ctx.safeIds.has(id)) {
        logger.debug("reloadChat denied: id not allowed: {id}", {
          id,
          mode: ctx.mode,
        });
        return;
      }

      ReloadChatPointer.update((v) => {
        v[index] = (v[index] ?? 0) + 1;
        return v;
      });
    };
  },
};