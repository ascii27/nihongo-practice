// Live chat (ASC-226) at iPhone 17 size, Home-Screen insets emulated: every
// chat screen fits, including a conversation 30 messages long, and the text
// box stays above the on-screen keyboard.
import type { Page } from "@playwright/test";
import { test, expect, seed, login, expectFits, IPHONE_17 } from "./support";

const close = (page: Page) => page.getByRole("button", { name: "Close chat, keep it for later" });
const box = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const send = (page: Page) => page.getByRole("button", { name: "Send" });
const hint = (page: Page) => page.getByRole("button", { name: "Hint" });

// Chromium has no on-screen keyboard. Stand in for the visual viewport the
// way iOS reports it: the layout viewport keeps its height while the visual
// viewport shrinks by the keyboard's.
async function fakeKeyboard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const vv = new EventTarget() as EventTarget & { height: number; width: number; offsetTop: number; offsetLeft: number; scale: number };
    vv.height = window.innerHeight; vv.width = window.innerWidth; vv.offsetTop = 0; vv.offsetLeft = 0; vv.scale = 1;
    Object.defineProperty(window, "visualViewport", { configurable: true, get: () => vv });
    (window as unknown as { setKeyboard: (h: number) => void }).setKeyboard = (h: number) => {
      vv.height = window.innerHeight - h;
      vv.dispatchEvent(new Event("resize"));
    };
  });
}

test.describe("J6 live chat", () => {
  test.beforeEach(() => seed("seed-chat-long"));

  test("Today's chat row, setup, and a 30-message chat fit; the text box clears the keyboard", async ({ page }) => {
    await fakeKeyboard(page);
    await login(page);

    const row = page.getByRole("button", { name: /Resume: Just chat/ });
    // Clear of the tab bar, which floats over the bottom of Today.
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expectFits(page, "Today, chat row", [row]);
    await row.click();

    // 30 messages: the newest line, the way out and the composer all show.
    await expect(page.locator(".chat-line")).toHaveCount(30);
    const last = page.locator(".chat-line").last();
    await expectFits(page, "chat, 30 messages", [close(page), page.getByRole("button", { name: "Furigana" }), hint(page), box(page), send(page), last]);

    // The hint panel pushes the lines up, not the composer off.
    await hint(page).click();
    const option = page.locator(".chat-hint__option").last();
    await expect(option).toBeVisible();
    await expectFits(page, "chat, hint open", [close(page), page.locator(".chat-hint__option").first(), option, box(page), send(page)]);
    await option.click();

    // Keyboard up (336pt, an iPhone's Japanese keyboard with its bar): the
    // screen is pinned to what's left, with the bar on top and the box on the
    // keyboard's edge.
    await box(page).focus();
    await page.evaluate(() => (window as unknown as { setKeyboard: (h: number) => void }).setKeyboard(336));
    const visible = IPHONE_17.height - 336;
    await expect.poll(async () => (await page.locator(".chat").boundingBox())!.height).toBeCloseTo(visible, 0);
    for (const c of [box(page), send(page), close(page)]) {
      const b = (await c.boundingBox())!;
      expect(b.y, "below the top").toBeGreaterThanOrEqual(0);
      expect(b.y + b.height, "above the keyboard").toBeLessThanOrEqual(visible);
    }
    await expect(page.locator(".chat-line").last()).toBeInViewport();
    await page.evaluate(() => (window as unknown as { setKeyboard: (h: number) => void }).setKeyboard(0));

    // The setup screen, with the chat in progress, and down to the past chats.
    await close(page).click();
    const resume = page.getByRole("region", { name: "Chat in progress" }).getByRole("button", { name: "Resume" });
    await expectFits(page, "setup, chat in progress", [page.getByRole("button", { name: "Back to Today" }), resume]);
    const past = page.getByRole("region", { name: "Past chats" }).getByRole("button").first();
    await past.scrollIntoViewIfNeeded();
    await expectFits(page, "setup, past chats", [past]);
  });

  test("the analysis of a past chat fits, results and reread", async ({ page }) => {
    await login(page);
    await page.getByRole("button", { name: /Resume: Just chat/ }).click();
    await close(page).click();
    await page.getByRole("region", { name: "Past chats" }).getByRole("button").first().click();

    const done = page.getByRole("button", { name: "Done" });
    await expectFits(page, "analysis, top", [page.getByRole("heading", { name: "How it went" }), done]);
    const notNow = page.getByRole("button", { name: "Not now" }).last();
    await notNow.scrollIntoViewIfNeeded();
    await expectFits(page, "analysis, suggestions", [notNow, page.getByRole("button", { name: /Add .* as a card/ }), done]);
    await page.getByRole("button", { name: "Reread" }).click();
    await expectFits(page, "analysis, reread", [page.locator(".chat-line").last(), done]);
  });
});

// The everyday loop, start to finish on the fake AI: Today → a scene → a few
// lines → End → the analysis → Today says done.
test.describe("J7 daily chat", () => {
  test.beforeEach(() => seed("seed-chat"));

  test("Today → a scene → three lines → End → How it went → done today", async ({ page }) => {
    await login(page);
    const row = page.getByRole("button", { name: /Chat in Japanese/ });
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expectFits(page, "Today, chat row", [row]);
    await row.click();

    const cafe = page.getByRole("button", { name: /^At a café Order/ });
    await expect(page.getByRole("heading", { name: "Live chat" })).toBeVisible();
    await expectFits(page, "setup", [page.getByRole("button", { name: "Back to Today" }), cafe]);
    await cafe.click();

    const partner = page.locator(".chat-bubble--partner");
    await expect(partner.first()).toContainText("いらっしゃいませ");
    const end = page.getByRole("button", { name: "End", exact: true });
    await expectFits(page, "chat, opening line", [close(page), end, hint(page), box(page), send(page), partner.first()]);

    for (const [i, line] of ["コーヒーをください。", "水もください。", "ありがとうございます。"].entries()) {
      await box(page).fill(line);
      await send(page).click();
      await expect(partner).toHaveCount(i + 2);
    }
    await expectFits(page, "chat, three lines in", [close(page), end, box(page), send(page), partner.last()]);

    await end.click();
    const dialog = page.getByRole("dialog", { name: "End this chat" });
    const confirm = dialog.getByRole("button", { name: "End chat" });
    await expectFits(page, "end dialog", [confirm]);
    await confirm.click();

    const done = page.getByRole("button", { name: "Done" });
    await expect(page.getByRole("heading", { name: "How it went" })).toBeVisible();
    await expectFits(page, "analysis", [page.getByRole("heading", { name: "How it went" }), done]);
    await done.click();

    const doneToday = page.getByRole("button", { name: /Done today/ });
    await doneToday.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expectFits(page, "Today, chat done", [doneToday]);
  });
});
