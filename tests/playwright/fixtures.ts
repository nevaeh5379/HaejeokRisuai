import { test as base, expect } from "@playwright/test";

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await page.getByTestId("setup-skip-button").click();
    await use(page);
  },
});

export { expect };
