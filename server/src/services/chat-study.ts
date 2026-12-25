import { pool } from "../db/pool.js";
import {
  CHAT_LIMITS, FROM_CHAT_TAG, JlptLevel,
  type ChatAnalysis, type ChatStatsResponse, type ChatStudyArea, type QuickAddItemRequest,
} from "@nihongo/shared";
import { err, logFailure, once, type Result, type StoredAnalysis } from "./chat-common.js";
import { loadStudyAreas } from "./chat-analysis.js";
import { loadRecentMistakes, pickRecurringMistakes } from "./chat-targets.js";
import { createLesson } from "./lessons.js";
import { generateLessonInto } from "./lesson-generate.js";
import { previewQuickItem, quickAddItem } from "./tags.js";

// Live chat 3 (ASC-225): what the learner can do with a finished chat's
// suggestions — turn a study area into a grammar card or a lesson, dismiss
// it, or add a word they were missing — and the chat card on Stats.
//
// Cards made here carry the FROM_CHAT_TAG tag, so the queue introduces them
// ahead of the untagged backlog.

// A card being drafted longer than this is taken to have died with the
// process; the area can be acted on again.
const CREATING_STALE_MS = 5 * 60_000;

// The "From chat" tag's id, created on first use.
export async function fromChatTagId(): Promise<string> {
  await pool.query(
    `INSERT INTO tags (name, description) VALUES ($1, 'Words and grammar added from a live chat')
     ON CONFLICT ((lower(btrim(name)))) DO NOTHING`,
    [FROM_CHAT_TAG],
  );
  const r = await pool.query<{ id: string }>(`SELECT id FROM tags WHERE lower(btrim(name)) = lower($1)`, [FROM_CHAT_TAG]);
  return r.rows[0]!.id;
}

type AreaWithPoint = ChatStudyArea & { gp_title: string | null; gp_meaning: string | null; gp_level: string | null };

async function loadArea(chatId: string, position: number): Promise<AreaWithPoint | null> {
  const r = await pool.query<AreaWithPoint>(
    `SELECT sa.position, sa.grammar_point_id, sa.skill, sa.title, sa.detail, sa.occurrences, sa.status,
            sa.item_id, sa.lesson_id, g.title AS gp_title, g.meaning AS gp_meaning, g.jlpt_level AS gp_level
       FROM chat_study_areas sa LEFT JOIN grammar_points g ON g.id = sa.grammar_point_id
      WHERE sa.chat_id = $1 AND sa.position = $2`,
    [chatId, position],
  );
  return r.rows[0] ?? null;
}

async function areaResult(chatId: string, position: number): Promise<{ study_area: ChatStudyArea }> {
  const all = await loadStudyAreas(chatId);
  return { study_area: all.find((a) => a.position === position)! };
}

// Moves an open area to `to`, once. Returns false when it was already acted on.
async function claim(chatId: string, position: number, to: "creating" | "dismissed"): Promise<boolean> {
  const r = await pool.query(
    `UPDATE chat_study_areas SET status = $3, acted_at = now()
      WHERE chat_id = $1 AND position = $2
        AND (status = 'open' OR (status = 'creating' AND acted_at < now() - make_interval(secs => $4)))`,
    [chatId, position, to, CREATING_STALE_MS / 1000],
  );
  return (r.rowCount ?? 0) > 0;
}

async function reopen(chatId: string, position: number): Promise<void> {
  await pool.query(
    `UPDATE chat_study_areas SET status = 'open', acted_at = NULL WHERE chat_id = $1 AND position = $2 AND status = 'creating'`,
    [chatId, position],
  );
}

const alreadyActed = (a: ChatStudyArea) =>
  err(409, "STUDY_AREA_DONE", `this suggestion was already ${a.status === "dismissed" ? "dismissed" : "acted on"}`,
    { study_area: a });

export type StudyAreaAction = "card" | "lesson" | "dismiss";

