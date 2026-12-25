import { pool } from "../db/pool.js";
import {
  CHAT_LIMITS, CHAT_SCENARIOS, JlptLevel, sanitizeRuby, type ChatScenarioId,
  type AnalyzeChatResponse, type ChatCardResult, type ChatHintResponse, type ChatHintSuggestion, type ChatHomeResponse,
  type ChatMistake, type ChatTranslateResponse, type ChatView, type EndChatResponse, type SendChatMessageResponse,
} from "@nihongo/shared";
import { toRubyHtml, type Usage } from "@nihongo/gen";
import { chooseChatTargets } from "./chat-targets.js";
import {
  CHAT_COLS, addUsage, briefOf, chatAi, err, loadChat, loadMessages, logFailure, once, toMessage, toSummary, turnsOf,
  usageOf, withTx, type ChatRow, type Db, type MessageRow, type Result,
} from "./chat-common.js";
import { claimAnalysis, launchAnalysis, loadAnalysis, loadStudyAreas } from "./chat-analysis.js";

export { chatAi, type ChatError } from "./chat-common.js";

// Live chat (ASC-224): start a chat, view it, send a message and get the
// partner's reply, ask for a hint, translate a line, end it. Ending starts
// the judge's analysis in the background (chat-analysis.ts), which moves the
// chat's cards; an empty chat is discarded instead.
//
// Ordering rules that make the chat safe to retry:
// - The learner's message is committed before the partner is asked, so a
//   failed reply keeps it. Resending the same client_id reuses that row, and
//   returns the stored reply if there is one.
// - One model call per thing at a time: concurrent requests for the same
//   reply, hint or translation share one in-flight call (the app runs as a
//   single process). Hints are cached per point in the conversation.
// - The reply is stored only if, under the chat's row lock, the chat is
//   still active and the learner message is still the last one. A reply that
//   arrives after the chat ended is dropped; a duplicate request returns the
//   reply that was already stored.

async function buildView(c: ChatRow, db: Db = pool): Promise<ChatView> {
  const messages = await loadMessages(c.id, db);
  const cards = await db.query<ChatCardResult>(
    `SELECT item_id, skill, word, outcome, effect FROM chat_card_results WHERE chat_id = $1 ORDER BY skill DESC, word`,
    [c.id],
  );
  const mistakes = await db.query<Omit<ChatMistake, "id" | "message_id"> & { id: string; message_id: string }>(
    `SELECT id, message_id, kind, original, correction, explanation
       FROM chat_mistakes WHERE chat_id = $1 ORDER BY id`,
    [c.id],
  );
  const last = messages[messages.length - 1];
  return {
    chat: toSummary(c),
    messages: messages.map(toMessage),
    cards: cards.rows,
    mistakes: mistakes.rows.map((m) => ({ ...m, id: Number(m.id), message_id: Number(m.message_id) })),
    analysis: loadAnalysis(c),
    study_areas: await loadStudyAreas(c.id, db),
    awaiting_reply: c.status === "active" && last?.role === "learner",
    learner_messages_left: Math.max(0, CHAT_LIMITS.max_learner_messages - c.learner_message_count),
  };
}

export async function getChatView(id: string): Promise<ChatView | null> {
  const c = await loadChat(id);
  return c ? buildView(c) : null;
}

export async function getActiveChat(): Promise<ChatView | null> {
  const r = await pool.query<{ id: string }>(`SELECT id FROM chats WHERE status = 'active' LIMIT 1`);
  return r.rows[0] ? getChatView(r.rows[0].id) : null;
}

export async function getChatHome(): Promise<ChatHomeResponse> {
  const lvl = await pool.query<{ jlpt_level: string }>(`SELECT jlpt_level FROM app_settings LIMIT 1`);
  const active = await pool.query<ChatRow>(`SELECT ${CHAT_COLS} FROM chats c WHERE c.status = 'active' LIMIT 1`);
  const recent = await pool.query<ChatRow>(
    `SELECT ${CHAT_COLS} FROM chats c WHERE c.status = 'ended' ORDER BY c.ended_at DESC LIMIT 5`,
  );
  return {
    jlpt_level: JlptLevel.catch("N5").parse(lvl.rows[0]?.jlpt_level),
    scenarios: CHAT_SCENARIOS.map(({ id, title, description }) => ({ id, title, description })),
    active: active.rows[0] ? toSummary(active.rows[0]) : null,
    recent: recent.rows.map(toSummary),
  };
}

