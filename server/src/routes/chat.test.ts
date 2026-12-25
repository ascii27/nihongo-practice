import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { CHAT_LIMITS } from "@nihongo/shared";
import { FAKE_CLOSING, FAKE_HINT, FAKE_OPENING, FAKE_REPLY, FAKE_TRANSLATION } from "@nihongo/gen";
import { makeTestApp } from "../test-helpers/app.js";
import { resetDb } from "../db/reset.js";
import { pool } from "../db/pool.js";
import { chatRouter } from "./chat.js";
import { chatAi } from "../services/chat.js";
import { allAnalysesSettled } from "../services/chat-analysis.js";

const PASSCODE = "test-passcode";
const app = makeTestApp(PASSCODE, (a) => a.use("/api/chat", chatRouter));
const api = {
  get: (p: string) => request(app).get(`/api/chat${p}`).set("X-Passcode", PASSCODE),
  post: (p: string, body: object = {}) => request(app).post(`/api/chat${p}`).set("X-Passcode", PASSCODE).send(body),
};
// A send with a fresh client_id unless one is given.
const send = (chatId: string, body: { text: string; client_id?: string }) =>
  api.post(`/${chatId}/messages`, { client_id: randomUUID(), ...body });

async function card(skill: "vocab" | "grammar", word: string, opts: { due?: boolean; reviews?: number; tag?: string } = {}): Promise<string> {
  const prompt = skill === "vocab"
    ? { sentence_ruby: word, target: word, sentence_english: "x" }
    : { sentence_ruby: word, pattern: word, sentence_english: "x" };
  const answer = skill === "vocab" ? { meaning: `meaning of ${word}`, reading: "よみ" } : { explanation: `use of ${word}` };
  const r = await pool.query<{ id: string }>(
    `INSERT INTO items (skill, prompt, answer, source, external_id) VALUES ($1, $2, $3, 'seed', $4) RETURNING id`,
    [skill, JSON.stringify(prompt), JSON.stringify(answer), `chat-${word}-${randomUUID()}`],
  );
  const id = r.rows[0]!.id;
  await pool.query(
    `INSERT INTO review_state (item_id, box, next_review_at, last_reviewed_at, total_reviews)
     VALUES ($1, 2, now() + ($2 || ' days')::interval, now() - interval '2 days', $3)`,
    [id, opts.due ? "-1" : "3", opts.reviews ?? 3],
  );
  if (opts.tag) {
    const t = await pool.query<{ id: string }>(
      `INSERT INTO tags (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id`, [opts.tag]);
    const tagId = t.rows[0]?.id ?? (await pool.query<{ id: string }>(`SELECT id FROM tags WHERE name = $1`, [opts.tag])).rows[0]!.id;
    await pool.query(`INSERT INTO item_tags (item_id, tag_id) VALUES ($1, $2)`, [id, tagId]);
  }
  return id;
}

async function start(scenario = "cafe") {
  const res = await api.post("/", { scenario });
  expect(res.status).toBe(201);
  return res.body.chat;
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  return (await pool.query<{ n: number }>(sql, params)).rows[0]!.n;
}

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

describe("GET /api/chat/home", () => {
  it("has the level, the scenarios and no active chat", async () => {
    await pool.query(`UPDATE app_settings SET jlpt_level = 'N4'`);
    const res = await api.get("/home");
    expect(res.status).toBe(200);
    expect(res.body.jlpt_level).toBe("N4");
    expect(res.body.scenarios[0]).toEqual({ id: "cafe", title: "At a café", description: "Order a drink and something to eat." });
    expect(res.body.active).toBeNull();
    expect(res.body.recent).toEqual([]);
  });

  it("shows the active chat and recent ended ones", async () => {
    const chat = await start();
    let home = (await api.get("/home")).body;
    expect(home.active.id).toBe(chat.chat.id);
    await pool.query(`UPDATE chats SET status = 'ended', ended_at = now()`);
    home = (await api.get("/home")).body;
    expect(home.active).toBeNull();
    expect(home.recent.map((c: { id: string }) => c.id)).toEqual([chat.chat.id]);
  });

  it("requires the passcode", async () => {
    expect((await request(app).get("/api/chat/home")).status).toBe(401);
  });
});

