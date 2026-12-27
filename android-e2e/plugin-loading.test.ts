import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { z } from "zod";
import {
  ANDROID_E2E_APP_PACKAGE,
  resetAndroidE2eAppData,
} from "./android-device";
import {
  ANDROID_E2E_ARTIFACTS_DIR,
  ANDROID_E2E_CHROMEDRIVER_DIR,
  createAndroidDriver,
  waitForWebviewContext,
} from "./android-session";
import { getAndroidE2eTestTimeout } from "./appium-capabilities";

const pluginPageStateSchema = z.object({
  hasLoadingStatus: z.boolean(),
  statusText: z.string(),
  hasLoadFailedAlert: z.boolean(),
  alertText: z.string(),
  hasImportButton: z.boolean(),
  iframeCount: z.number(),
  bodyText: z.string(),
});
const txOpenResultSchema = z.object({
  ok: z.boolean(),
  id: z.string().optional(),
  reason: z.string().optional(),
});
const reloadStateSchema = z.object({
  readyState: z.string(),
  bodyText: z.string(),
});

const OVERSIZED_V3_SEED_SQL = `
  DELETE FROM system__plugin_records;
  INSERT INTO system__plugin_records (
    plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled
  ) VALUES (
    'e2e-large-1', 0, 'oversized_v3_plugin', 'Oversized V3 Plugin', '3.0', '1.0.0', NULL, 1
  );
  INSERT INTO system__plugin_scripts (plugin_id, script)
  VALUES ('e2e-large-1', 'await risuai.log("[E2E_OVERSIZED_OK]");');
  DELETE FROM system__plugin_values;
  INSERT INTO system__plugin_values (
    plugin_id, node_id, parent_node_id, member_key, encoded_member_key, position,
    value_type, text_value, encoded_text_value, number_value, boolean_value
  ) VALUES
    ('e2e-large-1', 0, NULL, NULL, NULL, NULL, 'object', NULL, NULL, NULL, NULL),
    ('e2e-large-1', 1, 0, 'arguments', NULL, NULL, 'object', NULL, NULL, NULL, NULL),
    ('e2e-large-1', 2, 1, 'big_arg', NULL, NULL, 'text', 'string', NULL, NULL, NULL),
    ('e2e-large-1', 3, 0, 'realArg', NULL, NULL, 'object', NULL, NULL, NULL, NULL);
  WITH RECURSIVE cnt(x) AS (
    SELECT 1
    UNION ALL
    SELECT x + 1 FROM cnt WHERE x < 5000
  )
  INSERT INTO system__plugin_values (
    plugin_id, node_id, parent_node_id, member_key, encoded_member_key, position,
    value_type, text_value, encoded_text_value, number_value, boolean_value
  )
  SELECT 'e2e-large-1', 10 + x, 3, 'k_' || x, NULL, NULL, 'text', 'val_' || x, NULL, NULL, NULL
  FROM cnt;
  INSERT INTO system__plugin_values (
    plugin_id, node_id, parent_node_id, member_key, encoded_member_key, position,
    value_type, text_value, encoded_text_value, number_value, boolean_value
  ) VALUES
    ('e2e-large-1', 5011, 3, 'big_arg', NULL, NULL, 'text', printf('%.*c', 2600000, 'X'), NULL, NULL, NULL);
`;

