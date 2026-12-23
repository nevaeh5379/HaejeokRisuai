import type {
  PromptFields,
  PromptUpdate,
} from "../../../shared/protocol/domain/prompt.ts";
import * as settingUtils from "../utils/setting.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const promptLog = namespaceLogger("prompt");

/**
 * PostgreSQL `ISqlStorage["prompt"]` implementation.
 * PostgreSQL `ISqlStorage["prompt"]` 구현체다.
 */

export class PromptStorage implements ISqlStorageDomain<"prompt"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Reads root prompt settings.
   * 루트 프롬프트 설정을 읽는다.
   */
  async read(): Promise<PromptFields> {
    const startedAt = Date.now();
    promptLog.debug("prompt.read start");
    const fields = await settingUtils.readPromptSettings(this.ctx.db);
    promptLog.debug("prompt.read done", { ms: Date.now() - startedAt });
    return fields;
  }

  /**
   * Updates root prompt settings.
   * 루트 프롬프트 설정을 수정한다.
   */
  async update(patch: PromptUpdate): Promise<void> {
    const startedAt = Date.now();
    promptLog.debug("prompt.update start", {
      patchKeys: Object.keys(patch),
    });
    await settingUtils.updatePromptSettings(
      this.ctx.db,
      patch,
      this.ctx.setCurrentRevision,
    );
    promptLog.debug("prompt.update done", { ms: Date.now() - startedAt });
  }

}