// Stores a partner line after `afterPosition` — only if the chat is still
// active and nothing has been added since. Returns the stored line, the line
// a concurrent request already stored there, or a reason it was dropped.
async function storeReply(
  chatId: string, afterPosition: number, text: string, usage: Usage,
): Promise<Result<{ reply: MessageRow; chat: ChatRow }>> {
  const ruby = sanitizeRuby(await toRubyHtml(text));
  return withTx(async (db) => {
    const c = await loadChat(chatId, db, true);
    // The call was made, so its cost counts even when the reply is dropped.
    await addUsage(chatId, usage, db);
    if (!c) return err(404, "CHAT_NOT_FOUND", "chat not found");
    if (c.status !== "active") return err(409, "CHAT_ENDED", "the chat ended before the reply arrived");
    const next = await db.query<MessageRow>(
      `SELECT id, position, role, text, text_ruby, english, client_id, created_at
         FROM chat_messages WHERE chat_id = $1 AND position > $2 ORDER BY position LIMIT 1`,
      [chatId, afterPosition],
    );
    const existing = next.rows[0];
    if (existing) {
      if (existing.role === "partner") return { ok: true, reply: existing, chat: c };
      return err(409, "REPLY_SUPERSEDED", "a newer message was sent; reply to that one instead");
    }
    const ins = await db.query<MessageRow>(
      `INSERT INTO chat_messages (chat_id, position, role, text, text_ruby)
       VALUES ($1, $2, 'partner', $3, $4)
       RETURNING id, position, role, text, text_ruby, english, client_id, created_at`,
      [chatId, afterPosition + 1, text, ruby],
    );
    return { ok: true, reply: ins.rows[0]!, chat: c };
  });
}

export async function startChat(scenario: ChatScenarioId, now: Date = new Date()): Promise<Result<{ chat: ChatView }>> {
  const lvl = await pool.query<{ jlpt_level: string }>(`SELECT jlpt_level FROM app_settings LIMIT 1`);
  const level = JlptLevel.catch("N5").parse(lvl.rows[0]?.jlpt_level);
  const targets = await chooseChatTargets(now);

  const chatId = await withTx(async (db) => {
    // The partial unique index allows one active chat; a concurrent start
    // loses here and inserts nothing.
    const ins = await db.query<{ id: string }>(
      `INSERT INTO chats (scenario, jlpt_level, targets, started_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING RETURNING id`,
      [scenario, level, JSON.stringify(targets), now],
    );
    const id = ins.rows[0]?.id;
    if (!id) return null;
    for (const c of targets.cards) {
      await db.query(
        `INSERT INTO chat_card_results (chat_id, item_id, skill, word) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING`,
        [id, c.item_id, c.skill, c.word],
      );
    }
    return id;
  });
  if (!chatId) {
    const active = await pool.query<{ id: string }>(`SELECT id FROM chats WHERE status = 'active' LIMIT 1`);
    return err(409, "CHAT_ACTIVE", "a chat is already active", { chat_id: active.rows[0]?.id ?? null });
  }

  // The partner opens. If that fails the chat still starts; the learner can
  // speak first.
  const c = (await loadChat(chatId))!;
  try {
    const gen = await chatAi.reply({ brief: briefOf(c), turns: [] });
    await storeReply(chatId, -1, gen.reply, gen.usage);
  } catch (e) {
    await addUsage(chatId, usageOf(e));
    logFailure("opening", chatId, e);
  }
  return { ok: true, chat: await buildView((await loadChat(chatId))!) };
}

