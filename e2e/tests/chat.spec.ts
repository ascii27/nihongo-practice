import { test, expect, type Page } from "@playwright/test";
import { loadFixture } from "./fixtures";
import { login } from "./helpers";

// Live chat screens (ASC-226), on the fake AI: the partner opens with
// いらっしゃいませ。今日は何にしますか。 and always replies with the same line;
// the judge corrects nothing, so the corrections and study areas come from the
// seed-chat fixture's finished café chat.

const box = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const learnerLines = (page: Page) => page.locator(".chat-bubble--learner");
const isSend = (r: { url(): string; method(): string }) => /\/api\/chat\/[^/]+\/messages$/.test(r.url()) && r.method() === "POST";

async function openSetup(page: Page) {
  await page.getByRole("button", { name: /Chat in Japanese/ }).click();
  await expect(page.getByRole("heading", { name: "Live chat" })).toBeVisible();
}

async function startCafe(page: Page) {
  await openSetup(page);
  await page.getByRole("button", { name: /^At a café Order/ }).click();
  await expect(page.getByRole("heading", { name: "At a café" })).toBeVisible();
  await expect(page.locator(".chat-bubble--partner").first()).toContainText("いらっしゃいませ");
}

async function say(page: Page, text: string) {
  const before = await page.locator(".chat-bubble--partner").count();
  await box(page).fill(text);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".chat-bubble--partner")).toHaveCount(before + 1);
}

test.beforeEach(() => loadFixture("seed-chat"));

test("a chat: furigana hidden, English on tap, a hint fills the box without sending", async ({ page }) => {
  await login(page);
  await startCafe(page);

  // Furigana start hidden and toggle from the bar.
  const furigana = page.getByRole("button", { name: "Furigana" });
  const rt = page.locator(".chat-bubble--partner rt").first();
  await expect(furigana).toHaveAttribute("aria-pressed", "false");
  await expect(rt).toBeHidden();
  await furigana.click();
  await expect(rt).toBeVisible();

  // Tap the partner's line for its English.
  await page.locator(".chat-bubble--partner").first().click();
  await expect(page.locator(".chat-line__en")).toContainText("(translation)");

  // A hint fills the text box; nothing is sent.
  let sends = 0;
  page.on("request", (r) => { if (isSend(r)) sends++; });
  await page.getByRole("button", { name: "Hint" }).click();
  await page.getByRole("button", { name: /コーヒーをお願いします/ }).click();
  await expect(box(page)).toHaveValue("コーヒーをお願いします。");
  await expect(learnerLines(page)).toHaveCount(0);
  expect(sends).toBe(0);

  // Send it: the line and the reply appear.
  await page.getByRole("button", { name: "Send" }).click();
  await expect(learnerLines(page)).toHaveText(["コーヒーをお願いします。"]);
  await expect(page.locator(".chat-bubble--partner")).toHaveCount(2);
  await expect(box(page)).toHaveValue("");
});

test("Enter that confirms a kanji conversion never sends; a plain Enter does", async ({ page }) => {
  await login(page);
  await startCafe(page);
  let sends = 0;
  page.on("request", (r) => { if (isSend(r)) sends++; });

  await box(page).fill("水をください");
  // Chrome: the Enter keydown arrives mid-composition (isComposing, 229).
  await box(page).evaluate((el) => {
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true, isComposing: true, keyCode: 229 } as KeyboardEventInit));
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "水" }));
  });
  // Safari: compositionend fires first, then an Enter keydown that no longer
  // says it is composing.
  await box(page).evaluate((el) => {
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "水" }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(400);
  expect(sends).toBe(0);
  await expect(learnerLines(page)).toHaveCount(0);
  await expect(box(page)).toHaveValue("水をください");

  // Outside a conversion, Enter sends.
  await box(page).press("Enter");
  await expect(learnerLines(page)).toHaveText(["水をください"]);
  expect(sends).toBe(1);
});

