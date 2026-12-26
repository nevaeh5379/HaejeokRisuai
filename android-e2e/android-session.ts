import assert from "node:assert/strict";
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