export async function sendMessage(
  chatId: string, input: { text: string; client_id: string },
): Promise<Result<SendChatMessageResponse>> {
  // 1. Store the learner's message (or find the one being resent).
  const stored = await withTx(async (db): Promise<Result<{ learner: MessageRow; replied: MessageRow | null; chat: ChatRow }>> => {
    const c = await loadChat(chatId, db, true);
    if (!c) return err(404, "CHAT_NOT_FOUND", "chat not found");
    const messages = await loadMessages(chatId, db);
    const i = messages.findIndex((m) => m.role === "learner" && m.client_id === input.client_id);
    if (i >= 0) {
      const next = messages[i + 1];
      return { ok: true, learner: messages[i]!, replied: next?.role === "partner" ? next : null, chat: c };
    }
    if (c.status !== "active") return err(409, "CHAT_ENDED", "this chat has ended");
    if (c.learner_message_count >= CHAT_LIMITS.max_learner_messages) {
      return err(409, "CHAT_LIMIT", "this chat has reached its message limit");
    }
    const last = messages[messages.length - 1];
    const ins = await db.query<MessageRow>(
      `INSERT INTO chat_messages (chat_id, position, role, text, client_id)
       VALUES ($1, $2, 'learner', $3, $4)
       RETURNING id, position, role, text, text_ruby, english, client_id, created_at`,
      [chatId, (last?.position ?? -1) + 1, input.text, input.client_id],
    );
    return { ok: true, learner: ins.rows[0]!, replied: null, chat: { ...c, learner_message_count: c.learner_message_count + 1 } };
  });
  if (!stored.ok) return stored;
  const { learner } = stored;

  const respond = async (reply: MessageRow): Promise<SendChatMessageResponse> => {
    const c = (await loadChat(chatId))!;
    const learnerCount = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM chat_messages WHERE chat_id = $1 AND role = 'learner' AND position <= $2`,
      [chatId, learner.position],
    );
    return {
      learner: toMessage(learner),
      reply: toMessage(reply),
      chat: toSummary(c),
      at_limit: learnerCount.rows[0]!.n >= CHAT_LIMITS.max_learner_messages,
    };
  };
  if (stored.replied) return { ok: true, ...(await respond(stored.replied)) };
  if (stored.chat.status !== "active") return err(409, "CHAT_ENDED", "this chat has ended");

  // 2. Ask the partner (outside any transaction) and store the reply if it
  // still belongs. Concurrent resends of this message share the one call.
  const saved = await once(`reply:${learner.id}`, async (): Promise<Result<{ reply: MessageRow; chat: ChatRow }>> => {
    const transcript = (await loadMessages(chatId)).filter((m) => m.position <= learner.position);
    let gen: { reply: string; usage: Usage };
    try {
      gen = await chatAi.reply({ brief: briefOf(stored.chat), turns: turnsOf(transcript) });
    } catch (e) {
      await addUsage(chatId, usageOf(e));
      logFailure("reply", chatId, e);
      return err(502, "REPLY_FAILED", "the partner couldn't reply; send the message again to retry",
        { learner: toMessage(learner) });
    }
    return storeReply(chatId, learner.position, gen.reply, gen.usage);
  });
  if (!saved.ok) return saved;
  return { ok: true, ...(await respond(saved.reply)) };
}

type HintCache = { messages: number; suggestions: ChatHintSuggestion[] };

// One hint per point in the conversation: the suggestions are kept on the
// chat with the transcript length they were made for, so asking again before
// anything new is said costs nothing, and concurrent asks share one call.
export async function getHint(chatId: string): Promise<Result<ChatHintResponse>> {
  const c = await loadChat(chatId);
  if (!c) return err(404, "CHAT_NOT_FOUND", "chat not found");
  if (c.status !== "active") return err(409, "CHAT_ENDED", "this chat has ended");
  const messages = await loadMessages(chatId);
  const cached = await pool.query<{ hint_cache: HintCache | null }>(`SELECT hint_cache FROM chats WHERE id = $1`, [chatId]);
  const hit = cached.rows[0]?.hint_cache;
  if (hit && hit.messages === messages.length) return { ok: true, suggestions: hit.suggestions };

  return once(`hint:${chatId}:${messages.length}`, async (): Promise<Result<ChatHintResponse>> => {
    try {
      const gen = await chatAi.hint({ brief: briefOf(c), turns: turnsOf(messages) });
      await addUsage(chatId, gen.usage);
      const suggestions = await Promise.all(gen.suggestions.map(async (s) => ({
        text: s.jp, text_ruby: sanitizeRuby(await toRubyHtml(s.jp)), english: s.en,
      })));
      const cache: HintCache = { messages: messages.length, suggestions };
      await pool.query(`UPDATE chats SET hint_cache = $2 WHERE id = $1`, [chatId, JSON.stringify(cache)]);
      // Kept so the analysis can tell a line copied from a hint (ASC-225).
      await pool.query(
        `INSERT INTO chat_hint_log (chat_id, at_messages, suggestions) VALUES ($1, $2, $3)`,
        [chatId, messages.length, suggestions.map((x) => x.text)],
      );
      return { ok: true, suggestions };
    } catch (e) {
      await addUsage(chatId, usageOf(e));
      logFailure("hint", chatId, e);
      return err(502, "HINT_FAILED", "couldn't get a hint; try again");
    }
  });
}

const CONTEXT_LINES = 4;

export async function translateMessage(chatId: string, messageId: number): Promise<Result<ChatTranslateResponse>> {
  const c = await loadChat(chatId);
  if (!c) return err(404, "CHAT_NOT_FOUND", "chat not found");
  const messages = await loadMessages(chatId);
  const i = messages.findIndex((m) => Number(m.id) === messageId);
  const m = messages[i];
  if (!m) return err(404, "MESSAGE_NOT_FOUND", "message not found");
  if (m.english) return { ok: true, message_id: messageId, english: m.english };
  return once(`translate:${m.id}`, async (): Promise<Result<ChatTranslateResponse>> => {
  try {
    const gen = await chatAi.translate({
      scenario: briefOf(c).scenario,
      line: m.text,
      context: turnsOf(messages.slice(Math.max(0, i - CONTEXT_LINES), i)),
    });
    await addUsage(chatId, gen.usage);
    // Two requests at once: the first translation stored wins.
    const r = await pool.query<{ english: string }>(
      `UPDATE chat_messages SET english = coalesce(english, $2) WHERE id = $1 RETURNING english`,
      [m.id, gen.english],
    );
    return { ok: true, message_id: messageId, english: r.rows[0]?.english ?? gen.english };
  } catch (e) {
    await addUsage(chatId, usageOf(e));
    logFailure("translate", chatId, e);
    return err(502, "TRANSLATE_FAILED", "couldn't translate that line; try again");
  }
  });
}

// End tapped. Idempotent: an ended chat keeps its first ended_at and never
// starts a second analysis. A reply still in flight is dropped when it
// arrives. A chat with no learner messages is discarded: deleted, no model
// call. Otherwise the analysis is claimed in the same transaction that ends
// the chat, and runs in the background.
export async function endChat(chatId: string, now: Date = new Date()): Promise<Result<EndChatResponse>> {
  const ended = await withTx(async (db) => {
    const c = await loadChat(chatId, db, true);
    if (!c) return null;
    if (c.status === "active" && c.learner_message_count === 0) {
      await db.query(`DELETE FROM chats WHERE id = $1`, [chatId]);
      return { chat: { ...c, status: "ended" as const, ended_at: now }, discarded: true, attempt: null };
    }
    let attempt: string | null = null;
    if (c.status === "active") {
      await db.query(
        `UPDATE chats SET status = 'ended', ended_at = $2, hint_cache = NULL WHERE id = $1`, [chatId, now]);
      const claim = await claimAnalysis(chatId, now, db);
      if (claim.ok) attempt = claim.attempt;
    }
    return { chat: (await loadChat(chatId, db))!, discarded: false, attempt };
  });
  if (!ended) return err(404, "CHAT_NOT_FOUND", "chat not found");
  if (ended.discarded) {
    return {
      ok: true, discarded: true, chat: toSummary(ended.chat), cards: [], mistakes: [], study_areas: [],
      analysis: null, counts_for_streak: false,
    };
  }
  if (ended.attempt) launchAnalysis(chatId, ended.attempt, now);
  const view = await buildView(ended.chat);
  return {
    ok: true,
    discarded: false,
    chat: view.chat,
    cards: view.cards,
    mistakes: view.mistakes,
    study_areas: view.study_areas.slice(0, CHAT_LIMITS.max_study_areas),
    analysis: view.analysis,
    counts_for_streak: ended.chat.learner_message_count >= CHAT_LIMITS.min_learner_messages_for_streak,
  };
}

const CLAIM_ERRORS: Record<string, [number, string]> = {
  CHAT_NOT_FOUND: [404, "chat not found"],
  CHAT_ACTIVE: [409, "end the chat first"],
  ANALYSIS_DONE: [409, "this chat has already been analysed"],
  ANALYSIS_RUNNING: [409, "the analysis is still running"],
  NOTHING_TO_ANALYZE: [409, "this chat has no learner messages"],
};

// Retry a failed (or stuck) analysis.
export async function analyzeChat(chatId: string, now: Date = new Date()): Promise<Result<AnalyzeChatResponse>> {
  const claim = await claimAnalysis(chatId, now);
  if (!claim.ok) {
    const [status, message] = CLAIM_ERRORS[claim.code]!;
    return err(status, claim.code, message);
  }
  launchAnalysis(chatId, claim.attempt, now);
  return { ok: true, analysis: loadAnalysis((await loadChat(chatId))!, now)! };
}
