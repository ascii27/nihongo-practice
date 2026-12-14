import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { makeTestApp } from "../test-helpers/app.js";
import { resetDb } from "../db/reset.js";
import { pool } from "../db/pool.js";
import { sceneRouter } from "./scene.js";
import { settleSceneGenerations } from "../services/scene.js";
import { computeStreak, ymdInTz } from "../services/streak.js";

const PASSCODE = "test-passcode";
const TZ = "Asia/Tokyo";
const app = makeTestApp(PASSCODE, (a) => a.use("/api/scene", sceneRouter));

const WORDS: Array<[string, string, string]> = [
  ["猫", "ねこ", "cat"], ["本", "ほん", "book"], ["水", "みず", "water"],
  ["走る", "はしる", "to run"], ["高い", "たかい", "expensive"], ["電車", "でんしゃ", "train"],
];

// A vocab card at `box`, with review history.
async function card(word: string, reading: string, meaning: string, box: number, opts: { suspended?: boolean; reviews?: number } = {}): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO items (skill, prompt, answer, source, external_id)
     VALUES ('vocab', $1, $2, 'seed', $3) RETURNING id`,
    [JSON.stringify({ sentence_ruby: word, target: word, sentence_english: meaning }),
     JSON.stringify({ meaning, reading }), `scene-${word}-${Math.random()}`],
  );
  const id = r.rows[0]!.id;
  await pool.query(
    `INSERT INTO review_state (item_id, box, next_review_at, last_reviewed_at, total_reviews, suspended)
     VALUES ($1, $2, now() + interval '3 days', now() - interval '4 days', $3, $4)`,
    [id, box, opts.reviews ?? 4, opts.suspended ?? false],
  );
  return id;
}

async function seedEligible(n = 6): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, [w, r, m]] of WORDS.slice(0, n).entries()) ids.push(await card(w, r, m, i < 4 ? 3 + (i % 2) : 5));
  return ids;
}

async function today() {
  const res = await request(app).get(`/api/scene/today?tz=${encodeURIComponent(TZ)}`).set("X-Passcode", PASSCODE);
  expect(res.status).toBe(200);
  return res.body;
}

async function readyScene() {
  const first = await today();
  expect(first.state).toBe("preparing");
  await settleSceneGenerations();
  const second = await today();
  expect(second.state).toBe("ready");
  return second.scene;
}

async function snapshotSrs() {
  const rs = await pool.query(`SELECT * FROM review_state ORDER BY item_id`);
  const rv = await pool.query(`SELECT * FROM reviews ORDER BY id`);
  return { rs: rs.rows, rv: rv.rows };
}

function attempt(id: string, body: unknown) {
  return request(app).post(`/api/scene/${id}/attempt`).set("X-Passcode", PASSCODE).send(body);
}

const prevFake = process.env.NIHONGO_FAKE_AI;
beforeEach(async () => {
  process.env.NIHONGO_FAKE_AI = "1";
  await resetDb();
});
afterEach(async () => {
  await settleSceneGenerations();
  if (prevFake === undefined) delete process.env.NIHONGO_FAKE_AI; else process.env.NIHONGO_FAKE_AI = prevFake;
});

describe("GET /api/scene/today", () => {
  it("reports not enough words under 4 eligible, without creating a scene or calling the model", async () => {
    // 3 eligible, plus ones that must not count: box 2, suspended, never reviewed.
    await card("猫", "ねこ", "cat", 3);
    await card("本", "ほん", "book", 4);
    await card("水", "みず", "water", 5);
    await card("犬", "いぬ", "dog", 2);
    await card("鳥", "とり", "bird", 4, { suspended: true });
    await card("魚", "さかな", "fish", 3, { reviews: 0 });
    // Without fake AI, any model call would fail loudly (no API key).
    delete process.env.NIHONGO_FAKE_AI;
    const body = await today();
    expect(body).toEqual({ state: "not_enough", eligible_count: 3, needed: 4 });
    const n = await pool.query(`SELECT count(*)::int AS c FROM scenes`);
    expect(n.rows[0].c).toBe(0);
  });

  it("generates a 5-word scene once per local day, and every word appears in the text", async () => {
    await seedEligible();
    const scene = await readyScene();
    expect(scene.local_date).toBe(ymdInTz(new Date(), TZ));
    expect(scene.content.targets).toHaveLength(5);
    expect(scene.progress.step).toBe("not_started");
    const text = scene.content.lines
      .map((l: { segments: Array<{ ruby: string }> }) => l.segments.map((s) => s.ruby).join(""))
      .join("")
      .replace(/<rt>.*?<\/rt>/g, "")
      .replace(/<[^>]+>/g, "");
    for (const t of scene.content.targets) expect(text).toContain(t.surface);
    expect(scene.content.blanks.length).toBeGreaterThanOrEqual(3);
    expect(scene.content.questions).toHaveLength(2);

    // Cached: the next request is the same scene, no new row.
    const again = await today();
    expect(again.scene.id).toBe(scene.id);
    const n = await pool.query(`SELECT count(*)::int AS c FROM scenes`);
    expect(n.rows[0].c).toBe(1);
  });

  it("records a failed generation without caching content, and Retry regenerates", async () => {
    await seedEligible();
    const first = await today();
    await settleSceneGenerations();
    // Simulate a generation that failed validation twice.
    await pool.query(`UPDATE scenes SET status = 'failed', error = 'scene is missing target words: 猫', content = NULL`);
    const failed = await today();
    expect(failed).toEqual({ state: "error", scene_id: first.scene_id, error: "scene is missing target words: 猫" });

    const retry = await request(app).post(`/api/scene/${first.scene_id}/retry`).set("X-Passcode", PASSCODE);
    expect(retry.status).toBe(200);
    await settleSceneGenerations();
    expect((await today()).state).toBe("ready");

    // Retrying a scene that isn't failed is refused.
    const again = await request(app).post(`/api/scene/${first.scene_id}/retry`).set("X-Passcode", PASSCODE);
    expect(again.status).toBe(409);
  });

  it("stores no content when the model call fails", async () => {
    await seedEligible();
    // A real (non-fake) call to an unreachable model fails; nothing is cached.
    delete process.env.NIHONGO_FAKE_AI;
    const prevKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "invalid";
    process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
    try {
      const first = await today();
      expect(first.state).toBe("preparing");
      await settleSceneGenerations();
      const r = await pool.query(`SELECT status, content FROM scenes`);
      expect(r.rows[0]).toMatchObject({ status: "failed", content: null });
      expect((await today()).state).toBe("error");
    } finally {
      delete process.env.ANTHROPIC_BASE_URL;
      if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevKey;
    }
  });

  it("shows a scene stuck generating past the timeout as an error", async () => {
    await seedEligible();
    await today();
    await settleSceneGenerations();
    await pool.query(`UPDATE scenes SET status = 'generating', content = NULL, requested_at = now() - interval '10 minutes'`);
    expect((await today()).state).toBe("error");
  });
});

describe("POST /api/scene/:id/attempt", () => {
  it("walks Read then Fill, logs word results, never touches review state, and counts toward the streak", async () => {
    await seedEligible();
    const scene = await readyScene();
    const before = await snapshotSrs();
    expect(await computeStreak(TZ)).toBe(0);

    const read = await attempt(scene.id, {
      step: "read",
      comprehension: scene.content.questions.map((q: { answer_index: number }, i: number) => ({ question_index: i, chosen_index: q.answer_index })),
      looked_up: [scene.content.targets[0].item_id],
    });
    expect(read.status).toBe(200);
    expect(read.body.progress.step).toBe("read");
    expect(read.body.progress.comprehension.every((c: { correct: boolean }) => c.correct)).toBe(true);
    expect((await today()).scene.progress.step).toBe("read");

    // Get the first blank wrong and the rest right.
    const answers = scene.content.blanks.map((b: { answer_index: number }, i: number) => ({
      blank_index: i, chosen_index: i === 0 ? (b.answer_index + 1) % 3 : b.answer_index,
    }));
    const fill = await attempt(scene.id, { step: "fill", answers });
    expect(fill.status).toBe(200);
    const p = fill.body.progress;
    expect(p.step).toBe("done");
    expect(p.score).toEqual({ correct: scene.content.blanks.length - 1, total: scene.content.blanks.length });
    expect(p.word_results).toHaveLength(5);
    const wrong = p.word_results.find((w: { item_id: string }) => w.item_id === scene.content.blanks[0].item_id);
    expect(wrong).toMatchObject({ step: "fill", correct: false });
    const unblanked = p.word_results.filter((w: { step: string }) => w.step === "read");
    expect(unblanked.every((w: { correct: null }) => w.correct === null)).toBe(true);
    expect(p.word_results.find((w: { item_id: string }) => w.item_id === scene.content.targets[0].item_id).looked_up).toBe(true);

    // The logged row in scene_attempts.
    const logged = await pool.query(`SELECT step, completed_at, word_results FROM scene_attempts WHERE scene_id = $1`, [scene.id]);
    expect(logged.rows[0].step).toBe("fill");
    expect(logged.rows[0].completed_at).not.toBeNull();

    // Review state is identical: no box, due date or review row changed.
    expect(await snapshotSrs()).toEqual(before);

    // A completed scene extends the streak, with no review logged today.
    expect(await computeStreak(TZ)).toBe(1);

    // Done is read-only: it can't be redone.
    const redo = await attempt(scene.id, { step: "fill", answers });
    expect(redo.status).toBe(409);
    expect(redo.body.code).toBe("SCENE_DONE");
    expect((await today()).scene.progress).toMatchObject({ step: "done", score: p.score });
  });

  it("rejects a bad body and an unknown scene", async () => {
    expect((await attempt("not-a-uuid", { step: "read", comprehension: [] })).status).toBe(404);
    expect((await attempt("00000000-0000-4000-8000-000000000000", { step: "read", comprehension: [] })).status).toBe(404);
    await seedEligible();
    const scene = await readyScene();
    expect((await attempt(scene.id, { step: "write" })).status).toBe(400);
  });
});

describe("word selection against the database", () => {
  it("puts Coto Academy words first and skips words from the last 7 days", async () => {
    const coto = await pool.query<{ id: string }>(`INSERT INTO tags (name) VALUES ('Coto Academy') RETURNING id`);
    const tagged: string[] = [];
    for (const w of ["一", "二", "三"]) {
      const id = await card(w, "", "n", 3);
      tagged.push(id);
      await pool.query(`INSERT INTO item_tags (tag_id, item_id) VALUES ($1, $2)`, [coto.rows[0]!.id, id]);
    }
    const recent: string[] = [];
    for (const w of ["四", "五", "六"]) recent.push(await card(w, "", "n", 4));
    for (const w of ["七", "八", "九", "十"]) await card(w, "", "n", 3);
    await card("百", "", "n", 5);
    await card("千", "", "n", 5);
    // Yesterday's scene used the `recent` words.
    await pool.query(
      `INSERT INTO scenes (local_date, target_item_ids, status, setting)
       VALUES ($1::date - 1, $2::uuid[], 'ready', 'At a cafe')`,
      [ymdInTz(new Date(), TZ), recent],
    );
    const first = await today();
    await settleSceneGenerations();
    const ids = (await pool.query<{ target_item_ids: string[] }>(`SELECT target_item_ids FROM scenes WHERE id = $1`, [first.scene_id])).rows[0]!.target_item_ids;
    expect(ids).toHaveLength(5);
    for (const t of tagged) expect(ids).toContain(t);
    for (const r of recent) expect(ids).not.toContain(r);
  });
});
