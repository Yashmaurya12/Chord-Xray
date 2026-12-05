import { expect, test } from "@playwright/test";

test("demo lets the player choose a guitar tuning and hand position", async ({ page }) => {
  await page.goto("/studio/demo");

  const tuning = page.getByLabel("Guitar tuning");
  const position = page.getByLabel("Hand position");
  await expect(tuning).toBeVisible();
  await expect(position).toBeVisible();

  await tuning.selectOption("drop_d");
  await expect(tuning).toHaveValue("drop_d");
  await position.selectOption("5");
  await expect(position).toHaveValue("5");
});