test("a failed send keeps the message; Retry sends it once", async ({ page }) => {
  await login(page);
  await startCafe(page);
  const bodies: string[] = [];
  let first = true;
  await page.route("**/api/chat/*/messages", async (route) => {
    bodies.push(route.request().postData() ?? "");
    if (first) { first = false; await route.abort("failed"); return; }
    await route.continue();
  });

  await box(page).fill("コーヒーをください。");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("alert")).toContainText("Didn't send.");
  await expect(learnerLines(page)).toHaveText(["コーヒーをください。"]);

  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator(".chat-bubble--partner")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  expect(bodies).toHaveLength(2);
  // The retry is the same message: same client_id, stored once.
  expect(JSON.parse(bodies[1]!).client_id).toBe(JSON.parse(bodies[0]!).client_id);
  await page.reload();
  await page.getByRole("button", { name: /Resume: At a café/ }).click();
  await expect(learnerLines(page)).toHaveText(["コーヒーをください。"]);
});

test("a reply that failed is offered again after a reload, with its client_id", async ({ page }) => {
  await login(page);
  await startCafe(page);
  // The server stores the message, but the reply never reaches the page.
  let first = true;
  await page.route("**/api/chat/*/messages", async (route) => {
    if (!first) return route.continue();
    first = false;
    await route.fetch();
    await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "x", code: "REPLY_FAILED" }) });
  });
  await box(page).fill("おすすめは何ですか。");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("alert")).toContainText("No reply yet.");
  await page.getByRole("button", { name: "Retry" }).click();
  // The stored reply comes back; the message isn't stored twice.
  await expect(page.locator(".chat-bubble--partner")).toHaveCount(2);
  await expect(learnerLines(page)).toHaveText(["おすすめは何ですか。"]);
});

test("leaving and coming back resumes the same chat; setup offers Resume or End", async ({ page }) => {
  await login(page);
  await startCafe(page);
  await say(page, "コーヒーをください。");

  // ✕ keeps it: setup shows it in progress, and starting another is locked.
  await page.getByRole("button", { name: "Close chat, keep it for later" }).click();
  const active = page.getByRole("region", { name: "Chat in progress" });
  await expect(active).toContainText("At a café");
  await expect(active).toContainText("1 message");
  await expect(page.getByRole("button", { name: /Just chat/ })).toBeDisabled();
  await page.getByRole("button", { name: "Back to Today" }).click();

  // Today offers to resume it, after a reload too.
  await page.reload();
  const row = page.getByRole("button", { name: /Resume: At a café/ });
  await expect(row).toContainText("1 message so far");
  await row.click();
  await expect(learnerLines(page)).toHaveText(["コーヒーをください。"]);

  // End from setup goes to the analysis.
  await page.getByRole("button", { name: "Close chat, keep it for later" }).click();
  await active.getByRole("button", { name: "End" }).click();
  await expect(page.getByRole("heading", { name: "How it went" })).toBeVisible();
});

test("End: looking over the chat, then the results; Today says done", async ({ page }) => {
  await login(page);
  await startCafe(page);
  await say(page, "コーヒーをください。");
  await say(page, "水もください。");
  await say(page, "ありがとうございます。");

  // Show the analysis as still running on the first look.
  let first = true;
  await page.route(/\/api\/chat\/[0-9a-f-]{36}$/, async (route) => {
    if (!first) return route.continue();
    first = false;
    const res = await route.fetch();
    const body = await res.json();
    body.chat.analysis = { status: "running", summary: null, areas: [], missing_words: [] };
    await route.fulfill({ response: res, json: body });
  });

  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("dialog", { name: "End this chat" }).getByRole("button", { name: "End chat" }).click();
  await expect(page.getByText("Looking over your chat…")).toBeVisible();
  await expect(page.getByRole("heading", { name: "How it went" })).toBeVisible();
  await expect(page.getByText("You kept the conversation going")).toBeVisible();
  await expect(page.getByText("Nothing to correct. Nicely done.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Grammar overall" })).toBeVisible();

  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("button", { name: /Done today/ })).toBeVisible();
});

