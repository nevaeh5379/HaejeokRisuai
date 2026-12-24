import { describe, expect, test } from "vitest";
import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import { setSettingValue } from "src/ts/setting/utils";
import type { SettingContext, SettingItem } from "src/ts/setting/types";
import { getModelInfo } from "src/ts/model/modellist";

/**
 * Builds a minimal setting context backed by default preset fields.
 * 기본 프리셋 필드로 구성된 최소 설정 컨텍스트를 생성함.
 *
 * @returns Setting context suitable for `setSettingValue`. `setSettingValue`에 사용할 설정 컨텍스트.
 */
function createTestContext(): SettingContext {
  const defaults = createPresetSettings();
  return {
    db: { ...defaults },
    preset: {
      ...defaults,
      id: "",
      position: 0,
      name: "",
    },
    modelInfo: getModelInfo(""),
    subModelInfo: getModelInfo(""),
  };
}

/**
 * Verifies that `setSettingValue` persists to SQLite and invalidates read
 * caches before invoking `item.onChange`.
 * `setSettingValue`가 `item.onChange`를 호출하기 전에 SQLite 저장과 읽기 캐시
 * 무효화를 완료하는지 검증함.
 */
async function verifyOnChangeReadsFreshValue(): Promise<void> {
  const storage = new SqliteStorage(createNodeSqliteExecutor(":memory:"));
  try {
    await storage.init();
    setSqlStorageForTesting(storage);
    const sql = await getSqlStorage();

    await sql.setting.set("uiTheme", "default");
    const primed = await sql.setting.getMany(["uiTheme"]);
    expect(primed.uiTheme).toBe("default");

    let observedInsideOnChange: string | undefined;
    let onChangeDone: Promise<void> = Promise.resolve();

    const item: SettingItem = {
      id: "display.uiTheme",
      type: "select",
      bindKey: "uiTheme",
      onChange: () => {
        onChangeDone = (async () => {
          const activeSql = await getSqlStorage();
          const latest = await activeSql.setting.getMany(["uiTheme"]);
          observedInsideOnChange = latest.uiTheme;
        })();
      },
    };

    await setSettingValue(item, "android", createTestContext());
    await onChangeDone;

    expect(observedInsideOnChange).toBe("android");
    expect(await sql.setting.get("uiTheme")).toBe("android");
  } finally {
    setSqlStorageForTesting(null);
    await storage.close();
  }
}

/**
 * Verifies sequential select updates expose each latest persisted value to
 * `item.onChange`.
 * 연속적인 셀렉트 변경이 각각의 최신 저장 값을 `item.onChange`에 노출하는지
 * 검증함.
 */
async function verifySequentialSelectChanges(): Promise<void> {
  const storage = new SqliteStorage(createNodeSqliteExecutor(":memory:"));
  try {
    await storage.init();
    setSqlStorageForTesting(storage);
    const sql = await getSqlStorage();

    await sql.setting.set("textTheme", "standard");
    await sql.setting.getMany(["textTheme"]);

    const observed: Array<string | undefined> = [];
    const pendingReads: Array<Promise<void>> = [];

    const item: SettingItem = {
      id: "display.textTheme",
      type: "select",
      bindKey: "textTheme",
      onChange: () => {
        pendingReads.push(
          (async () => {
            const activeSql = await getSqlStorage();
            const latest = await activeSql.setting.getMany(["textTheme"]);
            observed.push(latest.textTheme);
          })(),
        );
      },
    };

    const ctx = createTestContext();
    await setSettingValue(item, "highcontrast", ctx);
    await setSettingValue(item, "standard", ctx);
    await Promise.all(pendingReads);

    expect(observed).toEqual(["highcontrast", "standard"]);
    expect(await sql.setting.get("textTheme")).toBe("standard");
  } finally {
    setSqlStorageForTesting(null);
    await storage.close();
  }
}

describe("setSettingValue persistence ordering (real SQLite)", () => {
  test("awaits SQLite persistence and cache invalidation before firing onChange", async () => {
    await verifyOnChangeReadsFreshValue();
  });

  test("persists sequential select changes in order and exposes each latest value to onChange", async () => {
    await verifySequentialSelectChanges();
  });
});
