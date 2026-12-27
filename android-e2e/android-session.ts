import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { remote } from "webdriverio";
import { z } from "zod";
import {
  ANDROID_E2E_APP_ACTIVITY,
  ANDROID_E2E_APP_PACKAGE,
} from "./android-device";
import {
  getAndroidE2eConnectionRetryTimeout,
  getAndroidE2eInfrastructureCapabilities,
} from "./appium-capabilities";

const appiumUrl = new URL(
  process.env.ANDROID_E2E_APPIUM_URL ?? "http://127.0.0.1:4723",
);

export const ANDROID_E2E_ARTIFACTS_DIR =
  process.env.ANDROID_E2E_ARTIFACTS ?? "android-e2e/artifacts";

export const ANDROID_E2E_CHROMEDRIVER_DIR =
  process.env.ANDROID_E2E_CHROMEDRIVER_DIR ??
  join(ANDROID_E2E_ARTIFACTS_DIR, "chromedrivers");

const logLevelSchema = z.enum([
  "trace",
  "debug",
  "info",
  "warn",
  "error",
  "silent",
]);
const contextsSchema = z.array(z.string());

/**
 * Resolves the configured WebdriverIO log level.
 * 설정된 WebdriverIO 로그 레벨을 확인함.
 */
function getLogLevel(): z.infer<typeof logLevelSchema> {
  const value = process.env.ANDROID_E2E_WDIO_LOG_LEVEL ?? "warn";
  const parsed = logLevelSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new Error(`Unsupported ANDROID_E2E_WDIO_LOG_LEVEL: ${value}`);
}

/**
 * Starts a WebdriverIO session attached to the packaged Android app.
 * 패키징된 Android 앱에 연결된 WebdriverIO 세션을 시작함.
 */
export async function createAndroidDriver(): Promise<WebdriverIO.Browser> {
  return await remote({
    protocol: appiumUrl.protocol.replace(":", ""),
    hostname: appiumUrl.hostname,
    port: Number(appiumUrl.port),
    path: "/",
    logLevel: getLogLevel(),
    connectionRetryTimeout: getAndroidE2eConnectionRetryTimeout(),
    capabilities: {
      platformName: "Android",
      "appium:automationName": "UiAutomator2",
      ...getAndroidE2eInfrastructureCapabilities(),
      "appium:deviceName": process.env.ANDROID_E2E_DEVICE_NAME ?? "Android",
      ...(process.env.ANDROID_E2E_UDID
        ? { "appium:udid": process.env.ANDROID_E2E_UDID }
        : {}),
      "appium:appPackage": ANDROID_E2E_APP_PACKAGE,
      "appium:appActivity": ANDROID_E2E_APP_ACTIVITY,
      "appium:autoGrantPermissions": true,
      "appium:noReset": true,
      "appium:newCommandTimeout": 120,
      "appium:ensureWebviewsHavePages": true,
      "appium:chromedriverExecutableDir": ANDROID_E2E_CHROMEDRIVER_DIR,
    },
  });
}

/**
 * Picks the app Capacitor WebView context name from a list of contexts.
 * 컨텍스트 목록에서 앱의 Capacitor WebView 컨텍스트 이름을 선택함.
 */
function pickWebviewContext(rawContexts: unknown): string | undefined {
  const parsed = contextsSchema.safeParse(rawContexts);
  if (!parsed.success) return undefined;
  return (
    parsed.data.find((context) => context === "WEBVIEW_co.aiclient.risu") ??
    parsed.data.find(
      (context) =>
        context.startsWith("WEBVIEW_") && context !== "WEBVIEW_chrome",
    )
  );
}

/**
 * Waits until the packaged app exposes a Capacitor WebView context and switches to it.
 * 패키징된 앱이 Capacitor WebView 컨텍스트를 노출할 때까지 기다린 뒤 전환함.
 */
export async function waitForWebviewContext(
  browser: WebdriverIO.Browser,
): Promise<void> {
  let webviewContext: string | undefined;
  await browser.waitUntil(
    async () => {
      webviewContext = pickWebviewContext(await browser.getContexts());
      return Boolean(webviewContext);
    },
    {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: "Capacitor WebView context did not appear",
    },
  );
  assert.ok(webviewContext);
  await browser.switchContext(webviewContext);
}

/**
 * Resolves a fixed absolute executable path from known non-writable locations
 * so `execFileSync` does not rely on an untrusted `PATH` lookup.
 * 신뢰할 수 없는 `PATH` 조회에 의존하지 않도록 알려진 고정 경로에서
 * 절대 실행 파일 경로를 찾음.
 */
