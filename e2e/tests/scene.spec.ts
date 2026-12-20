import { test, expect, type Page } from "@playwright/test";
import { loadFixture } from "./fixtures";
import { login } from "./helpers";

// Daily Scene (ASC-172), on the fake AI: the canned scene is built around the
// words the server picked, so every word is in the text.

// The scene's primary action must be reachable without scrolling.
async function expectPrimaryInView(page: Page, name: RegExp) {
  await expect(page.getByRole("button", { name })).toBeInViewport({ ratio: 1 });
}

test("a day's scene: read, answer, fill in, finish, and it stays done", async ({ page }) => {
  loadFixture("seed-scene");
  await login(page);

  // The row sits under the practice hero; it says "preparing" until the
  // scene is written, then offers it.
  const row = page.getByRole("button", { name: /Today's scene/ });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row).toContainText("5 words · about");
  await row.click();

  // Step 1, Read.
  await expect(page.getByText("Step 1 · Read")).toBeVisible();
  await expect(page.getByRole("list", { name: "Step 1 of 2" })).toBeVisible();
  await expectPrimaryInView(page, /Questions →/);
  // Furigana start hidden (ASC-184) and toggle from the top bar.
  const furigana = page.getByRole("button", { name: "Furigana" });
  const rt = page.locator(".scene-line__jp rt").first();
  await expect(furigana).toHaveAttribute("aria-pressed", "false");
  await expect(rt).toBeHidden();
  await furigana.click();
  await expect(furigana).toHaveAttribute("aria-pressed", "true");
  await expect(rt).toBeVisible();
  await furigana.click();
  await expect(rt).toBeHidden();
  // Tap a word for its gloss.
  const word = page.locator(".scene__word.is-target").first();
  await word.click();
  await expect(page.locator(".scene__gloss")).toBeVisible();
  // English toggles under each line.
  await expect(page.locator(".scene-line__en")).toHaveCount(0);
  await page.getByRole("button", { name: "Show English" }).click();
  await expect(page.locator(".scene-line__en").first()).toBeVisible();

  // Two comprehension questions.
  await page.getByRole("button", { name: "Questions →" }).click();
  await expect(page.getByText("Question 1 of 2")).toBeVisible();
  await page.locator(".mc-option").first().click();
  await expectPrimaryInView(page, /Next question/);
  await page.getByRole("button", { name: /Next question/ }).click();
  await expect(page.getByText("Question 2 of 2")).toBeVisible();
  await page.locator(".mc-option").first().click();
  await page.getByRole("button", { name: /On to Fill in/ }).click();

  // Step 2, Fill in: 3–4 blanks, 3 choices each.
  await expect(page.getByText("Step 2 · Fill in")).toBeVisible();
  await expect(page.getByRole("list", { name: "Step 2 of 2" })).toBeVisible();
  const blanks = await page.locator(".scene__blank").count();
  expect(blanks).toBeGreaterThanOrEqual(3);
  expect(blanks).toBeLessThanOrEqual(4);
  for (let i = 0; i < blanks; i++) {
    await expect(page.getByText(`Blank ${i + 1} of ${blanks}`)).toBeVisible();
    await expect(page.locator(".scene__foot .mc-option")).toHaveCount(3);
    await page.locator(".scene__foot .mc-option").first().click();
    const next = i + 1 < blanks ? /Next blank/ : /Finish/;
    await expectPrimaryInView(page, next);
    await page.getByRole("button", { name: next }).click();
  }

  // Finish: the words and how each went, links into the Library, no go-again.
  await expect(page.getByRole("heading", { name: "Done, see you tomorrow" })).toBeVisible();
  await expect(page.getByText(new RegExp(`of ${blanks} blanks right`))).toBeVisible();
  const words = page.getByRole("list", { name: "Words in this scene" }).getByRole("button");
  await expect(words).toHaveCount(5);
  await expect(page.getByRole("button", { name: /again|another|different/i }).filter({ hasNotText: "Read the scene again" })).toHaveCount(0);
  await words.first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/");

  // Back on Today: the row is done, with the score, and the streak counts it.
  const done = page.getByRole("button", { name: /Today's scene/ });
  await expect(done).toContainText("Done");
  await expect(done).toContainText(`/${blanks}`);
  await expect(page.locator(".today__streak-num")).toHaveText("1");

  // Reopening shows it read-only: straight to the finish screen.
  await done.click();
  await expect(page.getByRole("heading", { name: "Done, see you tomorrow" })).toBeVisible();
  await expect(page.getByText("Step 1 · Read")).toHaveCount(0);
  await page.getByRole("button", { name: "Read the scene again" }).click();
  await expect(page.getByRole("button", { name: "Questions →" })).toHaveCount(0);
  await page.getByRole("button", { name: "Back to results" }).click();
  await page.getByRole("button", { name: "Back to Today" }).click();
  await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();
});

test("too few drilled words: the row says so and offers no scene", async ({ page }) => {
  loadFixture("seed-scene-few");
  await login(page);
  const row = page.getByRole("group", { name: "Today's scene" });
  await expect(row).toContainText("Not enough practiced words yet, keep drilling");
  await expect(row).toContainText("3 of 4 words ready");
  await expect(page.getByRole("button", { name: /Today's scene/ })).toHaveCount(0);
});
