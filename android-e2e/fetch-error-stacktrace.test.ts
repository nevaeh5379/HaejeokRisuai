import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { after, test } from "node:test";
import { z } from "zod";
import { resetAndroidE2eAppData } from "./android-device";
import {
  ANDROID_E2E_CHROMEDRIVER_DIR,
  applySqlToAndroidDb,
  createAndroidDriver,
  runAdb,
  waitForAppShell,
  waitForWebviewContext,
} from "./android-session";
import { getAndroidE2eTestTimeout } from "./appium-capabilities";

const errorModalStateSchema = z.object({
  visible: z.boolean(),
  message: z.string(),
  submsg: z.string(),
  hasDetailsButton: z.boolean(),
});

const stackTraceStateSchema = z.object({
  visible: z.boolean(),
  translationState: z.string(),
  text: z.string(),
});

const pluginMountStateSchema = z.object({
  iframeCount: z.number(),
  hasErrorModal: z.boolean(),
  hasTriggerButton: z.boolean(),
});

const ANDROID_FETCH_PLUGIN_SCRIPT = `
const BUTTON_NAME = "Android Fetch Error";
const FAILING_ENDPOINT = "https://127.0.0.1:1/v1/test?api_key=ANDROID_SECRET";

async function triggerAndroidPluginFetchFailure() {
  await risuai.nativeFetch(FAILING_ENDPOINT, {
    method: "POST",
    body: JSON.stringify({ ping: true }),
    headers: { "Content-Type": "application/json" },
  });
}

async function initPlugin() {
  await risuai.registerButton(
    {
      name: BUTTON_NAME,
      icon: "<span>ANDROID_FETCH_ERR</span>",
      iconType: "html",
      location: "action",
    },
    triggerAndroidPluginFetchFailure,
  );
}

void initPlugin();
`.trim();

const ANDROID_FETCH_PLUGIN_SEED_SQL = `
  DELETE FROM system__plugin_records;
  DELETE FROM system__plugin_scripts;
  DELETE FROM system__plugin_values;
  INSERT INTO system__plugin_records (
    plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled
  ) VALUES (
    'android-fetch-err-1',
    0,
    'android_fetch_error_plugin',
    'Android Fetch Error Plugin',
    '3.0',
    '1.0.0',
    'https://127.0.0.1:1/plugin.js',
    1
  );
  INSERT INTO system__plugin_scripts (plugin_id, script)
  VALUES ('android-fetch-err-1', '${ANDROID_FETCH_PLUGIN_SCRIPT.replaceAll("'", "''")}');
  INSERT INTO system__plugin_values (
    plugin_id, node_id, parent_node_id, member_key, encoded_member_key, position,
    value_type, text_value, encoded_text_value, number_value, boolean_value
  ) VALUES
    ('android-fetch-err-1', 0, NULL, NULL, NULL, NULL, 'object', NULL, NULL, NULL, NULL),
    ('android-fetch-err-1', 1, 0, 'arguments', NULL, NULL, 'object', NULL, NULL, NULL, NULL),
    ('android-fetch-err-1', 2, 0, 'realArg', NULL, NULL, 'object', NULL, NULL, NULL, NULL);
`;

const ANDROID_OFFLINE_AUTO_TRANSLATE_SEED_SQL = `
  INSERT OR REPLACE INTO system__settings (key, text_val, num_val, bool_val)
  VALUES
    ('translator', 'ko', NULL, NULL),
    ('translatorType', 'google', NULL, NULL),
    ('autoTranslate', NULL, NULL, 1);
`;

let driver: WebdriverIO.Browser | undefined;

/**
 * Toggles Android emulator Wi-Fi and mobile data connectivity for offline tests.
 * 오프라인 테스트를 위해 Android 에뮬레이터의 Wi-Fi 및 모바일 데이터 연결을 전환함.
 */
function setAndroidNetworkEnabled(enabled: boolean): void {
  const mode = enabled ? "enable" : "disable";
  runAdb(["shell", "svc", "wifi", mode]);
  runAdb(["shell", "svc", "data", mode]);
}

/**
 * Dismisses the startup TOS modal if present so it cannot overwrite or obscure
 * subsequent error-modal assertions on slower CI emulators.
 * 느린 CI 에뮬레이터에서 시작 TOS 모달이 이후 오류 모달을 덮어쓰거나 가리지
 * 않도록 표시되어 있으면 닫음.
 */