const RESILIENCE_COMBO_SEED_SQL = `
  DELETE FROM system__plugin_records;
  INSERT INTO system__plugin_records (
    plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled
  ) VALUES
    ('combo-plug-1', 0, 'broken_first_plugin', 'Broken First Plugin', '3.0', '1.0.0', NULL, 1),
    ('combo-plug-2', 1, 'healthy_second_plugin', 'Healthy Second Plugin', '3.0', '1.0.0', NULL, 1);
  INSERT INTO system__plugin_scripts (plugin_id, script)
  VALUES ('combo-plug-2', 'await risuai.log("[HEALTHY_SECOND_BOOT_OK]");');
  DELETE FROM system__plugin_values;
  INSERT INTO system__plugin_values (
    plugin_id, node_id, parent_node_id, member_key, encoded_member_key, position,
    value_type, text_value, encoded_text_value, number_value, boolean_value
  ) VALUES
    ('combo-plug-1', 0, NULL, NULL, NULL, NULL, 'object', NULL, NULL, NULL, NULL),
    ('combo-plug-1', 1, 0, 'arguments', NULL, NULL, 'null', NULL, NULL, NULL, NULL),
    ('combo-plug-1', 2, 0, 'realArg', NULL, NULL, 'null', NULL, NULL, NULL, NULL),
    ('combo-plug-1', 3, 0, 'customLink', NULL, NULL, 'array', NULL, NULL, NULL, NULL),
    ('combo-plug-1', 4, 3, NULL, NULL, 0, 'object', NULL, NULL, NULL, NULL),
    ('combo-plug-1', 5, 4, 'link', NULL, NULL, 'text', 'https://example.com', NULL, NULL, NULL),
    ('combo-plug-1', 6, 3, NULL, NULL, 1, 'object', NULL, NULL, NULL, NULL),
    ('combo-plug-1', 7, 6, 'link', NULL, NULL, 'text', 'https://example.com', NULL, NULL, NULL),
    ('combo-plug-2', 0, NULL, NULL, NULL, NULL, 'object', NULL, NULL, NULL, NULL),
    ('combo-plug-2', 1, 0, 'arguments', NULL, NULL, 'object', NULL, NULL, NULL, NULL),
    ('combo-plug-2', 2, 0, 'realArg', NULL, NULL, 'object', NULL, NULL, NULL, NULL);
`;

let driver: WebdriverIO.Browser | undefined;

/**
 * Runs an adb command scoped to `ANDROID_E2E_UDID` when configured.
 * `ANDROID_E2E_UDID`가 설정된 경우 해당 기기로 한정해 adb 명령을 실행함.
 */
function runAdb(args: string[]): string {
  const scopedArgs = process.env.ANDROID_E2E_UDID
    ? ["-s", process.env.ANDROID_E2E_UDID, ...args]
    : args;
  return execFileSync("adb", scopedArgs, { encoding: "utf8" });
}

/**
 * Runs an adb command returning raw binary output.
 * 원시 바이너리 출력을 반환하는 adb 명령을 실행함.
 */
function runAdbBuffer(args: string[]): Buffer {
  const scopedArgs = process.env.ANDROID_E2E_UDID
    ? ["-s", process.env.ANDROID_E2E_UDID, ...args]
    : args;
  return execFileSync("adb", scopedArgs, { maxBuffer: 64 * 1024 * 1024 });
}

/**
 * Waits for the E2E fixture character to render in the main app shell.
 * 메인 앱 셸에 E2E 픽스처 캐릭터가 렌더링될 때까지 기다림.
 */
async function waitForAppShell(browser: WebdriverIO.Browser): Promise<void> {
  await browser.waitUntil(
    async () =>
      Boolean(
        await browser.execute(() =>
          document.body.innerText.includes(
            "Android E2E Module Rendering Character",
          ),
        ),
      ),
    {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: "App shell did not render fixture character",
    },
  );
}

/**
 * Waits for the first visible button matching any selector and clicks it.
 * 지정한 셀렉터 중 처음 보이는 버튼이 나타날 때까지 기다린 뒤 클릭함.
 */
async function clickFirstVisibleButton(
  browser: WebdriverIO.Browser,
  selectors: readonly string[],
  timeout: number,
  timeoutMsg: string,
): Promise<void> {
  await browser.waitUntil(
    async () =>
      Boolean(
        await browser.execute((list: readonly string[]) => {
          for (const selector of list) {
            const btn = document.querySelector<HTMLButtonElement>(selector);
            if (btn && btn.getClientRects().length > 0) {
              btn.click();
              return true;
            }
          }
          return false;
        }, selectors),
      ),
    { timeout, interval: 250, timeoutMsg },
  );
}

/**
 * Navigates from the Android shell to the Plugin settings page.
 * Android 셸에서 플러그인 설정 페이지로 이동함.
 */
