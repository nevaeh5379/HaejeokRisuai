import { expect, type Page } from "@playwright/test";

export async function createScratchBot(page: Page) {
  await page.getByTestId("char-create-button").click();
  await page.getByRole("button", { name: "Create from Scratch" }).click();
  await expect(page.getByTestId("chat-input")).toBeVisible();
}
