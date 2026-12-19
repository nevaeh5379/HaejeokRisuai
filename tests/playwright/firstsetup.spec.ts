import { test, expect } from "@playwright/test";

test("봇 생성 후 사이드바에 봇 목록 갱신되는지 테스트", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await page.getByTestId("setup-skip-button").click();
  await page.getByTestId("char-create-button").click();

  const sideBarBotIcons = page.locator("[data-char-id]");
  const beforeCount = await sideBarBotIcons.count();
  await page.getByRole("button", { name: "Create from Scratch" }).click();
  await expect(page.getByTestId("chat-input")).toBeVisible();
  await expect(sideBarBotIcons).toHaveCount(beforeCount + 1);
});

test("Character 탭에서 각 항목별로 정상 작동하는지 테스트", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await page.getByTestId("setup-skip-button").click();
  await page.getByTestId("char-create-button").click();
  await page.getByRole("button", { name: "Create from Scratch" }).click();
  await expect(page.getByTestId("chat-input")).toBeVisible();
  await page.getByTestId("sidebar-character-menu-button").click();

  const errorHeading = page.getByRole("heading", {
    name: "Error",
    exact: true,
  });
  const assertNoErrorModal = async () => {
    if ((await errorHeading.count()) > 0) {
      const message = await page
        .getByTestId("error-message")
        .first()
        .textContent();
      throw new Error(message?.trim() ?? "(no message)");
    }
  };

  const tabs = [
    "sidebar-smile-icon",
    "sidebar-book-icon",
    "sidebar-volume2-icon",
    "sidebar-braces-icon",
    "sidebar-activity-icon",
    "sidebar-share2-icon",
  ];

  for (const id of tabs) {
    try {
      await page.getByTestId(id).click({ timeout: 5_000 });
    } catch (error) {
      await assertNoErrorModal();
      throw error;
    }
    await assertNoErrorModal();
  }
});