async function dismissStartupTosIfPresent(
  browser: WebdriverIO.Browser,
): Promise<void> {
  await browser.execute(() => {
    localStorage.setItem("haejeok_tos_2026_08_23", "true");
    if (!document.body.innerText.includes("Terms of Use")) return;
    const acceptBtn = Array.from(document.querySelectorAll("button")).find(
      (btn) => {
        const label = (btn.textContent ?? "").trim().toLowerCase();
        return label === "yes" || label === "accept" || label === "agree";
      },
    );
    if (acceptBtn instanceof HTMLButtonElement) acceptBtn.click();
  });
}

/**
 * Reads the current error modal state from the Android WebView DOM.
 * Android WebView DOM에서 현재 오류 모달 상태를 읽음.
 */
async function readErrorModalState(
  browser: WebdriverIO.Browser,
): Promise<z.infer<typeof errorModalStateSchema>> {
  const raw: unknown = await browser.execute(() => {
    const msgEl = document.querySelector('[data-testid="error-message"]');
    const submsgEl = msgEl?.nextElementSibling;
    const detailsBtn = Array.from(document.querySelectorAll("button")).find(
      (btn) => (btn.textContent ?? "").includes("Show Error Details"),
    );
    return {
      visible: msgEl !== null,
      message: (msgEl?.textContent ?? "").trim(),
      submsg:
        submsgEl instanceof HTMLElement
          ? (submsgEl.textContent ?? "").trim()
          : "",
      hasDetailsButton: detailsBtn !== undefined,
    };
  });
  return errorModalStateSchema.parse(raw);
}

/**
 * Opens error details and waits until stack-trace translation finishes settling.
 * 오류 상세를 열고 스택 트레이스 번역 상태가 안정될 때까지 기다림.
 */
async function openAndReadStackTrace(
  browser: WebdriverIO.Browser,
): Promise<z.infer<typeof stackTraceStateSchema>> {
  const clicked: unknown = await browser.execute(() => {
    const detailsBtn = Array.from(document.querySelectorAll("button")).find(
      (btn) => (btn.textContent ?? "").includes("Show Error Details"),
    );
    if (!(detailsBtn instanceof HTMLButtonElement)) return false;
    detailsBtn.click();
    return true;
  });
  assert.equal(clicked, true, "Show Error Details button was not clickable");

  let latest: z.infer<typeof stackTraceStateSchema> = {
    visible: false,
    translationState: "idle",
    text: "",
  };
  await browser.waitUntil(
    async () => {
      const raw: unknown = await browser.execute(() => {
        const pre = document.querySelector("pre.stack-trace");
        return {
          visible: pre !== null,
          translationState: pre?.getAttribute("data-translation-state") ?? "",
          text: pre?.textContent ?? "",
        };
      });
      latest = stackTraceStateSchema.parse(raw);
      return (
        latest.visible &&
        latest.translationState !== "idle" &&
        latest.translationState !== "translating"
      );
    },
    {
      timeout: 20_000,
      interval: 250,
      timeoutMsg: "Stack trace pre element did not settle",
    },
  );
  return latest;
}

/**
 * Opens the first character chat and waits for the seeded plugin's floating button.
 * 첫 번째 캐릭터 채팅을 열고 시드된 플러그인의 플로팅 버튼이 나타날 때까지 기다림.
 */
async function waitForPluginFloatingButton(
  browser: WebdriverIO.Browser,
  buttonLabel: string,
): Promise<z.infer<typeof pluginMountStateSchema>> {
  let mountState: z.infer<typeof pluginMountStateSchema> = {
    iframeCount: 0,
    hasErrorModal: false,
    hasTriggerButton: false,
  };
  await browser.waitUntil(
    async () => {
      const raw: unknown = await browser.execute((label: string) => {
        const triggerBtn = Array.from(
          document.querySelectorAll("button"),
        ).find((btn) => (btn.textContent ?? "").includes(label));
        if (!triggerBtn) {
          const charEl = document.querySelector("[data-char-id]");
          if (charEl instanceof HTMLElement) charEl.click();
        }
        return {
          iframeCount: document.querySelectorAll(
            "iframe[data-risu-plugin-frame]",
          ).length,
          hasErrorModal:
            document.querySelector('[data-testid="error-message"]') !== null,
          hasTriggerButton: triggerBtn !== undefined,
        };
      }, buttonLabel);
      mountState = pluginMountStateSchema.parse(raw);
      return mountState.iframeCount >= 1 && mountState.hasTriggerButton;
    },
    {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: `Seeded Android V3 plugin button "${buttonLabel}" did not appear`,
    },
  );
  return mountState;
}