export async function actOnStudyArea(
  chatId: string, position: number, action: StudyAreaAction,
): Promise<Result<{ study_area: ChatStudyArea }>> {
  const area = await loadArea(chatId, position);
  if (!area) return err(404, "STUDY_AREA_NOT_FOUND", "suggestion not found");
  const { gp_title: _t, gp_meaning: _m, gp_level: _l, ...plain } = area;

  if (action === "dismiss") {
    if (!(await claim(chatId, position, "dismissed"))) return alreadyActed(plain);
    return { ok: true, ...(await areaResult(chatId, position)) };
  }

  if (!area.grammar_point_id || !area.gp_title) return err(409, "STUDY_AREA_NO_POINT", "this suggestion has no grammar point");

  if (action === "lesson") {
    // Claim first, so two taps make one lesson.
    if (!(await claim(chatId, position, "creating"))) return alreadyActed(plain);
    let id: string;
    try {
      ({ id } = await createLesson({
        mode: "manual", grammar_point_ids: [area.grammar_point_id], jlpt_level: JlptLevel.parse(area.gp_level),
      }));
    } catch (e) {
      await reopen(chatId, position);
      throw e;
    }
    await pool.query(
      `UPDATE chat_study_areas SET status = 'lesson', lesson_id = $3, acted_at = now() WHERE chat_id = $1 AND position = $2`,
      [chatId, position, id],
    );
    void generateLessonInto(id).catch((e) => logFailure("lesson from chat", chatId, e));
    return { ok: true, ...(await areaResult(chatId, position)) };
  }

  // card: draft it with the model, then save it tagged.
  if (!(await claim(chatId, position, "creating"))) return alreadyActed(plain);
  try {
    const draft = await previewQuickItem({ kind: "grammar", input: `${area.gp_title} (${area.gp_meaning ?? ""})`.slice(0, 200) });
    if (draft.kind !== "grammar") throw new Error("expected a grammar draft");
    const { kind: _k, cost_usd: _c, ...fields } = draft;
    const saved = await quickAddItem(await fromChatTagId(), { kind: "grammar", ...fields } satisfies QuickAddItemRequest);
    if (!saved) throw new Error("tag vanished");
    await pool.query(
      `UPDATE chat_study_areas SET status = 'card', item_id = $3, acted_at = now() WHERE chat_id = $1 AND position = $2`,
      [chatId, position, saved.item_id],
    );
    return { ok: true, ...(await areaResult(chatId, position)) };
  } catch (e) {
    logFailure("grammar card from chat", chatId, e);
    await reopen(chatId, position);
    return err(502, "CARD_FAILED", "couldn't make the card; try again");
  }
}

// Adds one of the analysis' missing words as a vocab card, once.
export async function addMissingWord(chatId: string, index: number): Promise<Result<{ item_id: string }>> {
  return once(`word:${chatId}:${index}`, async (): Promise<Result<{ item_id: string }>> => {
    const r = await pool.query<{ analysis: StoredAnalysis | null; analysis_status: string | null }>(
      `SELECT analysis, analysis_status FROM chats WHERE id = $1`, [chatId]);
    const row = r.rows[0];
    if (!row) return err(404, "CHAT_NOT_FOUND", "chat not found");
    const word = row.analysis_status === "done" ? row.analysis?.missing_words[index] : undefined;
    if (!word) return err(404, "WORD_NOT_FOUND", "word not found");
    if (word.item_id) {
      const exists = await pool.query(`SELECT 1 FROM items WHERE id = $1`, [word.item_id]);
      if ((exists.rowCount ?? 0) > 0) return { ok: true, item_id: word.item_id };
    }
    let itemId: string;
    try {
      const draft = await previewQuickItem({ kind: "vocab", input: word.japanese.slice(0, 200) });
      if (draft.kind !== "vocab") throw new Error("expected a vocab draft");
      const { kind: _k, cost_usd: _c, ...fields } = draft;
      const saved = await quickAddItem(await fromChatTagId(), { kind: "vocab", ...fields });
      if (!saved) throw new Error("tag vanished");
      itemId = saved.item_id;
    } catch (e) {
      logFailure("word from chat", chatId, e);
      return err(502, "CARD_FAILED", "couldn't make the card; try again");
    }
    await pool.query(
      `UPDATE chats SET analysis = jsonb_set(analysis, ARRAY['missing_words', $2::text, 'item_id'], to_jsonb($3::text))
        WHERE id = $1`,
      [chatId, String(index), itemId],
    );
    return { ok: true, item_id: itemId };
  });
}

const RATING_CHATS = 5;
const MAX_RATINGS = 6;

// Stats → Live chat: finished chats in the last 30 days, mistake kinds that
// keep coming up, and the latest rating for each grammar area from the last
// few analysed chats.
export async function getChatStats(now: Date = new Date()): Promise<ChatStatsResponse> {
  const n = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM chats
      WHERE status = 'ended' AND ended_at > $1::timestamptz - make_interval(days => $2)`,
    [now, CHAT_LIMITS.study_area_days],
  );
  const mistakes = pickRecurringMistakes(await loadRecentMistakes(now), 3);
  const rated = await pool.query<{ areas: ChatAnalysis["areas"]; analyzed_at: Date }>(
    `SELECT analysis->'areas' AS areas, analyzed_at FROM chats
      WHERE analysis_status = 'done' AND analysis IS NOT NULL
      ORDER BY analyzed_at DESC LIMIT $1`,
    [RATING_CHATS],
  );
  const seen = new Set<string>();
  const grammar_ratings: ChatStatsResponse["grammar_ratings"] = [];
  for (const row of rated.rows) {
    for (const a of row.areas ?? []) {
      const key = a.area.trim().toLowerCase();
      if (seen.has(key) || grammar_ratings.length >= MAX_RATINGS) continue;
      seen.add(key);
      grammar_ratings.push({ area: a.area, rating: a.rating, note: a.note, rated_at: row.analyzed_at.toISOString() });
    }
  }
  return {
    chats_30d: n.rows[0]?.n ?? 0,
    recurring_mistakes: mistakes.map(({ kind, count, original, correction }) => ({ kind, count, original, correction })),
    grammar_ratings,
  };
}
