import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { FROM_CHAT_TAG } from "@nihongo/shared";
import type { ChatJudgement } from "@nihongo/gen";

vi.mock("../services/lesson-generate.js", () => ({ generateLessonInto: vi.fn(async () => {}) }));

import { makeTestApp } from "../test-helpers/app.js";
import { resetDb } from "../db/reset.js";
import { pool } from "../db/pool.js";
import { chatRouter } from "./chat.js";
import { statsRouter } from "./stats.js";
import { chatAi } from "../services/chat.js";
import { allAnalysesSettled, analysisSettled } from "../services/chat-analysis.js";
import { getDailyBudget } from "../services/daily-budget.js";
import { readChanges } from "../services/eva-feed.js";

const PASSCODE = "test-passcode";
const app = makeTestApp(PASSCODE, (a) => {
  a.use("/api/chat", chatRouter);
  a.use("/api/stats", statsRouter);
});
const api = {
  get: (p: string) => request(app).get(`/api${p}`).set("X-Passcode", PASSCODE),
  post: (p: string, body: object = {}) => request(app).post(`/api${p}`).set("X-Passcode", PASSCODE).send(body),
};

const DAY = 24 * 60 * 60 * 1000;

type CardOpts = { due?: boolean; box?: number; reviews?: number; suspended?: boolean; missed?: number };

async function card(skill: "vocab" | "grammar", word: string, o: CardOpts = {}): Promise<string> {
  const prompt = skill === "vocab"
    ? { sentence_ruby: word, target: word, sentence_english: "x" }
    : { sentence_ruby: word, pattern: word, sentence_english: "x" };
  const answer = skill === "vocab" ? { meaning: `meaning of ${word}`, reading: "よみ" } : { explanation: `use of ${word}` };
  const r = await pool.query<{ id: string }>(
    `INSERT INTO items (skill, prompt, answer, source, external_id) VALUES ($1, $2, $3, 'seed', $4) RETURNING id`,
    [skill, JSON.stringify(prompt), JSON.stringify(answer), `t-${randomUUID()}`],
  );
  const id = r.rows[0]!.id;
  await pool.query(
    `INSERT INTO review_state (item_id, box, next_review_at, last_reviewed_at, total_reviews, total_missed, suspended)
     VALUES ($1, $2, now() + ($3 || ' days')::interval, now() - interval '5 days', $4, $5, $6)`,
    [id, o.box ?? 2, o.due ? "-1" : "3", o.reviews ?? 3, o.missed ?? 0, o.suspended ?? false],
  );
  return id;
}

async function stateOf(id: string) {
  return (await pool.query<{ box: number; next_review_at: Date; total_reviews: number; total_missed: number; suspended: boolean }>(
    `SELECT box, next_review_at, total_reviews, total_missed, suspended FROM review_state WHERE item_id = $1`, [id])).rows[0]!;
}

async function n(sql: string, params: unknown[] = []): Promise<number> {
  return (await pool.query<{ n: number }>(sql, params)).rows[0]!.n;
}

// An active chat built around `cards`, with these learner lines (positions
// 1, 3, 5, … after an opening partner line at 0).
async function chat(cards: string[], learner: string[], level = "N5"): Promise<string> {
  const rows = (await pool.query<{ id: string; skill: "vocab" | "grammar"; word: string }>(
    `SELECT id, skill, CASE WHEN skill = 'vocab' THEN prompt->>'target' ELSE prompt->>'pattern' END AS word
       FROM items WHERE id = ANY($1::uuid[])`, [cards])).rows;
  const targets = { cards: rows.map((r) => ({ item_id: r.id, skill: r.skill, word: r.word, reading: "", meaning: "m" })), mistakes: [] };
  const c = await pool.query<{ id: string }>(
    `INSERT INTO chats (scenario, jlpt_level, targets) VALUES ('cafe', $1, $2) RETURNING id`, [level, JSON.stringify(targets)]);
  const id = c.rows[0]!.id;
  for (const r of rows) {
    await pool.query(`INSERT INTO chat_card_results (chat_id, item_id, skill, word) VALUES ($1, $2, $3, $4)`, [id, r.id, r.skill, r.word]);
  }
  await pool.query(`INSERT INTO chat_messages (chat_id, position, role, text) VALUES ($1, 0, 'partner', 'いらっしゃいませ')`, [id]);
  for (const [i, t] of learner.entries()) {
    await pool.query(`INSERT INTO chat_messages (chat_id, position, role, text) VALUES ($1, $2, 'learner', $3)`, [id, 2 * i + 1, t]);
    await pool.query(`INSERT INTO chat_messages (chat_id, position, role, text) VALUES ($1, $2, 'partner', 'はい')`, [id, 2 * i + 2]);
  }
  return id;
}