describe("POST /api/chat (start)", () => {
  it("works with no studied cards: the partner opens, no targets", async () => {
    const chat = await start();
    expect(chat.chat).toMatchObject({ scenario: "cafe", jlpt_level: "N5", status: "active", learner_message_count: 0 });
    expect(chat.cards).toEqual([]);
    expect(chat.messages).toHaveLength(1);
    expect(chat.messages[0]).toMatchObject({ position: 0, role: "partner", text: FAKE_OPENING });
    expect(chat.messages[0].text_ruby).toContain("<ruby>");
    expect(chat.awaiting_reply).toBe(false);
    expect(chat.learner_messages_left).toBe(CHAT_LIMITS.max_learner_messages);
  });

  it("copies the level and picks vocab and grammar targets", async () => {
    await pool.query(`UPDATE app_settings SET jlpt_level = 'N3'`);
    for (let i = 0; i < 10; i++) await card("vocab", `語${i}`, { due: i < 6 });
    await card("vocab", "未習", { reviews: 0 });
    for (let i = 0; i < 3; i++) await card("grammar", `〜文型${i}`);
    const chat = await start();
    expect(chat.chat.jlpt_level).toBe("N3");
    const vocab = chat.cards.filter((c: { skill: string }) => c.skill === "vocab");
    expect(vocab).toHaveLength(8);
    expect(vocab.map((c: { word: string }) => c.word)).not.toContain("未習");
    expect(chat.cards.filter((c: { skill: string }) => c.skill === "grammar")).toHaveLength(2);
    expect(chat.cards.every((c: { outcome: string }) => c.outcome === "unused")).toBe(true);
    const t = await pool.query<{ targets: { cards: Array<{ meaning: string }> } }>(`SELECT targets FROM chats`);
    expect(t.rows[0]!.targets.cards).toHaveLength(10);
  });

  it("puts Coto Academy due cards first", async () => {
    for (let i = 0; i < 8; i++) await card("vocab", `普通${i}`, { due: true });
    for (let i = 0; i < 3; i++) await card("vocab", `コト${i}`, { due: true, tag: "Coto Academy" });
    const chat = await start();
    const words = chat.cards.map((c: { word: string }) => c.word);
    for (let i = 0; i < 3; i++) expect(words).toContain(`コト${i}`);
  });

  it("skips cards from the last 3 chats when others are available", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 16; i++) ids.push(await card("vocab", `語${i}`));
    const first = await start();
    const firstIds = new Set(first.cards.map((c: { item_id: string }) => c.item_id));
    await pool.query(`UPDATE chats SET status = 'ended', ended_at = now()`);
    const second = await start();
    expect(second.cards).toHaveLength(8);
    for (const c of second.cards) expect(firstIds.has(c.item_id)).toBe(false);
    await pool.query(`UPDATE chats SET status = 'ended', ended_at = now() WHERE status = 'active'`);
    // Every card is now recent: they come back rather than leave the chat empty.
    const third = await start();
    expect(third.cards).toHaveLength(8);
  });

  it("adds recurring mistakes from recent chats to the brief", async () => {
    const old = await start();
    await pool.query(`UPDATE chats SET status = 'ended', ended_at = now()`);
    const msg = await pool.query<{ id: string }>(
      `INSERT INTO chat_messages (chat_id, position, role, text) VALUES ($1, 1, 'learner', 'x') RETURNING id`, [old.chat.id]);
    for (let i = 0; i < 2; i++) {
      await pool.query(
        `INSERT INTO chat_mistakes (chat_id, message_id, kind, original, correction, explanation)
         VALUES ($1, $2, 'particle', 'コーヒーが飲みます', 'コーヒーを飲みます', 'を marks the object.')`,
        [old.chat.id, msg.rows[0]!.id]);
    }
    await pool.query(
      `INSERT INTO chat_mistakes (chat_id, message_id, kind, original, correction, explanation, created_at)
       VALUES ($1, $2, 'vocab', 'a', 'b', 'c', now() - interval '40 days'), ($1, $2, 'vocab', 'a', 'b', 'c', now() - interval '41 days')`,
      [old.chat.id, msg.rows[0]!.id]);
    const spy = vi.spyOn(chatAi, "reply");
    const chat = await start();
    const t = await pool.query<{ targets: { mistakes: Array<{ kind: string; count: number }> } }>(
      `SELECT targets FROM chats WHERE id = $1`, [chat.chat.id]);
    expect(t.rows[0]!.targets.mistakes).toEqual([expect.objectContaining({ kind: "particle", count: 2 })]);
    expect(spy.mock.calls[0]![0].brief.targets.mistakes).toHaveLength(1);
  });

  it("409s when a chat is active, and two starts at once leave one chat", async () => {
    const [a, b] = await Promise.all([api.post("/", { scenario: "cafe" }), api.post("/", { scenario: "hotel" })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    const winner = a.status === 201 ? a : b;
    expect(loser.body).toMatchObject({ code: "CHAT_ACTIVE", chat_id: winner.body.chat.chat.id });
    expect(await count(`SELECT count(*)::int AS n FROM chats`)).toBe(1);
    expect((await api.post("/", { scenario: "cafe" })).status).toBe(409);
  });

  it("still starts when the opening line fails", async () => {
    vi.spyOn(chatAi, "reply").mockRejectedValueOnce(Object.assign(new Error("down"), { usage: { input_tokens: 7, output_tokens: 0 } }));
    const chat = await start();
    expect(chat.messages).toEqual([]);
    expect(chat.awaiting_reply).toBe(false);
    const t = await pool.query(`SELECT input_tokens FROM chats`);
    expect(t.rows[0].input_tokens).toBe(7);
  });

  it("starts a \"Just chat\" conversation", async () => {
    const chat = await start("free");
    expect(chat.chat.scenario).toBe("free");
    expect((await api.get("/home")).body.scenarios.map((s: { id: string }) => s.id)).toContain("free");
  });

  it("rejects an unknown scenario", async () => {
    expect((await api.post("/", { scenario: "moon" })).status).toBe(400);
  });
});

