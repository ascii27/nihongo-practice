import { describe, it, expect, beforeEach } from "vitest";
import { pool } from "../db/pool.js";
import { resetDb } from "../db/reset.js";
import { computeStreak, detectStreakMilestone, isStreakThreshold, longestStreak } from "./streak.js";

async function insertItem(): Promise<string> {
  const r = await pool.query(
    `INSERT INTO items (skill, prompt, answer, source, external_id)
     VALUES ('vocab', '{}', '{}', 'seed', $1) RETURNING id`,
    [`e-${Math.random()}`],
  );
  return r.rows[0].id;
}

// Seed one review `daysAgo` days back (minus `secsAgo` seconds so same-day
// reviews get distinct timestamps).
async function seedReview(itemId: string, daysAgo: number, secsAgo = 0): Promise<void> {
  await pool.query(
    `INSERT INTO reviews (item_id, reviewed_at, result, box_before, box_after)
     VALUES ($1, now() - make_interval(days => $2::int, secs => $3::int), 'got_it', 0, 1)`,
    [itemId, daysAgo, secsAgo],
  );
}

// A live chat with `learnerMessages` learner turns (each followed by a partner
// reply). `endedDaysAgo` null leaves it active; otherwise it ended that many
// days back. It started a day before it ended, so the end day is what counts.
async function seedChat(learnerMessages: number, endedDaysAgo: number | null): Promise<string> {
  const r = await pool.query(
    `INSERT INTO chats (scenario, jlpt_level, status, started_at, ended_at)
     VALUES ('cafe', 'N5', $1,
             now() - make_interval(days => coalesce($2::int, 0) + 1),
             CASE WHEN $2::int IS NULL THEN NULL ELSE now() - make_interval(days => $2::int) END)
     RETURNING id`,
    [endedDaysAgo === null ? "active" : "ended", endedDaysAgo],
  );
  const chatId: string = r.rows[0].id;
  for (let i = 0; i < learnerMessages; i++) {
    await pool.query(
      `INSERT INTO chat_messages (chat_id, position, role, text)
       VALUES ($1, $2, 'learner', 'こんにちは'), ($1, $2 + 1, 'partner', 'いらっしゃいませ')`,
      [chatId, i * 2],
    );
  }
  return chatId;
}

async function seedChatReview(itemId: string, chatId: string, daysAgo: number, secsAgo = 0): Promise<void> {
  await pool.query(
    `INSERT INTO reviews (item_id, reviewed_at, result, box_before, box_after, chat_id)
     VALUES ($1, now() - make_interval(days => $2::int, secs => $3::int), 'got_it', 1, 1, $4)`,
    [itemId, daysAgo, secsAgo, chatId],
  );
}

beforeEach(() => resetDb());

describe("isStreakThreshold", () => {
  it("recognizes only 7 / 14 / 30", () => {
    expect(isStreakThreshold(7)).toBe(true);
    expect(isStreakThreshold(14)).toBe(true);
    expect(isStreakThreshold(30)).toBe(true);
    expect(isStreakThreshold(6)).toBe(false);
    expect(isStreakThreshold(8)).toBe(false);
    expect(isStreakThreshold(0)).toBe(false);
  });
});

describe("detectStreakMilestone", () => {
  it("returns the threshold on the first review of a milestone day", async () => {
    const id = await insertItem();
    for (let k = 0; k < 7; k++) await seedReview(id, k); // today + 6 prior days
    expect(await detectStreakMilestone("UTC")).toBe(7);
  });

  it("returns null on a later same-day review (not the first)", async () => {
    const id = await insertItem();
    for (let k = 0; k < 7; k++) await seedReview(id, k);
    await seedReview(id, 0, 30); // a second review today
    expect(await detectStreakMilestone("UTC")).toBeNull();
  });

  it("returns null when the streak is below a threshold", async () => {
    const id = await insertItem();
    for (let k = 0; k < 5; k++) await seedReview(id, k); // 5-day streak
    expect(await detectStreakMilestone("UTC")).toBeNull();
  });

  it("returns null when there are no reviews", async () => {
    expect(await detectStreakMilestone("UTC")).toBeNull();
  });
});

describe("live chats and the streak", () => {
  it("a finished chat with 3 learner messages counts on the day it ended", async () => {
    await seedChat(3, 0);
    expect(await computeStreak("UTC")).toBe(1);
  });

  it("a finished chat with only 2 learner messages doesn't count", async () => {
    await seedChat(2, 0);
    expect(await computeStreak("UTC")).toBe(0);
  });

  it("partner replies don't count toward the 3", async () => {
    const chatId = await seedChat(2, 0);
    await pool.query(
      `INSERT INTO chat_messages (chat_id, position, role, text) VALUES ($1, 10, 'partner', 'はい'), ($1, 11, 'partner', 'どうぞ')`,
      [chatId],
    );
    expect(await computeStreak("UTC")).toBe(0);
  });

  it("an active chat doesn't count, however long", async () => {
    await seedChat(5, null);
    expect(await computeStreak("UTC")).toBe(0);
  });

  it("counts the end day, not the start day", async () => {
    // Ended yesterday, started the day before: a 1-day streak, broken by today
    // having nothing — so 0 today, and the longest run is 1, not 2.
    await seedChat(3, 1);
    expect(await computeStreak("UTC")).toBe(0);
    expect(await longestStreak("UTC")).toBe(1);
  });

  it("chains with review days and scene days", async () => {
    const id = await insertItem();
    await seedReview(id, 2);
    await seedChat(4, 1);
    await seedReview(id, 0);
    expect(await computeStreak("UTC")).toBe(3);
  });

  it("review rows a chat logged don't count toward the streak", async () => {
    const id = await insertItem();
    const chatId = await seedChat(1, 0);   // too short to count itself
    await seedChatReview(id, chatId, 0);
    expect(await computeStreak("UTC")).toBe(0);
    expect(await longestStreak("UTC")).toBe(0);
  });

  it("a chat review earlier today doesn't block the day's first real review from firing a milestone", async () => {
    const id = await insertItem();
    for (let k = 1; k < 7; k++) await seedReview(id, k);  // 6 prior days
    const chatId = await seedChat(1, 0);
    await seedChatReview(id, chatId, 0, 60);              // a chat review, a minute ago
    await seedReview(id, 0);                              // the first real review today
    expect(await detectStreakMilestone("UTC")).toBe(7);
  });

  it("the database allows only one active chat", async () => {
    await seedChat(0, null);
    await expect(seedChat(0, null)).rejects.toThrow(/chats_one_active_idx/);
    await seedChat(0, 0); // ended chats are unlimited
    await seedChat(0, 0);
  });
});