async function openPluginSettings(
  browser: WebdriverIO.Browser,
): Promise<void> {
  await clickFirstVisibleButton(
    browser,
    [
      'button[aria-label="Settings tab"]',
      '[data-testid="settings-button"]',
      ".rs-sidebar-toggle",
    ],
    30_000,
    "Neither Settings button nor sidebar toggle appeared",
  );

  const alreadyInSettings = await browser.execute(() =>
    Boolean(document.querySelector('[data-testid="settings-plugin-button"]')),
  );
  if (!alreadyInSettings) {
    await clickFirstVisibleButton(
      browser,
      ['[data-testid="hamburger-button"]', ".rs-sidebar-menu-button"],
      10_000,
      "Sidebar hamburger button did not appear",
    );
    await clickFirstVisibleButton(
      browser,
      ['[data-testid="settings-button"]', ".rs-sidebar-menu-popover button.ico"],
      10_000,
      "Settings button did not appear in sidebar popover",
    );
  }

  await clickFirstVisibleButton(
    browser,
    ['[data-testid="settings-plugin-button"]'],
    15_000,
    "Plugin settings button did not appear",
  );
}

/**
 * Reads the current loading, error, and rendered state of PluginSettings.
 * PluginSettings의 현재 로딩·오류·렌더링 상태를 읽음.
 */
async function readPluginPageState(browser: WebdriverIO.Browser) {
  const raw: unknown = await browser.execute(() => {
    const status = document.querySelector('[role="status"]');
    const alert = document.querySelector('[role="alert"]');
    const importBtn = document.querySelector(
      '[data-testid="settings-plugin-import-button"]',
    );
    return {
      hasLoadingStatus: Boolean(status),
      statusText: status?.textContent?.trim() ?? "",
      hasLoadFailedAlert: Boolean(alert),
      alertText: alert?.textContent?.trim() ?? "",
      hasImportButton: Boolean(importBtn),
      iframeCount: document.querySelectorAll("iframe").length,
      bodyText: document.body.innerText.slice(0, 2000),
    };
  });
  return pluginPageStateSchema.parse(raw);
}

/**
 * Waits until PluginSettings exits the loading state and returns its final state.
 * PluginSettings가 로딩 상태를 벗어날 때까지 기다린 뒤 최종 상태를 반환함.
 */
async function waitForPluginSettingsSettled(
  browser: WebdriverIO.Browser,
  timeout: number,
  timeoutMsg: string,
) {
  await browser.waitUntil(
    async () => {
      const state = await readPluginPageState(browser);
      return state.hasImportButton || state.hasLoadFailedAlert;
    },
    { timeout, interval: 500, timeoutMsg },
  );
  return await readPluginPageState(browser);
}

/**
 * Invokes a `NativeSqlite` Capacitor plugin method via `Capacitor.nativePromise`.
 * `Capacitor.nativePromise`를 통해 `NativeSqlite` Capacitor 플러그인 메서드를 호출함.
 */
async function callNativeSqlite(
  browser: WebdriverIO.Browser,
  method: "beginTransaction" | "rollbackTransaction",
  options: { expectedRevision?: null; id?: string },
): Promise<z.infer<typeof txOpenResultSchema>> {
  const raw: unknown = await browser.execute(
    async (
      pluginMethod: "beginTransaction" | "rollbackTransaction",
      pluginOptions: { expectedRevision?: null; id?: string },
    ) => {
      const readProp = (target: unknown, key: string): unknown => {
        if (!target || typeof target !== "object") return undefined;
        return Object.getOwnPropertyDescriptor(target, key)?.value;
      };
      const capacitor = readProp(globalThis, "Capacitor");
      const nativePromise = readProp(capacitor, "nativePromise");
      if (typeof nativePromise !== "function") {
        return { ok: false, reason: "Capacitor.nativePromise missing" };
      }
      try {
        const result: unknown = await Reflect.apply(nativePromise, capacitor, [
          "NativeSqlite",
          pluginMethod,
          pluginOptions,
        ]);
        if (pluginMethod === "rollbackTransaction") {
          return { ok: true };
        }
        const id = readProp(result, "id");
        if (typeof id === "string") {
          return { ok: true, id };
        }
        return { ok: false, id: undefined };
      } catch (err: unknown) {
        return { ok: false, reason: String(err) };
      }
    },
    method,
    options,
  );
  return txOpenResultSchema.parse(raw);
}

const ACTIVE_TRANSACTION_ERROR =
  "A native SQLite transaction is already active";