/**
 * Collects WebView console logs and DOM snapshot when an Android E2E wait times out.
 * Android E2E 대기가 시간 초과될 때 WebView 콘솔 로그와 DOM 스냅샷을 수집함.
 */
async function collectFailureDiagnostics(
  browser: WebdriverIO.Browser,
): Promise<string> {
  const parts: string[] = [];
  try {
    const domSnapshot: unknown = await browser.execute(() => ({
      href: location.href,
      fetchName: window.fetch.name,
      tosKey: localStorage.getItem("haejeok_tos_2026_08_23"),
      errorEl: document.querySelector('[data-testid="error-message"]')?.textContent ?? null,
      bodyPreview: document.body.innerText.slice(0, 400),
    }));
    parts.push(`dom=${JSON.stringify(domSnapshot)}`);
  } catch (error) {
    parts.push(`domError=${String(error)}`);
  }
  try {
    const logs = await browser.getLogs("browser");
    parts.push(`console=${JSON.stringify(logs.slice(-15))}`);
  } catch (error) {
    parts.push(`consoleError=${String(error)}`);
  }
  return parts.join(" | ");
}

/**
 * Waits until an error modal appears matching `predicate`, attaching WebView diagnostics on timeout.
 * `predicate`를 만족하는 오류 모달이 나타날 때까지 기다리며, 시간 초과 시 WebView 진단을 첨부함.
 */
async function waitForErrorModal(
  browser: WebdriverIO.Browser,
  predicate: (modal: z.infer<typeof errorModalStateSchema>) => boolean,
  label: string,
): Promise<z.infer<typeof errorModalStateSchema>> {
  let modal = await readErrorModalState(browser);
  try {
    await browser.waitUntil(
      async () => {
        modal = await readErrorModalState(browser);
        return predicate(modal);
      },
      {
        timeout: 20_000,
        interval: 250,
        timeoutMsg: label,
      },
    );
  } catch (error) {
    const diag = await collectFailureDiagnostics(browser);
    throw new Error(
      `${label} (lastModal=${JSON.stringify(modal)}) | ${diag}`,
      { cause: error },
    );
  }
  return modal;
}

/**
 * Clicks the plugin floating button matching `buttonLabel` and waits for an error modal.
 * `buttonLabel`과 일치하는 플러그인 플로팅 버튼을 클릭하고 오류 모달을 기다림.
 */
async function triggerPluginButtonAndWaitForError(
  browser: WebdriverIO.Browser,
  buttonLabel: string,
): Promise<z.infer<typeof errorModalStateSchema>> {
  const clicked: unknown = await browser.execute((label: string) => {
    const triggerBtn = Array.from(document.querySelectorAll("button")).find(
      (btn) => (btn.textContent ?? "").includes(label),
    );
    if (!(triggerBtn instanceof HTMLButtonElement)) return false;
    triggerBtn.click();
    return true;
  }, buttonLabel);
  assert.equal(clicked, true, `${buttonLabel} button was not clickable`);

  return await waitForErrorModal(
    browser,
    (modal) => modal.visible && modal.message.length > 0,
    "Plugin nativeFetch failure did not show an error modal on Android",
  );
}

after(async () => {
  if (driver) await driver.deleteSession();
});

