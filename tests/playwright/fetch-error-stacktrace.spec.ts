import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";
import { createScratchBot } from "./helpers/character.ts";

test("Supporter Thanks 페이지에서 fetch 실패 시 인라인 오류를 표시하고 전역 에러 모달이 뜨지 않는다", async ({
  page,
}) => {
  const failedRequest = page.waitForEvent("requestfailed", (req) =>
    req.url().includes("sv.risuai.xyz/patreon/list"),
  );
  await page.route("https://sv.risuai.xyz/patreon/list", (route) =>
    route.abort("failed"),
  );

  await page.getByTestId("hamburger-button").click();
  await page.getByTestId("settings-button").click();
  await page.getByTestId("settings-thanks-button").click();

  await expect(
    page.getByRole("heading", { name: "Supporter Thanks" }),
  ).toBeVisible();
  await failedRequest;

  await expect(
    page.getByText(/network is unstable or the server is down/i),
  ).toBeVisible();
  await expect(page.getByTestId("error-message")).toHaveCount(0);
});

test("TTS 음성 목록 fetch 실패 시 전역 에러 모달 없이 기본 선택지를 표시한다", async ({
  page,
}) => {
  const failedElevenLabs = page.waitForEvent("requestfailed", (req) =>
    req.url().includes("api.elevenlabs.io/v1/voices"),
  );
  await page.route("https://api.elevenlabs.io/v1/voices", (route) =>
    route.abort("failed"),
  );

  await createScratchBot(page);
  await page.getByTestId("sidebar-character-menu-button").click();
  await page.getByTestId("sidebar-volume2-icon").click();

  const ttsSelect = page.locator("select").first();
  await expect(ttsSelect).toBeVisible();
  await ttsSelect.selectOption("elevenlab");
  await failedElevenLabs;

  await expect(page.getByRole("option", { name: "Unset" })).toBeAttached();
  await expect(page.getByTestId("error-message")).toHaveCount(0);

  await ttsSelect.selectOption("VOICEVOX");
  await expect(page.getByRole("option", { name: "None" })).toBeAttached();
  await expect(page.getByTestId("error-message")).toHaveCount(0);
});

test("프레임 없는 TypeError: Failed to fetch 오류에서 호출 스택을 보존하고 번역 완료 후에도 오안내하지 않는다", async ({
  page,
}) => {
  await page.evaluate(() => {
    const err = new TypeError("Failed to fetch");
    err.stack = "TypeError: Failed to fetch";
    void Promise.reject(err);
  });

  await expect(page.getByTestId("error-message")).toHaveText("Failed to fetch");
  await page.getByRole("button", { name: "Show Error Details" }).click();

  const stackPre = page.locator("pre.stack-trace");
  await expect(stackPre).toBeVisible();
  await expect(stackPre).toHaveAttribute(
    "data-translation-state",
    "not-applicable",
  );
  await expect(stackPre).toContainText("TypeError: Failed to fetch");
  await expect(stackPre).toContainText("[Captured at alert.error]");
  await expect(stackPre).not.toContainText("Stack trace translation failed.");
});

test("보충 호출 스택의 번들 .js 소스맵이 지연 후 404여도 프레임 없는 오류에 번역 실패 안내를 표시하지 않는다", async ({
  page,
}) => {
  await page.route("**/assets/release-captured.js.map", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    await route.fulfill({ status: 404, body: "Not Found" });
  });

  const origin = new URL(page.url()).origin;
  await page.evaluate((baseOrigin) => {
    const err = new TypeError("Failed to fetch");
    err.stack = [
      "TypeError: Failed to fetch",
      "[Captured at alert.error]",
      `    at rejectHandler (${baseOrigin}/assets/release-captured.js:1:42)`,
    ].join("\n");
    void Promise.reject(err);
  }, origin);

  await expect(page.getByTestId("error-message")).toHaveText("Failed to fetch");
  await page.getByRole("button", { name: "Show Error Details" }).click();

  const stackPre = page.locator("pre.stack-trace");
  await expect(stackPre).toBeVisible();
  await expect(stackPre).toHaveAttribute(
    "data-translation-state",
    "not-applicable",
  );
  await expect(stackPre).toContainText("release-captured.js:1:42");
  await expect(stackPre).not.toContainText("Stack trace translation failed.");
});

test("원본 번들 .js 프레임의 sourcemap을 찾지 못하면 번역 실패 안내를 유지한다", async ({
  page,
}) => {
  await page.route("**/assets/missing-bundle.js.map", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.fulfill({ status: 404, body: "Not Found" });
  });

  const origin = new URL(page.url()).origin;
  await page.evaluate((baseOrigin) => {
    const err = new TypeError("Failed to fetch");
    err.stack = `TypeError: Failed to fetch\n    at broken (${baseOrigin}/assets/missing-bundle.js:1:42)`;
    void Promise.reject(err);
  }, origin);

  await expect(page.getByTestId("error-message")).toHaveText("Failed to fetch");
  await page.getByRole("button", { name: "Show Error Details" }).click();

  const stackPre = page.locator("pre.stack-trace");
  await expect(stackPre).toBeVisible();
  await expect(stackPre).toHaveAttribute("data-translation-state", "failed");
  await expect(stackPre).toContainText("Stack trace translation failed.");
  await expect(stackPre).toContainText("missing-bundle.js:1:42");
});

