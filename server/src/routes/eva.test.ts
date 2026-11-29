import { describe, it, expect, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import { EvaChangesResponse } from "@nihongo/shared";
import { resetDb } from "../db/reset.js";
import { pool } from "../db/pool.js";
import { passcodeMiddleware } from "../middleware/passcode.js";
import { evaKeyMiddleware } from "../middleware/eva-key.js";

vi.mock("../services/hermes.js", () => ({
  emitReviewLogged: vi.fn(() => Promise.resolve()),
  emitMilestone: vi.fn(() => Promise.resolve()),
}));
import { evaRouter } from "./eva.js";
import { reviewsRouter } from "./reviews.js";

const PASSCODE = "test-passcode";
const KEY = "eva-test-key-0123456789abcdef";

// Same shape as index.ts: the Eva feed is mounted before the passcode gate.
function makeApp(key: string | undefined) {
  const app = express();
  app.use(express.json());
  app.use("/api/eva", evaKeyMiddleware(key), evaRouter);
  app.use("/api", passcodeMiddleware(PASSCODE));
  app.use("/api/reviews", reviewsRouter);
  return app;
}
const app = makeApp(KEY);

async function insertItem(target = "猫"): Promise<string> {
  const r = await pool.query(
    `INSERT INTO items (skill, prompt, answer, source, external_id)
     VALUES ('vocab', $1, $2, 'seed', $3) RETURNING id`,
    [
      JSON.stringify({ sentence_ruby: "x", target, sentence_english: "x" }),
      JSON.stringify({ meaning: "cat", reading: "ねこ" }),
      `e-${Math.random()}`,
    ],
  );
  return r.rows[0].id;
}

let tick = 0;
function grade(item_id: string, extra: Record<string, unknown> = {}) {
  // Distinct reviewed_at per call so (item_id, reviewed_at) never collides.
  const reviewed_at = new Date(Date.now() - 1000 + tick++).toISOString();
  return request(app).post("/api/reviews").set("X-Passcode", PASSCODE)
    .send({ item_id, result: "got_it", reviewed_at, ...extra }).expect(200);
}

// Every row written so far is treated as settled (older than the 60 s window).
async function settleAll(): Promise<void> {
  await pool.query(`UPDATE reviews SET recorded_at = now() - interval '2 minutes'`);
  await pool.query(`UPDATE eva_events SET recorded_at = now() - interval '2 minutes'`);
}

function changes(query: string, key: string | null = KEY) {
  const r = request(app).get(`/api/eva/changes${query}`);
  return key === null ? r : r.set("Authorization", `Bearer ${key}`);
}

beforeEach(() => resetDb());

describe("GET /api/eva/changes — the key", () => {
  it("503s when NIHONGO_EVA_API_KEY is unset, even with a key and the passcode", async () => {
    const closed = makeApp(undefined);
    const res = await request(closed).get("/api/eva/changes")
      .set("Authorization", `Bearer ${KEY}`).set("X-Passcode", PASSCODE);
    expect(res.status).toBe(503);
  });

  it("401s with a wrong key", async () => {
    expect((await changes("", "wrong-key-0123456789abcdefgh")).status).toBe(401);
    expect((await changes("", KEY + "x")).status).toBe(401);
  });

  it("401s with no Authorization header", async () => {
    expect((await changes("", null)).status).toBe(401);
  });

  it("401s when only the passcode is sent", async () => {
    const res = await request(app).get("/api/eva/changes").set("X-Passcode", PASSCODE);
    expect(res.status).toBe(401);
  });

  it("does not let the key into the passcode API", async () => {
    const res = await request(app).post("/api/reviews").set("Authorization", `Bearer ${KEY}`).send({});
    expect(res.status).toBe(401);
  });

  it("400s on a limit over 200", async () => {
    expect((await changes("?limit=201")).status).toBe(400);
  });
});

describe("GET /api/eva/changes — the feed", () => {
  it("is empty with next = after when nothing is new", async () => {
    const res = await changes("?after=42").expect(200);
    expect(res.body).toEqual({ items: [], next: 42, more: false });
  });

  it("serves a review_logged with today's Jester data shape", async () => {
    const id = await insertItem();
    await grade(id, { result: "missed" });
    await settleAll();
    const res = await changes("").expect(200);
    const body = EvaChangesResponse.parse(res.body);
    expect(body.items).toHaveLength(1);
    const [c] = body.items;
    expect(c!.kind).toBe("review_logged");
    expect(c!.data).toMatchObject({
      item_id: id, skill: "vocab", result: "missed", box_before: 0, box_after: 1,
      total_reviews: 1, total_missed: 1, suspended: false, session_id: null,
      front: "猫", meaning: "cat",
    });
    expect(c!.occurred_at).toBe((c!.data as { reviewed_at: string }).reviewed_at);
    expect(body.next).toBe(c!.seq);
    expect(body.more).toBe(false);
  });

  it("pages through with next and more", async () => {
    const id = await insertItem();
    for (let i = 0; i < 5; i++) await grade(id);
    await settleAll();

    const seen: number[] = [];
    let after = 0;
    const pages: boolean[] = [];
    for (;;) {
      const body = EvaChangesResponse.parse((await changes(`?after=${after}&limit=2`).expect(200)).body);
      seen.push(...body.items.map((c) => c.seq));
      pages.push(body.more);
      if (body.items.length === 0) expect(body.next).toBe(after);
      after = body.next;
      if (!body.more) break;
    }
    expect(pages).toEqual([true, true, false]);
    expect(seen).toHaveLength(5);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    // Totals snapshot each grade, not live state.
    const all = EvaChangesResponse.parse((await changes("").expect(200)).body);
    expect(all.items.map((c) => (c.data as { total_reviews: number }).total_reviews)).toEqual([1, 2, 3, 4, 5]);
    // Caught up: same cursor back, nothing more.
    expect((await changes(`?after=${after}`).expect(200)).body).toEqual({ items: [], next: after, more: false });
  });

  it("holds back rows recorded within the last 60 s", async () => {
    const id = await insertItem();
    await grade(id);
    await settleAll();
    await grade(id); // fresh: not yet settled
    const body = EvaChangesResponse.parse((await changes("").expect(200)).body);
    expect(body.items).toHaveLength(1);
    expect(body.more).toBe(false);
  });

  it("leaves drills out", async () => {
    const id = await insertItem();
    await grade(id, { mode: "drill" });
    await grade(id);
    await settleAll();
    const body = EvaChangesResponse.parse((await changes("").expect(200)).body);
    expect(body.items).toHaveLength(1);
  });

  it("serves a streak milestone in seq order with the reviews around it", async () => {
    const id = await insertItem();
    // Six earlier days of reviews: today's first grade makes the streak 7.
    for (let d = 1; d <= 6; d++) {
      await pool.query(
        `INSERT INTO reviews (item_id, reviewed_at, result, box_before, box_after, free_practice)
         VALUES ($1, now() - make_interval(days => $2), 'got_it', 1, 2, true)`, [id, d],
      );
    }
    await grade(id, { tz: "UTC" }); // first of today → milestone
    await grade(id, { tz: "UTC" }); // not first of today → no milestone
    await settleAll();

    const body = EvaChangesResponse.parse((await changes("").expect(200)).body);
    expect(body.items.map((c) => c.kind)).toEqual(["review_logged", "milestone", "review_logged"]);
    const seqs = body.items.map((c) => c.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    const m = body.items[1]!;
    expect(m.data).toMatchObject({ milestone_type: "streak", streak_days: 7, item_id: id });

    // Paging one at a time crosses the review→milestone boundary cleanly.
    const p1 = EvaChangesResponse.parse((await changes("?limit=1").expect(200)).body);
    const p2 = EvaChangesResponse.parse((await changes(`?after=${p1.next}&limit=1`).expect(200)).body);
    expect(p1.items[0]!.kind).toBe("review_logged");
    expect(p2.items[0]!.kind).toBe("milestone");
    expect(p2.more).toBe(true);
  });

  it("logs a milestone once even if detection runs again the same day", async () => {
    const id = await insertItem();
    for (let d = 1; d <= 6; d++) {
      await pool.query(
        `INSERT INTO reviews (item_id, reviewed_at, result, box_before, box_after)
         VALUES ($1, now() - make_interval(days => $2), 'got_it', 1, 2)`, [id, d],
      );
    }
    await grade(id, { tz: "UTC" });
    // Simulate the first-of-today gate re-firing (e.g. today's row deleted and re-graded).
    await pool.query(`DELETE FROM reviews WHERE reviewed_at > now() - interval '1 hour'`);
    await grade(id, { tz: "UTC" });
    const r = await pool.query(`SELECT count(*)::int AS c FROM eva_events`);
    expect(r.rows[0].c).toBe(1);
  });

  it("a bad tz never costs the grade", async () => {
    const id = await insertItem();
    await grade(id, { tz: "Not/AZone" });
    const r = await pool.query(`SELECT count(*)::int AS c FROM reviews`);
    expect(r.rows[0].c).toBe(1);
  });
});