/**
 * Opens an uncommitted NativeSqlite transaction inside the Android WebView,
 * retrying briefly if the app's own background transaction is currently active.
 * Android WebView 내부에서 커밋되지 않은 NativeSqlite 트랜잭션을 시작하며,
 * 앱 자체의 백그라운드 트랜잭션이 활성 상태인 경우 잠시 재시도함.
 */
async function openNativeSqliteTransaction(
  browser: WebdriverIO.Browser,
): Promise<z.infer<typeof txOpenResultSchema>> {
  let lastResult: z.infer<typeof txOpenResultSchema> = {
    ok: false,
    reason: "NativeSqlite.beginTransaction did not run",
  };
  await browser.waitUntil(
    async () => {
      lastResult = await callNativeSqlite(browser, "beginTransaction", {
        expectedRevision: null,
      });
      if (lastResult.ok) {
        return true;
      }
      return !lastResult.reason?.includes(ACTIVE_TRANSACTION_ERROR);
    },
    {
      timeout: 15_000,
      interval: 250,
      timeoutMsg:
        "Timed out waiting for active NativeSqlite transaction to finish",
    },
  );
  return lastResult;
}

/**
 * Rolls back an active NativeSqlite transaction inside the Android WebView.
 * Android WebView 내부에서 활성 NativeSqlite 트랜잭션을 롤백함.
 */
async function rollbackNativeSqliteTransaction(
  browser: WebdriverIO.Browser,
  id: string,
): Promise<z.infer<typeof txOpenResultSchema>> {
  return await callNativeSqlite(browser, "rollbackTransaction", { id });
}

/**
 * Reloads the Capacitor WebView and waits until the new document finishes loading.
 * Capacitor WebView를 새로고침하고 새 문서 로드가 완료될 때까지 기다림.
 */
async function reloadWebview(browser: WebdriverIO.Browser): Promise<void> {
  await browser.execute(() => {
    document.documentElement.dataset.e2eReloadMarker = "before";
  });
  try {
    await browser.execute(() => {
      location.reload();
    });
  } catch {
    // Reloading can invalidate the execution context before execute returns.
  }
  await browser.waitUntil(
    async () => {
      try {
        return Boolean(
          await browser.execute(
            () =>
              document.documentElement.dataset.e2eReloadMarker !== "before" &&
              document.readyState === "complete",
          ),
        );
      } catch {
        return false;
      }
    },
    {
      timeout: 30_000,
      interval: 250,
      timeoutMsg: "WebView did not finish reloading",
    },
  );
}

/**
 * Pulls the app SQLite database, executes `seedSql`, and pushes it back.
 * 앱 SQLite 데이터베이스를 가져와 `seedSql`을 실행한 뒤 다시 푸시함.
 */
async function applySqlToAndroidDb(seedSql: string): Promise<void> {
  const localDb = join(ANDROID_E2E_ARTIFACTS_DIR, "tmp-plugin-e2e.db");
  const sqlScript = join(ANDROID_E2E_ARTIFACTS_DIR, "tmp-plugin-e2e.sql");
  await rm(localDb, { force: true });
  await rm(`${localDb}-wal`, { force: true });
  await rm(`${localDb}-shm`, { force: true });

  runAdb(["shell", "am", "force-stop", ANDROID_E2E_APP_PACKAGE]);

  const dbBytes = runAdbBuffer([
    "exec-out",
    "run-as",
    ANDROID_E2E_APP_PACKAGE,
    "cat",
    "databases/risuai-localSQLite.db",
  ]);
  await writeFile(localDb, dbBytes);

  for (const suffix of ["-wal", "-shm"]) {
    try {
      const extra = runAdbBuffer([
        "exec-out",
        "run-as",
        ANDROID_E2E_APP_PACKAGE,
        "cat",
        `databases/risuai-localSQLite.db${suffix}`,
      ]);
      if (
        extra.length > 0 &&
        !extra.toString("utf8").includes("No such file")
      ) {
        await writeFile(`${localDb}${suffix}`, extra);
      }
    } catch {
      // Optional WAL/SHM sidecar files.
    }
  }

  await writeFile(
    sqlScript,
    `PRAGMA wal_checkpoint(TRUNCATE);\nPRAGMA journal_mode=DELETE;\n${seedSql}\n`,
    "utf8",
  );
  execFileSync("sqlite3", [localDb, `.read ${sqlScript}`], {
    stdio: "inherit",
  });

  runAdb(["push", localDb, "/data/local/tmp/risuai-plugin-e2e.db"]);
  runAdb([
    "shell",
    `run-as ${ANDROID_E2E_APP_PACKAGE} sh -c 'rm -f databases/risuai-localSQLite.db-wal databases/risuai-localSQLite.db-shm && cp /data/local/tmp/risuai-plugin-e2e.db databases/risuai-localSQLite.db'`,
  ]);
  runAdb(["shell", "rm", "-f", "/data/local/tmp/risuai-plugin-e2e.db"]);
  await rm(localDb, { force: true });
  await rm(sqlScript, { force: true });
}