type V = { item_id: string; outcome: "used" | "misused" | "unclear"; position: number; quote: string };
type C = { position: number; quote: string; grammar_point?: string | null; kind?: string };

function judgement(verdicts: V[] = [], corrections: C[] = []): ChatJudgement {
  return {
    summary: "Nice chat.",
    verdicts: verdicts.map((v) => ({ ...v, note: null })),
    corrections: corrections.map((c) => ({
      position: c.position, quote: c.quote, kind: (c.kind ?? "grammar") as "grammar",
      correction: "正しい", explanation: "Because.", grammar_point: c.grammar_point ?? null,
    })),
    areas: [{ area: "particles", rating: "needs_work", note: "を vs が" }],
    missing_words: [{ english: "receipt", japanese: "レシート", reading: "れしーと" }],
    dropped: { verdicts: 0, corrections: 0 },
  };
}

function stubJudge(j: ChatJudgement) {
  return vi.spyOn(chatAi, "judge").mockResolvedValue({ judgement: j, usage: { input_tokens: 10, output_tokens: 5 }, raw: "" });
}

async function endAndWait(id: string) {
  const res = await api.post(`/chat/${id}/end`);
  await analysisSettled(id);
  return res;
}

const view = async (id: string) => (await api.get(`/chat/${id}`)).body.chat;

const prevFake = process.env.NIHONGO_FAKE_AI;
beforeEach(async () => {
  await resetDb();
  process.env.NIHONGO_FAKE_AI = "1";
});
afterEach(async () => {
  await allAnalysesSettled();
  vi.restoreAllMocks();
  if (prevFake === undefined) delete process.env.NIHONGO_FAKE_AI; else process.env.NIHONGO_FAKE_AI = prevFake;
});

