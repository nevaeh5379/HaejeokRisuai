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