function resolveFixedExecutable(
  name: string,
  candidates: readonly string[],
): string {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Could not locate ${name} in fixed paths: ${candidates.filter(Boolean).join(", ")}`,
  );
}

/**
 * Resolves the absolute `adb` binary path from Android SDK environment or fixed system paths.
 * Android SDK 환경 변수 또는 고정 시스템 경로에서 `adb` 바이너리의 절대 경로를 찾음.
 */
function resolveAdbExecutable(): string {
  const isWindows = process.platform === "win32";
  const binaryName = isWindows ? "adb.exe" : "adb";
  const candidates: string[] = [];
  for (const root of [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    isWindows && process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, "Android", "Sdk")
      : undefined,
    "/opt/android-sdk",
  ]) {
    if (root) candidates.push(join(root, "platform-tools", binaryName));
  }
  if (!isWindows) candidates.push("/usr/bin/adb", "/usr/local/bin/adb");
  return resolveFixedExecutable(binaryName, candidates);
}

/**
 * Resolves the absolute `sqlite3` binary path from fixed system locations.
 * 고정 시스템 경로에서 `sqlite3` 바이너리의 절대 경로를 찾음.
 */
function resolveSqlite3Executable(): string {
  if (process.platform === "win32") {
    return resolveFixedExecutable("sqlite3.exe", [
      "C:\\sqlite\\sqlite3.exe",
      "C:\\Program Files\\SQLite\\sqlite3.exe",
    ]);
  }
  return resolveFixedExecutable("sqlite3", [
    "/usr/bin/sqlite3",
    "/usr/local/bin/sqlite3",
    "/bin/sqlite3",
    "/opt/homebrew/bin/sqlite3",
  ]);
}

/**
 * Runs an adb command scoped to `ANDROID_E2E_UDID` when configured.
 * `ANDROID_E2E_UDID`가 설정된 경우 해당 기기로 한정해 adb 명령을 실행함.
 */
export function runAdb(args: string[]): string {
  const scopedArgs = process.env.ANDROID_E2E_UDID
    ? ["-s", process.env.ANDROID_E2E_UDID, ...args]
    : args;
  return execFileSync(resolveAdbExecutable(), scopedArgs, { encoding: "utf8" });
}

/**
 * Runs an adb command returning raw binary output.
 * 원시 바이너리 출력을 반환하는 adb 명령을 실행함.
 */
export function runAdbBuffer(args: string[]): Buffer {
  const scopedArgs = process.env.ANDROID_E2E_UDID
    ? ["-s", process.env.ANDROID_E2E_UDID, ...args]
    : args;
  return execFileSync(resolveAdbExecutable(), scopedArgs, {
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * Waits for the E2E fixture character to render in the main Android app shell.
 * 메인 Android 앱 셸에 E2E 픽스처 캐릭터가 렌더링될 때까지 기다림.
 */
export async function waitForAppShell(
  browser: WebdriverIO.Browser,
): Promise<void> {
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
 * Pulls the app's native SQLite database, executes `seedSql`, and pushes it back.
 * 앱의 네이티브 SQLite 데이터베이스를 내려받아 `seedSql`을 실행한 뒤 다시 푸시함.
 */
export async function applySqlToAndroidDb(
  seedSql: string,
  tempName = "tmp-android-e2e",
): Promise<void> {
  await mkdir(ANDROID_E2E_ARTIFACTS_DIR, { recursive: true });
  const localDb = join(ANDROID_E2E_ARTIFACTS_DIR, `${tempName}.db`);
  const sqlScript = join(ANDROID_E2E_ARTIFACTS_DIR, `${tempName}.sql`);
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
  assert.ok(dbBytes.length > 0, "Pulled Android SQLite database is empty");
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
      // 선택적 WAL/SHM 보조 파일은 없을 수 있음.
    }
  }

  await writeFile(
    sqlScript,
    `PRAGMA wal_checkpoint(TRUNCATE);\nPRAGMA journal_mode=DELETE;\n${seedSql}\n`,
    "utf8",
  );
  execFileSync(resolveSqlite3Executable(), [localDb, `.read ${sqlScript}`], {
    stdio: "inherit",
  });

  const remoteTmp = `/data/local/tmp/${tempName}.db`;
  runAdb(["push", localDb, remoteTmp]);
  runAdb([
    "shell",
    `run-as ${ANDROID_E2E_APP_PACKAGE} sh -c 'rm -f databases/risuai-localSQLite.db-wal databases/risuai-localSQLite.db-shm && cp ${remoteTmp} databases/risuai-localSQLite.db'`,
  ]);
  runAdb(["shell", "rm", "-f", remoteTmp]);
  await rm(localDb, { force: true });
  await rm(sqlScript, { force: true });
}