describe("GET /api/chat/:id and /active", () => {
  it("returns the view, 404 for unknown ids", async () => {
    const chat = await start();
    const res = await api.get(`/${chat.chat.id}`);
    expect(res.status).toBe(200);
    expect(res.body.chat.messages).toHaveLength(1);
    expect((await api.get("/active")).body.chat.chat.id).toBe(chat.chat.id);
    expect((await api.get(`/${randomUUID()}`)).status).toBe(404);
    expect((await api.get(`/not-a-uuid`)).status).toBe(404);
  });

  it("active is null with no chat", async () => {
    expect((await api.get("/active")).body).toEqual({ chat: null });
  });
});

describe("POST /api/chat/:id/messages", () => {
  it("stores the message and the reply", async () => {
    const chat = await start();
    const res = await send(chat.chat.id, { text: "  コーヒーをください。 " });
    expect(res.status).toBe(200);
    expect(res.body.learner).toMatchObject({ position: 1, role: "learner", text: "コーヒーをください。" });
    expect(res.body.reply).toMatchObject({ position: 2, role: "partner", text: FAKE_REPLY });
    expect(res.body.chat.learner_message_count).toBe(1);
    expect(res.body.at_limit).toBe(false);
  });

  it("passes the transcript to the partner", async () => {
    const chat = await start();
    const spy = vi.spyOn(chatAi, "reply");
    await send(chat.chat.id, { text: "こんにちは" });
    expect(spy.mock.calls[0]![0].turns).toEqual([
      { role: "partner", text: FAKE_OPENING }, { role: "learner", text: "こんにちは" },
    ]);
  });

  it("a failed reply keeps the message, and resending never stores it twice", async () => {
    const chat = await start();
    const id = chat.chat.id;
    vi.spyOn(chatAi, "reply").mockRejectedValueOnce(new Error("overloaded"));
    const client_id = randomUUID();
    const failed = await send(id, { text: "コーヒーをください。", client_id });
    expect(failed.status).toBe(502);
    expect(failed.body).toMatchObject({ code: "REPLY_FAILED", learner: { position: 1, text: "コーヒーをください。" } });
    const view = (await api.get(`/${id}`)).body.chat;
    expect(view.messages.map((m: { role: string }) => m.role)).toEqual(["partner", "learner"]);
    expect(view.awaiting_reply).toBe(true);
    // The view carries the client_id, so a reloaded client can resend it.
    expect(view.messages[1].client_id).toBe(client_id);
    expect(view.messages[0].client_id).toBeNull();

    const again = await send(id, { text: "コーヒーをください。", client_id });
    expect(again.status).toBe(200);
    expect(again.body.learner.id).toBe(failed.body.learner.id);
    expect(again.body.reply.position).toBe(2);
    expect(await count(`SELECT count(*)::int AS n FROM chat_messages WHERE role = 'learner'`)).toBe(1);
  });

  it("resending with the same client_id after a lost response returns the stored reply", async () => {
    const chat = await start();
    const client_id = randomUUID();
    const first = await send(chat.chat.id, { text: "はい", client_id });
    const spy = vi.spyOn(chatAi, "reply");
    const again = await send(chat.chat.id, { text: "はい", client_id });
    expect(again.status).toBe(200);
    expect(again.body.learner.id).toBe(first.body.learner.id);
    expect(again.body.reply.id).toBe(first.body.reply.id);
    expect(spy).not.toHaveBeenCalled();
    expect(await count(`SELECT count(*)::int AS n FROM chat_messages`)).toBe(3);
    // The same words with a new client_id are a new message.
    const third = await send(chat.chat.id, { text: "はい", client_id: randomUUID() });
    expect(third.body.learner.position).toBe(3);
  });

  it("a double send of the same message stores it once", async () => {
    const chat = await start();
    const client_id = randomUUID();
    const [a, b] = await Promise.all([
      send(chat.chat.id, { text: "はい", client_id }),
      send(chat.chat.id, { text: "はい", client_id }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.reply.id).toBe(b.body.reply.id);
    expect(await count(`SELECT count(*)::int AS n FROM chat_messages`)).toBe(3);
  });

  it("drops a reply that arrives after the chat ended", async () => {
    const chat = await start();
    const id = chat.chat.id;
    vi.spyOn(chatAi, "reply").mockImplementationOnce(async () => {
      await pool.query(`UPDATE chats SET status = 'ended', ended_at = now() WHERE id = $1`, [id]);
      return { reply: "遅い返事です。", usage: { input_tokens: 5, output_tokens: 5 } };
    });
    const res = await send(id, { text: "すみません" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("CHAT_ENDED");
    const texts = (await pool.query(`SELECT text FROM chat_messages ORDER BY position`)).rows.map((r) => r.text);
    expect(texts).toEqual([FAKE_OPENING, "すみません"]);
    // The call still cost something.
    expect((await pool.query(`SELECT output_tokens FROM chats`)).rows[0].output_tokens).toBe(5);
  });

  it("refuses messages to an ended chat", async () => {
    const chat = await start();
    await pool.query(`UPDATE chats SET status = 'ended', ended_at = now()`);
    const res = await send(chat.chat.id, { text: "まだ？" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("CHAT_ENDED");
    expect(await count(`SELECT count(*)::int AS n FROM chat_messages WHERE role = 'learner'`)).toBe(0);
  });

  it("wraps up on the last allowed message and refuses more", async () => {
    const chat = await start();
    const id = chat.chat.id;
    const max = CHAT_LIMITS.max_learner_messages;
    // Fill to one short of the cap directly.
    for (let i = 0; i < max - 1; i++) {
      await pool.query(
        `INSERT INTO chat_messages (chat_id, position, role, text) VALUES ($1, $2, 'learner', 'はい'), ($1, $3, 'partner', 'ええ')`,
        [id, 1 + i * 2, 2 + i * 2]);
    }
    const last = await send(id, { text: "ありがとう" });
    expect(last.status).toBe(200);
    expect(last.body.at_limit).toBe(true);
    expect(last.body.reply.text).toBe(FAKE_CLOSING);
    const over = await send(id, { text: "もう一つ" });
    expect(over.status).toBe(409);
    expect(over.body.code).toBe("CHAT_LIMIT");
    expect((await api.get(`/${id}`)).body.chat.learner_messages_left).toBe(0);
  });

  it("works when the chat started without an opening line", async () => {
    vi.spyOn(chatAi, "reply").mockRejectedValueOnce(new Error("down"));
    const chat = await start();
    const res = await send(chat.chat.id, { text: "こんにちは" });
    expect(res.status).toBe(200);
    expect(res.body.learner.position).toBe(0);
    expect(res.body.reply.position).toBe(1);
  });

  it("validates the body and the id", async () => {
    const chat = await start();
    expect((await send(chat.chat.id, { text: "   " })).status).toBe(400);
    expect((await send(chat.chat.id, { text: "あ".repeat(201) })).status).toBe(400);
    expect((await send(randomUUID(), { text: "はい" })).status).toBe(404);
  });
});

describe("hint and translate", () => {
  it("gives two suggestions with ruby", async () => {
    const chat = await start();
    const res = await api.post(`/${chat.chat.id}/hint`);
    expect(res.status).toBe(200);
    expect(res.body.suggestions.map((s: { text: string }) => s.text)).toEqual(FAKE_HINT.suggestions.map((s) => s.jp));
    expect(res.body.suggestions[0].english).toBe(FAKE_HINT.suggestions[0]!.en);
    expect(typeof res.body.suggestions[0].text_ruby).toBe("string");
  });

  it("refuses a hint for an ended chat and reports a failed one", async () => {
    const chat = await start();
    vi.spyOn(chatAi, "hint").mockRejectedValueOnce(new Error("down"));
    expect((await api.post(`/${chat.chat.id}/hint`)).body.code).toBe("HINT_FAILED");
    await pool.query(`UPDATE chats SET status = 'ended', ended_at = now()`);
    expect((await api.post(`/${chat.chat.id}/hint`)).status).toBe(409);
  });

  it("translates a line once and keeps it", async () => {
    const chat = await start();
    const mid = chat.messages[0].id;
    const spy = vi.spyOn(chatAi, "translate");
    const a = await api.post(`/${chat.chat.id}/messages/${mid}/translate`);
    expect(a.status).toBe(200);
    expect(a.body).toEqual({ message_id: mid, english: FAKE_TRANSLATION });
    const b = await api.post(`/${chat.chat.id}/messages/${mid}/translate`);
    expect(b.body.english).toBe(FAKE_TRANSLATION);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await api.get(`/${chat.chat.id}`)).body.chat.messages[0].english).toBe(FAKE_TRANSLATION);
  });

  it("404s a message from another chat", async () => {
    const chat = await start();
    await pool.query(`UPDATE chats SET status = 'ended', ended_at = now()`);
    const other = await start();
    const res = await api.post(`/${other.chat.id}/messages/${chat.messages[0].id}/translate`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("MESSAGE_NOT_FOUND");
  });
});

describe("review fixes", () => {
  it("End closes the chat, is idempotent, and lets a new chat start", async () => {
    const chat = await start();
    const id = chat.chat.id;
    for (const t of ["はい", "コーヒー", "ありがとう"]) await send(id, { text: t });
    const a = await api.post(`/${id}/end`);
    expect(a.status).toBe(200);
    expect(a.body.chat.status).toBe("ended");
    expect(a.body.counts_for_streak).toBe(true);
    expect(a.body.study_areas).toEqual([]);
    const b = await api.post(`/${id}/end`);
    expect(b.body.chat.ended_at).toBe(a.body.chat.ended_at);
    expect((await api.post("/", { scenario: "hotel" })).status).toBe(201);
    expect((await api.post(`/${randomUUID()}/end`)).status).toBe(404);
  });

  it("a chat that hit the cap can be ended and replaced", async () => {
    const chat = await start();
    const id = chat.chat.id;
    for (let i = 0; i < CHAT_LIMITS.max_learner_messages; i++) {
      await pool.query(`INSERT INTO chat_messages (chat_id, position, role, text) VALUES ($1, $2, 'learner', 'はい')`, [id, i + 1]);
    }
    expect((await send(id, { text: "もう一つ" })).body.code).toBe("CHAT_LIMIT");
    expect((await api.post(`/${id}/end`)).status).toBe(200);
    expect((await api.post("/", { scenario: "cafe" })).status).toBe(201);
  });

  it("End with too few messages doesn't count for the streak", async () => {
    const chat = await start();
    expect((await api.post(`/${chat.chat.id}/end`)).body.counts_for_streak).toBe(false);
  });

  it("send requires a client_id", async () => {
    const chat = await start();
    const res = await api.post(`/${chat.chat.id}/messages`, { text: "はい" });
    expect(res.status).toBe(400);
  });

  it("concurrent resends of an unanswered message make one model call", async () => {
    const chat = await start();
    const id = chat.chat.id;
    const client_id = randomUUID();
    vi.spyOn(chatAi, "reply").mockRejectedValueOnce(new Error("down"));
    expect((await send(id, { text: "はい", client_id })).status).toBe(502);
    const spy = vi.spyOn(chatAi, "reply");
    const [a, b, c] = await Promise.all([send(id, { text: "はい", client_id }), send(id, { text: "はい", client_id }), send(id, { text: "はい", client_id })]);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(new Set([a.body.reply.id, b.body.reply.id, c.body.reply.id]).size).toBe(1);
    expect(await count(`SELECT count(*)::int AS n FROM chat_messages`)).toBe(3);
  });

  it("asking for a hint again at the same point reuses it; concurrent asks share one call", async () => {
    const chat = await start();
    const id = chat.chat.id;
    const spy = vi.spyOn(chatAi, "hint");
    const [a, b] = await Promise.all([api.post(`/${id}/hint`), api.post(`/${id}/hint`)]);
    const c = await api.post(`/${id}/hint`);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(c.body).toEqual(a.body);
    expect(spy).toHaveBeenCalledTimes(1);
    await send(id, { text: "はい" });
    await api.post(`/${id}/hint`);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("failure logs carry no model or learner text", async () => {
    const chat = await start();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(chatAi, "reply").mockRejectedValueOnce(new SyntaxError("Unexpected token in JSON at 'わたしのひみつ'"));
    await send(chat.chat.id, { text: "わたしのひみつ" });
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain("ひみつ");
    expect(logged).toContain("SyntaxError");
  });
});
