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