test(
  "Android WebView preserves original fetch call-site and redacted origin instead of only rejectHandler on unhandled fetch failure",
  { timeout: getAndroidE2eTestTimeout(120_000) },
  async () => {
    await mkdir(ANDROID_E2E_CHROMEDRIVER_DIR, { recursive: true });
    resetAndroidE2eAppData();

    driver = await createAndroidDriver();
    try {
      await waitForWebviewContext(driver);
      await waitForAppShell(driver);
      await dismissStartupTosIfPresent(driver);

      await driver.execute(() => {
        function triggerAndroidUnhandledFetch() {
          void fetch(
            "https://127.0.0.1:1/botSECRET_TOKEN/test?key=SECRET_KEY#frag",
          );
        }
        triggerAndroidUnhandledFetch();
      });

      const modal = await waitForErrorModal(
        driver,
        (state) => state.visible && state.message === "Failed to fetch",
        "Failed to fetch error modal did not appear in Android WebView",
      );

      assert.equal(modal.hasDetailsButton, true);
      assert.doesNotMatch(
        modal.submsg,
        /CORS/i,
        `Android local build should not show web CORS guidance, got: ${modal.submsg}`,
      );

      const stack = await openAndReadStackTrace(driver);
      assert.match(stack.text, /Risu environment: local/);
      assert.match(stack.text, /TypeError: Failed to fetch/);
      assert.match(
        stack.text,
        /\[Captured at fetch\] GET https:\/\/127\.0\.0\.1:1/,
      );
      assert.match(stack.text, /triggerAndroidUnhandledFetch/);
      assert.doesNotMatch(stack.text, /\[Captured at alert\.error\]/);
      assert.doesNotMatch(stack.text, /SECRET_TOKEN/);
      assert.doesNotMatch(stack.text, /SECRET_KEY/);
    } finally {
      await driver.deleteSession();
      driver = undefined;
    }
  },
);

test(
  "Android V3 plugin nativeFetch failure via floating action button surfaces error modal without leaking secrets",
  { timeout: getAndroidE2eTestTimeout(120_000) },
  async () => {
    await applySqlToAndroidDb(ANDROID_FETCH_PLUGIN_SEED_SQL, "fetch-e2e-seed");

    driver = await createAndroidDriver();
    try {
      await waitForWebviewContext(driver);
      await waitForAppShell(driver);
      await dismissStartupTosIfPresent(driver);

      const mountState = await waitForPluginFloatingButton(
        driver,
        "ANDROID_FETCH_ERR",
      );
      assert.equal(mountState.hasErrorModal, false);

      const modal = await triggerPluginButtonAndWaitForError(
        driver,
        "ANDROID_FETCH_ERR",
      );
      assert.doesNotMatch(modal.message, /ANDROID_SECRET/);

      const stack = await openAndReadStackTrace(driver);
      assert.ok(stack.text.length > 0);
      assert.doesNotMatch(stack.text, /ANDROID_SECRET/);
    } finally {
      await driver.deleteSession();
      driver = undefined;
    }
  },
);

test(
  "Android offline Google Translate auto-translation renders source message without Failed to fetch modal",
  { timeout: getAndroidE2eTestTimeout(120_000) },
  async () => {
    await applySqlToAndroidDb(
      ANDROID_OFFLINE_AUTO_TRANSLATE_SEED_SQL,
      "offline-translate-e2e",
    );
    try {
      setAndroidNetworkEnabled(false);
      driver = await createAndroidDriver();
      await waitForWebviewContext(driver);
      await waitForAppShell(driver);
      await dismissStartupTosIfPresent(driver);

      await driver.waitUntil(
        async () =>
          Boolean(
            await driver?.execute(() => {
              if (
                document.body.innerText.includes(
                  "ANDROID_E2E_PROMPT_MODULE_MARKER",
                )
              ) {
                return true;
              }
              const charEl = document.querySelector("[data-char-id]");
              if (charEl instanceof HTMLElement) charEl.click();
              return false;
            }),
          ),
        {
          timeout: 20_000,
          interval: 500,
          timeoutMsg: "Seeded chat message did not render while offline",
        },
      );

      // Give background Google Translate fetch attempts time to fail offline.
      // 오프라인 상태에서 백그라운드 Google Translate fetch 시도가 실패할 시간을 확보함.
      await new Promise((resolve) => setTimeout(resolve, 2500));

      const modal = await readErrorModalState(driver);
      assert.equal(
        modal.visible,
        false,
        `Unexpected error modal during offline auto-translation: ${modal.message}`,
      );
    } finally {
      setAndroidNetworkEnabled(true);
      if (driver) {
        await driver.deleteSession();
        driver = undefined;
      }
    }
  },
);
