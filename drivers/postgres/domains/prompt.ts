import type {
  PromptFields,
  PromptUpdate,
} from "../../../shared/protocol/domain/prompt.ts";
import * as settingUtils from "../utils/setting.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const promptLog = namespaceLogger("prompt");

/**
 * PostgreSQL `PromptStorage` implementation conforming to `ISqlStorage["prompt"]`.
 * `ISqlStorage["prompt"]` 계약을 구현하는 PostgreSQL `PromptStorage` 클래스입니다.
 */

export class PromptStorage implements ISqlStorageDomain<"prompt"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Read root prompt settings
   */
  async read(): Promise<PromptFields> {
    const startedAt = Date.now();
    promptLog.debug("prompt.read start");
    const fields = await settingUtils.readPromptSettings(this.ctx.db);
    promptLog.debug("prompt.read done", { ms: Date.now() - startedAt });
    return fields;
  }

  /**
   * Update root prompt settings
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
