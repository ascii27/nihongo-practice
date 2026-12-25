import { test, expect, type Page } from "@playwright/test";
import { loadFixture } from "./fixtures";
import { login } from "./helpers";

// Settings → My level (ASC-223): the JLPT level a live chat keeps to.
test.beforeEach(() => {
  loadFixture("seed-test-empty");
});

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
}

test("My level saves, survives a reload, and leaves the daily target alone", async ({ page }) => {
  await login(page);
  await openSettings(page);

  const levels = page.getByRole("radiogroup", { name: /My level/ });
  await expect(levels.getByRole("radio", { name: "N5" })).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Increase daily review target" }).click();
  await expect(page.locator(".settings__stepper-value")).toHaveText("40");

  const saved = page.waitForResponse((r) => r.url().endsWith("/api/settings") && r.request().method() === "PATCH");
  await levels.getByRole("radio", { name: "N3" }).click();
  expect((await saved).ok()).toBe(true);
  await expect(levels.getByRole("radio", { name: "N3" })).toHaveAttribute("aria-checked", "true");

  await page.reload();
  await openSettings(page);
  await expect(page.getByRole("radiogroup", { name: /My level/ }).getByRole("radio", { name: "N3" }))
    .toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".settings__stepper-value")).toHaveText("40");
});
