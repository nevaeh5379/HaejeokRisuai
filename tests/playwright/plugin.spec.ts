import { expect, test } from "./fixtures.ts";
import { createScratchBot } from "./helpers/character.ts";
import { fileURLToPath } from "node:url";
test("프로바이더 기능 작동 여부", async ({ page }) => {
  await createScratchBot(page);

  await page.getByTestId("hamburger-button").click();
  await page.getByTestId("settings-button").click();
  await page.getByTestId("settings-plugin-button").click();

  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByTestId("settings-plugin-import-button").click();
  (await chooserPromise).setFiles(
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

  await page.getByTestId("settings-close-button").click();

  await page.locator("[data-char-id]").first().click();
  await expect(page.getByTestId("chat-input")).toBeVisible();

  await page.getByTestId("chat-input").fill("hello world!");
  await page.getByTestId("chat-input").press("Shift+Enter");
  await page.getByRole("button", { name: "YES", exact: true }).click();
  await expect(page.getByText("[Test Provider] hello world!")).toBeVisible();
});
