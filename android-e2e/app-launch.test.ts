import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { z } from "zod";
import { resetAndroidE2eAppData } from "./android-device";
import {
  ANDROID_E2E_ARTIFACTS_DIR,
  ANDROID_E2E_CHROMEDRIVER_DIR,
  createAndroidDriver,
  waitForWebviewContext,
} from "./android-session";
import { getAndroidE2eTestTimeout } from "./appium-capabilities";

const launchStateSchema = z.object({
  bodyText: z.string(),
  href: z.string(),
  isNative: z.boolean(),
});
const materialStateSchema = z.object({
  accent: z.string(),
  surface: z.string(),
  background: z.string(),
});

let driver: WebdriverIO.Browser | undefined;

/**
 * Captures the Android window manager dump via adb.
 * adb로 Android 윈도우 매니저 덤프를 가져옴.
 */
function readWindowDump(): string {
  const args = process.env.ANDROID_E2E_UDID
    ? ["-s", process.env.ANDROID_E2E_UDID, "shell", "dumpsys", "window"]
    : ["shell", "dumpsys", "window"];
  return execFileSync("adb", args, { encoding: "utf8" });
}

/**
 * Verifies the Capacitor WebView document loaded on the native origin with visible content.
 * Capacitor WebView 문서가 네이티브 오리진에서 보이는 콘텐츠와 함께 로드되었는지 검증함.
 */
async function assertWebviewRendered(
  browser: WebdriverIO.Browser,
): Promise<void> {
  await browser.waitUntil(
    async () =>
      Boolean(await browser.execute(() => document.readyState === "complete")),
    {
      timeout: 30_000,
      interval: 250,
      timeoutMsg: "Capacitor document did not finish loading",
    },
  );

  const rawState: unknown = await browser.execute(() => {
    let isNative = false;
    const capDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "Capacitor",
    );
    const capValue: unknown = capDescriptor?.value;
    if (capValue && typeof capValue === "object") {
      const fnDescriptor = Object.getOwnPropertyDescriptor(
        capValue,
        "isNativePlatform",
      );
      const fnValue: unknown = fnDescriptor?.value;
      if (typeof fnValue === "function") {
        isNative = Boolean(Reflect.apply(fnValue, capValue, []));
      }
    }
    return {
      bodyText: document.body.innerText,
      href: location.href,
      isNative,
    };
  });
  const state = launchStateSchema.parse(rawState);

  assert.equal(
    state.isNative,
    true,
    "Capacitor did not report a native platform",
  );
  assert.match(state.href, /^https:\/\/localhost(?:\/|$)/);
  assert.ok(
    state.bodyText.trim().length > 0,
    "The packaged app rendered an empty document",
  );
  assert.doesNotMatch(state.bodyText, /Legal documents not configured/i);
}

/**
 * Verifies immersive status bar handling and Android Material dynamic palette variables.
 * 몰입형 상태 표시줄 처리와 Android Material 동적 팔레트 변수를 검증함.
 */
async function assertAndroidMaterialTheme(
  browser: WebdriverIO.Browser,
): Promise<void> {
  await browser.waitUntil(
    () =>
      Promise.resolve(
        /type=statusBars[^\n]*visible=false/.test(readWindowDump()),
      ),
    {
      timeout: 5_000,
      interval: 250,
      timeoutMsg: "Android status bar stayed visible",
    },
  );

  await browser.waitUntil(
    async () =>
      Boolean(
        await browser.execute(() => {
          const root = document.documentElement;
          const accent = getComputedStyle(root)
            .getPropertyValue("--risu-android-system-accent")
            .trim();
          return (
            root.classList.contains("theme-android-material") &&
            accent.length > 0
          );
        }),
      ),
    {
      timeout: 15_000,
      interval: 250,
      timeoutMsg: "Android Material theme or dynamic palette was not applied",
    },
  );

  const rawMaterial: unknown = await browser.execute(() => {
    const style = getComputedStyle(document.documentElement);
    return {
      accent: style.getPropertyValue("--risu-android-system-accent").trim(),
      surface: style.getPropertyValue("--risu-android-system-surface").trim(),
      background: style.getPropertyValue("--risu-theme-bgcolor").trim(),
    };
  });
  const materialState = materialStateSchema.parse(rawMaterial);
  assert.match(materialState.accent, /^#[0-9a-f]{6}$/i);
  assert.match(materialState.surface, /^#[0-9a-f]{6}$/i);
  assert.equal(materialState.background, materialState.surface);
}

after(async () => {
  if (driver) await driver.deleteSession();
});

test(
  "the packaged Android app exposes a working Capacitor WebView",
  { timeout: getAndroidE2eTestTimeout(120_000) },
  async () => {
    await mkdir(ANDROID_E2E_CHROMEDRIVER_DIR, { recursive: true });
    resetAndroidE2eAppData();
    driver = await createAndroidDriver();

    try {
      await waitForWebviewContext(driver);
      await assertWebviewRendered(driver);
      await assertAndroidMaterialTheme(driver);
    } catch (error) {
      try {
        await mkdir(ANDROID_E2E_ARTIFACTS_DIR, { recursive: true });
        await driver.saveScreenshot(
          join(ANDROID_E2E_ARTIFACTS_DIR, "app-launch-failure.png"),
        );
      } catch (screenshotError) {
        console.error("Could not capture Android launch failure", screenshotError);
      }
      throw error;
    }
  },
);