describe("the movement table", () => {
  it("moves each card by its outcome and due-ness, logging chat review rows", async () => {
    const usedDue = await card("vocab", "コーヒー", { due: true, box: 2 });
    const usedLater = await card("vocab", "お茶", { box: 2 });
    const misDue = await card("vocab", "水", { due: true, box: 3, missed: 7 });
    const misLater = await card("vocab", "ケーキ", { box: 4, missed: 7 });
    const unclear = await card("vocab", "パン", { due: true, box: 2 });
    const unused = await card("vocab", "砂糖", { due: true, box: 2 });
    const before = {
      usedLater: await stateOf(usedLater), misDue: await stateOf(misDue), unclear: await stateOf(unclear), unused: await stateOf(unused),
    };
    const id = await chat([usedDue, usedLater, misDue, misLater, unclear, unused],
      ["コーヒーをください", "お茶もください", "水が飲みます", "ケーキを食べるました", "パンパン"]);
    stubJudge(judgement([
      { item_id: usedDue, outcome: "used", position: 1, quote: "コーヒーを" },
      { item_id: usedLater, outcome: "used", position: 3, quote: "お茶も" },
      { item_id: misDue, outcome: "misused", position: 5, quote: "水が飲みます" },
      { item_id: misLater, outcome: "misused", position: 7, quote: "ケーキを食べるました" },
      { item_id: unclear, outcome: "unclear", position: 9, quote: "パンパン" },
    ]));
    const t0 = Date.now();
    const end = await endAndWait(id);
    expect(end.status).toBe(200);
    expect(end.body.discarded).toBe(false);
    expect(end.body.analysis.status).toBe("running");

    // used + due: up one box, the box-3 interval (7 days).
    const a = await stateOf(usedDue);
    expect(a.box).toBe(3);
    expect(a.next_review_at.getTime() - t0).toBeGreaterThan(6.9 * DAY);
    // used + not due, unclear, unused: untouched.
    expect(await stateOf(usedLater)).toEqual(before.usedLater);
    expect(await stateOf(unclear)).toEqual(before.unclear);
    expect(await stateOf(unused)).toEqual(before.unused);
    // misused + due: stays due, same box; total_missed doesn't move (7 + 1
    // would have suspended it).
    expect(await stateOf(misDue)).toEqual(before.misDue);
    // misused + not due: due now, same box, not suspended.
    const d = await stateOf(misLater);
    expect(d.box).toBe(4);
    expect(d.next_review_at.getTime()).toBeLessThanOrEqual(Date.now());
    expect(d.total_missed).toBe(7);
    expect(d.suspended).toBe(false);

    const reviews = (await pool.query<{ item_id: string; result: string; box_before: number; box_after: number; free_practice: boolean; chat_id: string }>(
      `SELECT item_id, result, box_before, box_after, free_practice, chat_id FROM reviews ORDER BY result, box_before`)).rows;
    expect(reviews).toEqual([
      { item_id: usedDue, result: "got_it", box_before: 2, box_after: 3, free_practice: true, chat_id: id },
      { item_id: misDue, result: "missed", box_before: 3, box_after: 3, free_practice: true, chat_id: id },
      { item_id: misLater, result: "missed", box_before: 4, box_after: 4, free_practice: true, chat_id: id },
    ]);

    const v = await view(id);
    expect(v.analysis.status).toBe("done");
    expect(v.analysis.summary).toBe("Nice chat.");
    const byId = Object.fromEntries(v.cards.map((c: { item_id: string }) => [c.item_id, c]));
    expect(byId[usedDue]).toMatchObject({ outcome: "used", effect: "promoted" });
    expect(byId[usedLater]).toMatchObject({ outcome: "used", effect: "none" });
    expect(byId[misDue]).toMatchObject({ outcome: "misused", effect: "kept_due" });
    expect(byId[misLater]).toMatchObject({ outcome: "misused", effect: "made_due" });
    expect(byId[unclear]).toMatchObject({ outcome: "unclear", effect: "none" });
    expect(byId[unused]).toMatchObject({ outcome: "unused", effect: "none" });
  });

  it("a line copied from a hint counts for nothing", async () => {
    const coffee = await card("vocab", "コーヒー", { due: true });
    const before = await stateOf(coffee);
    const id = await chat([coffee], []);
    // Ask for a hint at position 1, then send its first suggestion.
    expect((await api.post(`/chat/${id}/hint`)).status).toBe(200);
    await pool.query(`INSERT INTO chat_messages (chat_id, position, role, text) VALUES ($1, 1, 'learner', 'コーヒーをお願いします。')`, [id]);
    stubJudge(judgement([{ item_id: coffee, outcome: "used", position: 1, quote: "コーヒーをお願いします" }]));
    await endAndWait(id);
    expect(await stateOf(coffee)).toEqual(before);
    expect((await view(id)).cards[0]).toMatchObject({ outcome: "copied", effect: "none" });
    expect(await n(`SELECT count(*)::int AS n FROM reviews`)).toBe(0);
  });

  it("never-drilled and suspended cards don't move", async () => {
    const fresh = await card("vocab", "駅", { due: true, reviews: 0 });
    const susp = await card("vocab", "電車", { due: true, suspended: true });
    const id = await chat([fresh, susp], ["駅はどこ", "電車が"]);
    stubJudge(judgement([
      { item_id: fresh, outcome: "used", position: 1, quote: "駅" },
      { item_id: susp, outcome: "misused", position: 3, quote: "電車が" },
    ]));
    await endAndWait(id);
    expect((await stateOf(fresh)).box).toBe(2);
    expect((await stateOf(susp)).box).toBe(2);
    expect(await n(`SELECT count(*)::int AS n FROM reviews`)).toBe(0);
    expect((await view(id)).cards.map((c: { effect: string }) => c.effect)).toEqual(["skipped", "skipped"]);
  });

  it("a card deleted or suspended mid-chat is skipped and the analysis still finishes", async () => {
    const gone = await card("vocab", "切符", { due: true });
    const susp = await card("vocab", "改札", { due: true });
    const ok = await card("vocab", "ホーム", { due: true });
    const id = await chat([gone, susp, ok], ["切符を", "改札で", "ホームに"]);
    await pool.query(`DELETE FROM items WHERE id = $1`, [gone]);
    await pool.query(`UPDATE review_state SET suspended = true WHERE item_id = $1`, [susp]);
    stubJudge(judgement([
      { item_id: gone, outcome: "used", position: 1, quote: "切符を" },
      { item_id: susp, outcome: "used", position: 3, quote: "改札で" },
      { item_id: ok, outcome: "used", position: 5, quote: "ホームに" },
    ]));
    await endAndWait(id);
    const v = await view(id);
    expect(v.analysis.status).toBe("done");
    const effects = Object.fromEntries(v.cards.map((c: { item_id: string; effect: string }) => [c.item_id, c.effect]));
    expect(effects).toEqual({ [gone]: "skipped", [susp]: "skipped", [ok]: "promoted" });
    expect((await stateOf(susp)).box).toBe(2);
    expect(await n(`SELECT count(*)::int AS n FROM reviews`)).toBe(1);
  });

  it("two cards sharing a word: only the due one moves", async () => {
    const later = await card("vocab", "コーヒー", { box: 1 });
    const due = await card("vocab", "ｺｰﾋｰ", { due: true, box: 4 });
    const id = await chat([later], ["コーヒーを"]);
    stubJudge(judgement([{ item_id: later, outcome: "used", position: 1, quote: "コーヒーを" }]));
    await endAndWait(id);
    expect((await stateOf(due)).box).toBe(5);
    expect((await stateOf(later)).box).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM reviews WHERE item_id = $1`, [due])).toBe(1);
    expect((await view(id)).cards[0].effect).toBe("skipped");
  });

  it("two cards sharing a word, neither due: the one in the lowest box moves", async () => {
    const high = await card("vocab", "水", { box: 4 });
    const low = await card("vocab", "水", { box: 2 });
    const id = await chat([high, low], ["水が"]);
    stubJudge(judgement([
      { item_id: high, outcome: "misused", position: 1, quote: "水が" },
      { item_id: low, outcome: "misused", position: 1, quote: "水が" },
    ]));
    await endAndWait(id);
    expect((await stateOf(low)).next_review_at.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await stateOf(high)).next_review_at.getTime()).toBeGreaterThan(Date.now());
    expect(await n(`SELECT count(*)::int AS n FROM reviews`)).toBe(1);
    const effects = Object.fromEntries((await view(id)).cards.map((c: { item_id: string; effect: string }) => [c.item_id, c.effect]));
    expect(effects).toEqual({ [low]: "made_due", [high]: "skipped" });
  });
});

describe("running the analysis", () => {
  it("ending a chat with no learner messages discards it without calling Claude", async () => {
    const coffee = await card("vocab", "コーヒー", { due: true });
    const id = await chat([coffee], []);
    const spy = stubJudge(judgement());
    const res = await endAndWait(id);
    expect(res.status).toBe(200);
    expect(res.body.discarded).toBe(true);
    expect(res.body.analysis).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect(await n(`SELECT count(*)::int AS n FROM chats`)).toBe(0);
    expect((await api.get(`/chat/${id}`)).status).toBe(404);
  });

  it("ending twice runs one analysis and moves each card once", async () => {
    const coffee = await card("vocab", "コーヒー", { due: true, box: 2 });
    const id = await chat([coffee], ["コーヒーを"]);
    const spy = stubJudge(judgement([{ item_id: coffee, outcome: "used", position: 1, quote: "コーヒーを" }]));
    const [a, b] = await Promise.all([api.post(`/chat/${id}/end`), api.post(`/chat/${id}/end`)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    await analysisSettled(id);
    await api.post(`/chat/${id}/end`);
    await analysisSettled(id);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await stateOf(coffee)).box).toBe(3);
    expect(await n(`SELECT count(*)::int AS n FROM reviews`)).toBe(1);
    expect((await api.post(`/chat/${id}/analyze`)).body.code).toBe("ANALYSIS_DONE");
  });

  it("two analyses racing move each card once", async () => {
    const coffee = await card("vocab", "コーヒー", { due: true, box: 2 });
    const id = await chat([coffee], ["コーヒーを"]);
    const j = judgement([{ item_id: coffee, outcome: "used", position: 1, quote: "コーヒーを" }]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const spy = vi.spyOn(chatAi, "judge").mockImplementation(async () => {
      await gate;
      return { judgement: j, usage: { input_tokens: 1, output_tokens: 1 }, raw: "" };
    });
    await api.post(`/chat/${id}/end`);
    // Still running: a retry is refused…
    expect((await api.post(`/chat/${id}/analyze`)).body.code).toBe("ANALYSIS_RUNNING");
    // …until it has been stuck for 5 minutes.
    await pool.query(`UPDATE chats SET analysis_started_at = now() - interval '6 minutes' WHERE id = $1`, [id]);
    expect((await view(id)).analysis.status).toBe("failed");
    const retry = await api.post(`/chat/${id}/analyze`);
    expect(retry.status).toBe(202);
    expect(retry.body.analysis.status).toBe("running");
    release();
    await allAnalysesSettled();
    expect(spy).toHaveBeenCalledTimes(2);
    expect((await stateOf(coffee)).box).toBe(3);
    expect(await n(`SELECT count(*)::int AS n FROM reviews`)).toBe(1);
    expect((await view(id)).analysis.status).toBe("done");
  });

  it("a failed analysis moves nothing, and a retry then works", async () => {
    const coffee = await card("vocab", "コーヒー", { due: true, box: 2 });
    const id = await chat([coffee], ["コーヒーを"]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(chatAi, "judge").mockRejectedValueOnce(new Error("overloaded"));
    await endAndWait(id);
    let v = await view(id);
    expect(v.analysis.status).toBe("failed");
    expect(v.cards[0].effect).toBeNull();
    expect((await stateOf(coffee)).box).toBe(2);
    expect(await n(`SELECT count(*)::int AS n FROM reviews`)).toBe(0);

    stubJudge(judgement([{ item_id: coffee, outcome: "used", position: 1, quote: "コーヒーを" }]));
    expect((await api.post(`/chat/${id}/analyze`)).status).toBe(202);
    await analysisSettled(id);
    v = await view(id);
    expect(v.analysis.status).toBe("done");
    expect((await stateOf(coffee)).box).toBe(3);
  });

  it("a write failing mid-commit rolls back the card moves too", async () => {
    const coffee = await card("vocab", "コーヒー", { due: true, box: 2 });
    const id = await chat([coffee], ["コーヒーを"]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    // An invalid mistake kind fails its CHECK after the card has moved.
    stubJudge(judgement(
      [{ item_id: coffee, outcome: "used", position: 1, quote: "コーヒーを" }],
      [{ position: 1, quote: "コーヒー", kind: "bogus" }],
    ));
    await endAndWait(id);
    expect((await view(id)).analysis.status).toBe("failed");
    expect((await stateOf(coffee)).box).toBe(2);
    expect(await n(`SELECT count(*)::int AS n FROM reviews`)).toBe(0);
    expect(await n(`SELECT count(*)::int AS n FROM chat_mistakes`)).toBe(0);
  });

  it("analyze refuses an active chat and unknown ids", async () => {
    const id = await chat([], ["はい"]);
    expect((await api.post(`/chat/${id}/analyze`)).body.code).toBe("CHAT_ACTIVE");
    expect((await api.post(`/chat/${randomUUID()}/analyze`)).status).toBe(404);
  });

  it("leaves the daily target count and the Eva feed unchanged", async () => {
    const a = await card("vocab", "コーヒー", { due: true });
    const b = await card("vocab", "ケーキ", {});
    const budget = await getDailyBudget("UTC");
    const feed = await readChanges(0, 100);
    const id = await chat([a, b], ["コーヒーを", "ケーキが"]);
    stubJudge(judgement([
      { item_id: a, outcome: "used", position: 1, quote: "コーヒーを" },
      { item_id: b, outcome: "misused", position: 3, quote: "ケーキが" },
    ]));
    await endAndWait(id);
    expect(await n(`SELECT count(*)::int AS n FROM reviews`)).toBe(2);
    // Old enough for the feed to serve them, if it would.
    await pool.query(`UPDATE reviews SET recorded_at = now() - interval '10 minutes'`);
    expect(await getDailyBudget("UTC")).toEqual(budget);
    expect(await readChanges(0, 100)).toEqual(feed);
    expect(await n(`SELECT count(*)::int AS n FROM eva_events`)).toBe(0);
  });
});

async function point(slug: string): Promise<{ id: string; title: string }> {
  return (await pool.query<{ id: string; title: string }>(`SELECT id, title FROM grammar_points WHERE slug = $1`, [slug])).rows[0]!;
}

// A finished, analysed chat with one grammar mistake per slug.
async function chatWithMistakes(slugs: string[], level = "N5"): Promise<string> {
  const id = await chat([], slugs.map((_, i) => `ぶん${i}`), level);
  stubJudge(judgement([], slugs.map((s, i) => ({ position: 2 * i + 1, quote: `ぶん${i}`, grammar_point: s }))));
  await endAndWait(id);
  vi.restoreAllMocks();
  return id;
}

describe("study areas", () => {
  it("suggests a grammar point once it has come up twice in 30 days", async () => {
    const first = await chatWithMistakes(["n5-3"]);
    expect((await view(first)).study_areas).toEqual([]);
    const second = await chatWithMistakes(["n5-3"]);
    const areas = (await view(second)).study_areas;
    const dake = await point("n5-3");
    expect(areas).toEqual([expect.objectContaining({
      position: 0, grammar_point_id: dake.id, skill: "grammar", title: dake.title, occurrences: 2, status: "open",
    })]);
    expect(await n(`SELECT count(*)::int AS n FROM chat_mistakes WHERE grammar_point_id = $1`, [dake.id])).toBe(2);
  });

  it("ignores occurrences older than 30 days", async () => {
    const first = await chatWithMistakes(["n5-3"]);
    await pool.query(`UPDATE chat_mistakes SET created_at = now() - interval '31 days' WHERE chat_id = $1`, [first]);
    expect((await view(await chatWithMistakes(["n5-3"]))).study_areas).toEqual([]);
  });

  it("only offers points at or below the chat's level", async () => {
    // An N3 point in an N5 chat isn't in the judge's catalog, so it never counts.
    await chatWithMistakes(["n3-1", "n3-1"]);
    expect(await n(`SELECT count(*)::int AS n FROM chat_mistakes WHERE grammar_point_id IS NOT NULL`)).toBe(0);
    const n3 = await chatWithMistakes(["n3-1", "n3-1"], "N3");
    expect((await view(n3)).study_areas).toHaveLength(1);
  });

  it("skips a point that already has a grammar card or a lesson", async () => {
    const dake = await point("n5-3");
    await card("grammar", `〜${dake.title}`);
    expect((await view(await chatWithMistakes(["n5-3", "n5-3"]))).study_areas).toEqual([]);
    const de = await point("n5-5");
    await pool.query(
      `INSERT INTO lessons (title, topic, jlpt_level, mode, grammar_point_ids, status) VALUES ('x', 'x', 'N5', 'manual', $1, 'ready')`,
      [[de.id]]);
    expect((await view(await chatWithMistakes(["n5-5", "n5-5"]))).study_areas).toEqual([]);
  });

  it("suggests at most 2, most frequent first", async () => {
    const id = await chatWithMistakes(["n5-5", "n5-3", "n5-3", "n5-11", "n5-11", "n5-11", "n5-5"]);
    const areas = (await view(id)).study_areas;
    expect(areas.map((a: { title: string }) => a.title)).toEqual([(await point("n5-11")).title, (await point("n5-3")).title]);
  });

  it("a dismissed one returns only after two new occurrences", async () => {
    const id = await chatWithMistakes(["n5-3", "n5-3"]);
    const res = await api.post(`/chat/${id}/study-areas/0/dismiss`);
    expect(res.status).toBe(200);
    expect(res.body.study_area.status).toBe("dismissed");
    expect((await api.post(`/chat/${id}/study-areas/0/dismiss`)).body.code).toBe("STUDY_AREA_DONE");
    expect((await view(await chatWithMistakes(["n5-3"]))).study_areas).toEqual([]);
    expect((await view(await chatWithMistakes(["n5-3"]))).study_areas).toHaveLength(1);
  });

  it("becomes a grammar card tagged From chat, once", async () => {
    const id = await chatWithMistakes(["n5-3", "n5-3"]);
    const res = await api.post(`/chat/${id}/study-areas/0/card`);
    expect(res.status).toBe(200);
    expect(res.body.study_area.status).toBe("card");
    const itemId = res.body.study_area.item_id;
    const tags = await pool.query<{ name: string; skill: string }>(
      `SELECT t.name, i.skill FROM items i JOIN item_tags it ON it.item_id = i.id JOIN tags t ON t.id = it.tag_id WHERE i.id = $1`, [itemId]);
    expect(tags.rows).toEqual([{ name: FROM_CHAT_TAG, skill: "grammar" }]);
    expect((await api.post(`/chat/${id}/study-areas/0/card`)).status).toBe(409);
    expect((await api.post(`/chat/${id}/study-areas/0/lesson`)).status).toBe(409);
    // It has a card now, so it isn't suggested again.
    expect((await view(await chatWithMistakes(["n5-3"]))).study_areas).toEqual([]);
  });

  it("becomes a lesson on that grammar point", async () => {
    const id = await chatWithMistakes(["n5-3", "n5-3"]);
    const res = await api.post(`/chat/${id}/study-areas/0/lesson`);
    expect(res.status).toBe(200);
    expect(res.body.study_area.status).toBe("lesson");
    const l = await pool.query<{ grammar_point_ids: string[]; jlpt_level: string }>(
      `SELECT grammar_point_ids, jlpt_level FROM lessons WHERE id = $1`, [res.body.study_area.lesson_id]);
    expect(l.rows[0]).toEqual({ grammar_point_ids: [(await point("n5-3")).id], jlpt_level: "N5" });
    expect((await api.post(`/chat/${id}/study-areas/0/dismiss`)).status).toBe(409);
  });

  it("404s an unknown suggestion", async () => {
    const id = await chatWithMistakes(["n5-3"]);
    expect((await api.post(`/chat/${id}/study-areas/0/card`)).status).toBe(404);
    expect((await api.post(`/chat/${id}/study-areas/0/explode`)).status).toBe(404);
  });
});

describe("missing words and stats", () => {
  it("adds a missing word as a vocab card tagged From chat, once", async () => {
    const real = await chatWithMistakes(["n5-3"]);
    expect((await view(real)).analysis.missing_words).toEqual([
      { english: "receipt", japanese: "レシート", reading: "れしーと", item_id: null },
    ]);
    const [a, b] = await Promise.all([api.post(`/chat/${real}/words/0`), api.post(`/chat/${real}/words/0`)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.item_id).toBe(b.body.item_id);
    expect((await api.post(`/chat/${real}/words/0`)).body.item_id).toBe(a.body.item_id);
    expect(await n(`SELECT count(*)::int AS n FROM items WHERE skill = 'vocab'`)).toBe(1);
    const tag = await pool.query<{ name: string }>(
      `SELECT t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = $1`, [a.body.item_id]);
    expect(tag.rows).toEqual([{ name: FROM_CHAT_TAG }]);
    expect((await view(real)).analysis.missing_words[0].item_id).toBe(a.body.item_id);
    expect((await api.post(`/chat/${real}/words/5`)).status).toBe(404);
  });

  it("stats: chats in 30 days, recurring mistakes and recent grammar ratings", async () => {
    let s = (await api.get("/stats/chat")).body;
    expect(s).toEqual({ chats_30d: 0, recurring_mistakes: [], grammar_ratings: [] });
    await chatWithMistakes(["n5-3"]);
    await chatWithMistakes(["n5-3"]);
    s = (await api.get("/stats/chat")).body;
    expect(s.chats_30d).toBe(2);
    expect(s.recurring_mistakes).toEqual([{ kind: "grammar", count: 2, original: "ぶん0", correction: "正しい" }]);
    expect(s.grammar_ratings).toEqual([expect.objectContaining({ area: "particles", rating: "needs_work", note: "を vs が" })]);
  });
});
