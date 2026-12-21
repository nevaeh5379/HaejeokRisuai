import type { RisuModule } from "@risuai/protocol/domain/legacy/module.ts";
import type {
  ModuleFields,
  ModuleUpdate,
} from "@risuai/protocol/domain/module.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { fromLegacyModule, toLegacyModule } from "../../legacyObjects";
import {
  LegacyCollectionSync,
  type LegacyCollectionSyncOptions,
} from "./LegacyCollectionSync";

const PLUGIN_MODULE_KEYS = [
  "name",
  "description",
  "lorebook",
  "regex",
  "cjs",
  "trigger",
  "lowLevelAccess",
  "hideIcon",
  "backgroundEmbedding",
  "assets",
  "namespace",
  "customModuleToggle",
  "mcp",
  "icon",
] as const satisfies readonly (keyof RisuModule & keyof ModuleUpdate)[];

const MODULE_PAGE_SIZE = 50;

/**
 * Assigns one typed module patch field without bypassing the type system.
 * 타입 시스템을 우회하지 않고 모듈 패치 필드 하나를 할당합니다.
 *
 * @param patch - Patch object to assign into. 할당할 패치 객체입니다.
 * @param key - Patch field key. 패치 필드 키입니다.
 * @param value - Patch field value. 패치 필드 값입니다.
 */
function assignModulePatchField<K extends keyof ModuleUpdate>(
  patch: ModuleUpdate,
  key: K,
  value: ModuleUpdate[K],
): void {
  patch[key] = value;
}

/**
 * Legacy Plugin V3 collection synchronizer for installed modules.
 * Uses paged `module.list(..., ...keys)` instead of per-module `module.read`
 * and sends only changed legacy keys to `module.update(id, patch)`, so
 * Haejeok-only fields (`folderId`, `subModel`, `subModelRequestRules`) are
 * preserved server-side without hydrating inactive modules into RAM.
 *
 * 설치된 모듈을 위한 플러그인 V3 레거시 컬렉션 동기화기입니다. 모듈별
 * `module.read` 대신 페이지 단위 `module.list(..., ...keys)`를 사용하고,
 * 변경된 레거시 키만 `module.update(id, patch)`로 전송해 비활성 모듈을
 * 메모리에 올리지 않고도 해적리스 전용 필드를 서버 측에서 보존합니다.
 */
export class ModuleCollectionSync extends LegacyCollectionSync<
  RisuModule,
  ModuleFields,
  ModuleUpdate
> {
  protected readonly patchKeys = PLUGIN_MODULE_KEYS;

  constructor(options?: LegacyCollectionSyncOptions) {
    super("module", options);
  }

  protected getId(item: RisuModule | ModuleFields): string | undefined {
    return item.id || undefined;
  }

  protected async loadExisting(): Promise<ModuleFields[]> {
    const storage = await getSqlStorage();
    const items: ModuleFields[] = [];
    for (let offset = 0; ; offset += MODULE_PAGE_SIZE) {
      const rows = await storage.module.list(
        { offset, limit: MODULE_PAGE_SIZE },
        ...PLUGIN_MODULE_KEYS,
      );
      if (rows.length === 0) break;
      items.push(...rows);
      if (rows.length < MODULE_PAGE_SIZE) break;
    }
    return items;
  }

  protected toLegacy(existing: ModuleFields): RisuModule {
    return toLegacyModule(existing);
  }

  protected async updateItem(
    id: string,
    patch: Partial<Pick<RisuModule, keyof ModuleUpdate & keyof RisuModule>>,
    incoming: RisuModule,
    existing: ModuleFields,
  ): Promise<void> {
    const storage = await getSqlStorage();
    const nextPatch: ModuleUpdate = { ...patch };
    if ("trigger" in nextPatch || "lorebook" in nextPatch) {
      const merged = fromLegacyModule(incoming, existing);
      if ("trigger" in nextPatch) {
        nextPatch.trigger = merged.trigger;
      }
      if ("lorebook" in nextPatch) {
        nextPatch.lorebook = merged.lorebook;
      }
    }
    await storage.module.update(id, nextPatch);
  }

  protected async createItem(incoming: RisuModule): Promise<string> {
    const storage = await getSqlStorage();
    const converted = fromLegacyModule(incoming);
    const created = await storage.module.create(converted.name);
    const patch: ModuleUpdate = {};
    for (const key of PLUGIN_MODULE_KEYS) {
      const patchValue = converted[key];
      if (patchValue !== undefined) {
        assignModulePatchField(patch, key, patchValue);
      }
    }
    await created.update(patch);
    return created.id;
  }
}