after(async () => {
  if (driver) await driver.deleteSession();
});

test(
  "Android NativeSqlitePlugin recovers cleanly when WebView reloads during an active transaction",
  { timeout: getAndroidE2eTestTimeout(120_000) },
  async () => {
    await mkdir(ANDROID_E2E_CHROMEDRIVER_DIR, { recursive: true });
    resetAndroidE2eAppData();

    driver = await createAndroidDriver();
    try {
      await waitForWebviewContext(driver);
      await waitForAppShell(driver);

      const txOpened = await openNativeSqliteTransaction(driver);
      assert.equal(txOpened.ok, true, txOpened.reason);

      await reloadWebview(driver);

      await waitForAppShell(driver);
      const rawReload: unknown = await driver.execute(() => ({
        readyState: document.readyState,
        bodyText: document.body.innerText.slice(0, 500),
      }));
      const reloadState = reloadStateSchema.parse(rawReload);
      assert.match(
        reloadState.bodyText,
        /Android E2E Module Rendering Character/,
      );

      const postReloadTx = await openNativeSqliteTransaction(driver);
      assert.equal(postReloadTx.ok, true, postReloadTx.reason);
      assert.ok(postReloadTx.id);
      assert.notEqual(postReloadTx.id, txOpened.id);
      const rolledBack = await rollbackNativeSqliteTransaction(
        driver,
        postReloadTx.id,
      );
      assert.equal(rolledBack.ok, true, rolledBack.reason);
    } finally {
      await driver.deleteSession();
      driver = undefined;
    }
  },
);

test(
  "Android loads oversized (>2.5MB) system__plugin_values row via v3 PK lookup",
  { timeout: getAndroidE2eTestTimeout(120_000) },
  async () => {
    await applySqlToAndroidDb(OVERSIZED_V3_SEED_SQL);

    driver = await createAndroidDriver();
    try {
      await waitForWebviewContext(driver);
      await openPluginSettings(driver);

      const finalState = await waitForPluginSettingsSettled(
        driver,
        30_000,
        "PluginSettings stayed stuck loading oversized v3 row",
      );
      assert.equal(finalState.hasLoadingStatus, false);
      assert.equal(finalState.hasLoadFailedAlert, false);
      assert.equal(finalState.hasImportButton, true);
      assert.match(finalState.bodyText, /Oversized V3 Plugin/);
      assert.ok(finalState.iframeCount >= 1);
    } finally {
      await driver.deleteSession();
      driver = undefined;
    }
  },
);

test(
  "Android handles null plugin extension fields, duplicate customLink keys, and missing plugin scripts without freezing",
  { timeout: getAndroidE2eTestTimeout(120_000) },
  async () => {
    await applySqlToAndroidDb(RESILIENCE_COMBO_SEED_SQL);

    driver = await createAndroidDriver();
    try {
      await waitForWebviewContext(driver);
      await openPluginSettings(driver);

      const finalState = await waitForPluginSettingsSettled(
        driver,
        20_000,
        "PluginSettings stayed stuck in loading state",
      );
      assert.equal(finalState.hasLoadingStatus, false);
      assert.equal(finalState.hasLoadFailedAlert, false);
      assert.equal(finalState.hasImportButton, true);
      assert.match(finalState.bodyText, /Broken First Plugin/);
      assert.match(finalState.bodyText, /Healthy Second Plugin/);
      assert.ok(
        finalState.iframeCount >= 1,
        `Expected healthy second plugin iframe to mount despite first plugin missing script, got ${finalState.iframeCount}`,
      );
    } finally {
      await driver.deleteSession();
      driver = undefined;
    }
  },
);