test("처리되지 않은 fetch 네트워크 실패 시 rejectHandler 대신 원래 fetch 호출 지점과 정제된 URL을 보존한다", async ({
  page,
}) => {
  await page.route("https://unhandled-fetch-fail.invalid/**", (route) =>
    route.abort("failed"),
  );

  await page.evaluate(() => {
    function triggerUnhandledFetchInPage() {
      void fetch(
        "https://unhandled-fetch-fail.invalid/api/v1/check?key=SECRET_KEY#frag",
      );
    }
    triggerUnhandledFetchInPage();
  });

  await expect(page.getByTestId("error-message")).toHaveText("Failed to fetch");
  await page.getByRole("button", { name: "Show Error Details" }).click();

  const stackPre = page.locator("pre.stack-trace");
  await expect(stackPre).toBeVisible();
  await expect(stackPre).toContainText("TypeError: Failed to fetch");
  await expect(stackPre).toContainText(
    "[Captured at fetch] GET https://unhandled-fetch-fail.invalid",
  );
  await expect(stackPre).toContainText("triggerUnhandledFetchInPage");
  await expect(stackPre).not.toContainText("[Captured at alert.error]");
  await expect(stackPre).not.toContainText("/api/v1/check");
  await expect(stackPre).not.toContainText("SECRET_KEY");
  await expect(stackPre).not.toContainText("Stack trace translation failed.");
});

test("테스트 플러그인의 updateURL fetch 실패는 무시하고 버튼 콜백의 nativeFetch 거부 시 에러 모달과 콜백 스택을 표시한다", async ({
  page,
}) => {
  const failedUpdateCheck = page.waitForEvent("requestfailed", (req) =>
    req.url().includes("plugin-update-fail.invalid/test-fetch-error-plugin.js"),
  );
  await page.route("https://plugin-update-fail.invalid/**", (route) =>
    route.abort("failed"),
  );
  await page.route("https://plugin-fetch-fail.invalid/**", (route) =>
    route.abort("failed"),
  );

  await createScratchBot(page);

  await page.getByTestId("hamburger-button").click();
  await page.getByTestId("settings-button").click();
  await page.getByTestId("settings-plugin-button").click();

  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByTestId("settings-plugin-import-button").click();
  const chooser = await chooserPromise;
  await chooser.setFiles(
    fileURLToPath(
      new URL("../fixtures/test-fetch-error-plugin.js", import.meta.url),
    ),
  );

  await expect(page.getByText("Test Fetch Error Plugin")).toBeVisible();
  await failedUpdateCheck;
  await expect(page.getByTestId("error-message")).toHaveCount(0);

  await page.getByTestId("settings-close-button").click();
  await page.locator("[data-char-id]").first().click();

  const triggerButton = page.getByRole("button", { name: "FETCH_ERR" });
  await expect(triggerButton).toBeVisible();

  const failedPluginFetch = page.waitForEvent("requestfailed", (req) =>
    req.url().includes("plugin-fetch-fail.invalid/v1/test"),
  );
  await triggerButton.click();
  await failedPluginFetch;

  await expect(page.getByTestId("error-message")).toHaveText("Failed to fetch");
  await page.getByRole("button", { name: "Show Error Details" }).click();

  const stackPre = page.locator("pre.stack-trace");
  await expect(stackPre).toBeVisible();
  await expect(stackPre).toContainText("Failed to fetch");
  await expect(stackPre).toContainText("handleCallbackReturn");
  await expect(stackPre).not.toContainText("SECRET_TOKEN");
});

test("자동 번역(Google Translate) fetch 실패 시 전역 에러 모달 없이 원문 채팅 응답을 표시한다", async ({
  page,
}) => {
  const failedTranslate = page.waitForEvent("requestfailed", (req) =>
    req.url().includes("translate.googleapis.com/translate_a/single"),
  );
  await page.route("https://translate.googleapis.com/**", (route) =>
    route.abort("failed"),
  );

  await createScratchBot(page);

  await page.getByTestId("hamburger-button").click();
  await page.getByTestId("settings-button").click();
  await page.getByTestId("settings-plugin-button").click();

  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByTestId("settings-plugin-import-button").click();
  const chooser = await chooserPromise;
  await chooser.setFiles(
    fileURLToPath(
      new URL("../fixtures/test-provider-plugin.js", import.meta.url),
    ),
  );
  await expect(page.getByText("Test Provider Plugin")).toBeVisible();

  await page.reload();
  await page.getByTestId("hamburger-button").click();
  await page.getByTestId("settings-button").click();

  await page.getByTestId("settings-main-model-button").click();
  await page
    .getByRole("button")
    .and(page.getByTitle("pluginmodel:::Test Provider", { exact: true }))
    .click();

  await page.getByTestId("settings-language-button").click();
  const translatorSelect = page
    .locator('select:has(option[value=""])')
    .filter({ has: page.locator('option[value="ko"]') })
    .first();
  await expect(translatorSelect).toBeVisible();
  await translatorSelect.selectOption("ko");
  await page.getByText("Auto Translation", { exact: true }).click();

  await page.getByTestId("settings-close-button").click();
  await page.locator("[data-char-id]").first().click();
  await expect(page.getByTestId("chat-input")).toBeVisible();

  await page.getByTestId("chat-input").fill("hello translator!");
  await page.getByTestId("chat-input").press("Shift+Enter");
  await page.getByRole("button", { name: "YES", exact: true }).click();

  await failedTranslate;
  await expect(
    page.getByText("[Test Provider] hello translator!"),
  ).toBeVisible();
  await expect(page.getByTestId("error-message")).toHaveCount(0);
});