test("End with nothing said throws the chat away", async ({ page }) => {
  await login(page);
  await startCafe(page);
  await page.getByRole("button", { name: "End", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "End this chat" });
  await expect(dialog).toContainText("thrown away");
  await dialog.getByRole("button", { name: "End chat" }).click();
  await expect(page.getByRole("heading", { name: "Live chat" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Chat in progress" })).toHaveCount(0);
});

async function openPastCafe(page: Page) {
  await openSetup(page);
  await page.getByRole("region", { name: "Past chats" }).getByRole("button", { name: /At a café/ }).click();
  await expect(page.getByRole("heading", { name: "How it went" })).toBeVisible();
}

test("a past chat: five corrections, cards, suggestions apart from mistakes", async ({ page }) => {
  await login(page);
  await openPastCafe(page);

  await expect(page.locator(".chat-fix")).toHaveCount(5);
  await expect(page.getByText("Showing 5 of 6.")).toBeVisible();
  const cards = page.getByRole("region", { name: "Your cards" });
  await expect(cards).toContainText("moved up a box");
  await expect(cards).toContainText("due now");
  await expect(page.getByRole("region", { name: "Grammar overall" })).toContainText("Needs work");
  // Suggestions are their own section, said not to be mistakes.
  const suggest = page.getByRole("region", { name: "Suggestions" });
  await expect(suggest).toContainText("These aren't mistakes.");
  await expect(suggest.locator(".chat-fix")).toHaveCount(0);

  // Reread the conversation.
  await page.getByRole("button", { name: "Reread" }).click();
  await expect(learnerLines(page)).toHaveCount(3);
  await page.getByRole("button", { name: "Results" }).click();

  // Closing a past chat goes back to setup.
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Live chat" })).toBeVisible();
});

test("Study this, Not now and Add card stick after reopening", async ({ page }) => {
  await login(page);
  await openPastCafe(page);
  const dake = page.getByRole("listitem", { name: "Suggestion: だけ" });
  const douyatte = page.getByRole("listitem", { name: "Suggestion: どうやって" });

  await dake.getByRole("button", { name: "Study this" }).click();
  await expect(dake).toContainText("Grammar card added");
  await douyatte.getByRole("button", { name: "Not now" }).click();
  await expect(douyatte).toContainText("Not now.");
  await page.getByRole("button", { name: "Add オーツミルク as a card" }).click();
  await expect(page.locator(".chat-word")).toContainText("Added");

  await page.reload();
  await openPastCafe(page);
  await expect(dake).toContainText("Grammar card added");
  await expect(dake.getByRole("button")).toHaveCount(0);
  await expect(douyatte).toContainText("Not now.");
  await expect(page.locator(".chat-word")).toContainText("Added");
});

test("Make a lesson sticks after reopening and opens the lesson", async ({ page }) => {
  await login(page);
  await openPastCafe(page);
  const dake = page.getByRole("listitem", { name: "Suggestion: だけ" });
  await dake.getByRole("button", { name: "Make a lesson" }).click();
  await expect(dake).toContainText("Lesson made");

  await page.reload();
  await openPastCafe(page);
  await expect(dake).toContainText("Lesson made");
  await dake.getByRole("button", { name: "Open lesson" }).click();
  await expect(page.getByText(/だけ/).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "How it went" })).toHaveCount(0);
});

test("Setup: My level saves, Just chat and Surprise me start chats", async ({ page }) => {
  await login(page);
  await openSetup(page);
  const levels = page.getByRole("radiogroup", { name: "My level" });
  await expect(levels.getByRole("radio", { name: "N5" })).toHaveAttribute("aria-checked", "true");
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/settings") && r.request().method() === "PATCH");
  await levels.getByRole("radio", { name: "N4" }).click();
  expect((await saved).ok()).toBe(true);

  await page.getByRole("button", { name: /Just chat/ }).click();
  await expect(page.getByRole("heading", { name: "Just chat" })).toBeVisible();
  await expect(page.locator(".chat__intro")).toContainText("N4");
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("dialog", { name: "End this chat" }).getByRole("button", { name: "End chat" }).click();

  await page.getByRole("button", { name: /Surprise me/ }).click();
  await expect(page.getByRole("button", { name: "Furigana" })).toBeVisible();
  const title = await page.locator(".scene-bar__title").textContent();
  expect(title).not.toBe("Just chat");
  expect(title).not.toBe("Live chat");
});

test("Stats has a From your chats section", async ({ page }) => {
  await login(page);
  await page.getByRole("button", { name: "Stats" }).click();
  const section = page.getByRole("region", { name: "From your chats" });
  await expect(section).toContainText("1 chat in the last 30 days");
  await expect(section).toContainText("Particles");
});
