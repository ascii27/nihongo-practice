import type { PoolClient } from "pg";
import { pool } from "../db/pool.js";
import {
  CHAT_LIMITS, type ChatAnalysis, type ChatCardOutcome, type ChatCardResult, type ChatStudyArea,
} from "@nihongo/shared";
import { normalizeQuote, type ChatJudgement, type JudgeGrammarPoint, type JudgeTurn, type Usage } from "@nihongo/gen";
import { nextState } from "./leitner.js";
import {
  addUsage, briefOf, chatAi, loadChat, loadMessages, logFailure, usageOf, withTx,
  type ChatRow, type Db, type StoredAnalysis,
} from "./chat-common.js";

// Live chat 3 (ASC-225): the judge's read of a finished chat, and what it
// does to the review schedule.
//
// End starts the analysis in the background; POST /:id/analyze retries one
// that failed or has been running for CHAT_LIMITS.analysis_stuck_minutes.
// Each run claims a fresh chats.analysis_attempt; the judge is called outside
// any transaction, then everything lands in ONE transaction under the chat's
// row lock, and only if the chat is still 'running' with that same attempt:
// card outcomes and moves, the review rows they log, the mistakes, the study
// areas and the saved analysis. So a failed run moves nothing, ending twice
// starts one run, and of two racing runs only the latest claim commits.
//
// How a card moves (planMove):
//
//   outcome          card is due                  card isn't due
//   used             up one box, normal interval   no change
//   misused          stays due, same box           due now, same box
//   copied/unclear   no change                     no change
//
// - Misuse never raises total_missed (and a chat never touches total_reviews
//   or total_missed at all), so a chat can't suspend a card.
// - Cards never drilled (total_reviews = 0), suspended or deleted don't move.
// - Cards that share a word (same skill, width/space-insensitive) move once:
//   the due one, else the one in the lowest box.
// - Review rows carry chat_id and free_practice = true, so the daily target,
//   the streak, stats and the Eva feed leave them out.

const STUCK_MS = CHAT_LIMITS.analysis_stuck_minutes * 60_000;
// The judge gives up before the run would count as stuck.
const JUDGE_TIMEOUT_MS = STUCK_MS - 60_000;

// ---------- pure rules ----------

export type MoveState = {
  item_id: string;
  box: number;
  next_review_at: Date;
  last_reviewed_at: Date | null;
  total_reviews: number;
  total_missed: number;
  suspended: boolean;
};

export type CardEffect = NonNullable<ChatCardResult["effect"]>;

export type Move = {
  effect: CardEffect;
  // The new schedule, when it changes.
  next?: { box: number; next_review_at: Date; last_reviewed_at: Date | null };
  // The review row to log, when the chat counts as a grade.
  review?: "got_it" | "missed";
};

export const decisive = (o: ChatCardOutcome): o is "used" | "misused" => o === "used" || o === "misused";

// The movement table, for one card that is allowed to move.
export function planMove(outcome: ChatCardOutcome, s: MoveState | null, now: Date): Move {
  if (!decisive(outcome)) return { effect: "none" };
  if (!s || s.suspended || s.total_reviews <= 0) return { effect: "skipped" };
  const due = s.next_review_at.getTime() <= now.getTime();
  if (outcome === "used") {
    if (!due) return { effect: "none" };
    const n = nextState(s, "got_it", now);
    return { effect: "promoted", next: { box: n.box, next_review_at: n.next_review_at, last_reviewed_at: now }, review: "got_it" };
  }
  if (due) return { effect: "kept_due", review: "missed" };
  return {
    effect: "made_due",
    next: { box: s.box, next_review_at: now, last_reviewed_at: s.last_reviewed_at },
    review: "missed",
  };
}

// Of the cards sharing a word, the one that moves: due first, then the lowest
// box, then the chat's own card, then a stable order. Suspended and
// never-drilled cards aren't candidates.
export function chooseMover(cands: MoveState[], now: Date, preferred: Set<string> = new Set()): MoveState | null {
  const ok = cands.filter((c) => !c.suspended && c.total_reviews > 0);
  const due = (c: MoveState) => c.next_review_at.getTime() <= now.getTime();
  ok.sort((a, b) =>
    Number(due(b)) - Number(due(a))
    || a.box - b.box
    || Number(preferred.has(b.item_id)) - Number(preferred.has(a.item_id))
    || a.item_id.localeCompare(b.item_id));
  return ok[0] ?? null;
}

// The key cards share a word on: width-, space- and wave-dash-insensitive.
// Mirrored in SQL by WORD_KEY_SQL.
export const wordKey = (w: string): string => normalizeQuote(w).replace(/[~〜]/g, "");

const WORD_KEY_SQL = `regexp_replace(normalize(coalesce(CASE WHEN i.skill = 'vocab' THEN i.prompt->>'target'
  ELSE i.prompt->>'pattern' END, ''), NFKC), '[[:space:]〜~]', '', 'g')`;

// The outcome a card gets from its verdict: a line copied from a hint shown
// just before it isn't the learner's own, so it counts for nothing.
export function outcomeOf(
  verdict: { outcome: "used" | "misused" | "unclear"; position: number; quote: string } | undefined,
  hintsAt: (position: number) => string[],
): ChatCardOutcome {
  if (!verdict) return "unused";
  const q = normalizeQuote(verdict.quote);
  if (q && hintsAt(verdict.position).some((h) => normalizeQuote(h).includes(q))) return "copied";
  return verdict.outcome;
}

// A word group's outcome: a misuse anywhere outweighs a correct use.
export function groupOutcome(outcomes: Array<"used" | "misused">): "used" | "misused" {
  return outcomes.includes("misused") ? "misused" : "used";
}

// ---------- the background run ----------

// Runs in flight in this process, so tests (and a second End) can wait.
const running = new Map<string, Promise<void>>();

export function analysisSettled(chatId: string): Promise<void> {
  return running.get(chatId) ?? Promise.resolve();
}

export async function allAnalysesSettled(): Promise<void> {
  await Promise.all([...running.values()]);
}

// Fire-and-forget: the run never throws; a failure is recorded on the chat.
export function launchAnalysis(chatId: string, attempt: string, now: Date = new Date()): void {
  const p = runAnalysis(chatId, attempt, now)
    .catch((e) => logFailure("analysis", chatId, e))
    .finally(() => { if (running.get(chatId) === p) running.delete(chatId); });
  running.set(chatId, p);
}

// A run counts as failed once it has been going too long.
export function effectiveStatus(c: Pick<ChatRow, "analysis_status" | "analysis_started_at">, now: Date = new Date()): ChatAnalysis["status"] | null {
  if (c.analysis_status === "running" && c.analysis_started_at
      && now.getTime() - c.analysis_started_at.getTime() >= STUCK_MS) return "failed";
  return c.analysis_status;
}

export type ClaimResult = { ok: true; attempt: string } | { ok: false; code: "CHAT_NOT_FOUND" | "CHAT_ACTIVE" | "ANALYSIS_DONE" | "ANALYSIS_RUNNING" | "NOTHING_TO_ANALYZE" };

// Takes the right to run an analysis: an ended chat whose analysis never ran,
// failed, or is stuck. The row lock makes two retries at once claim once.
export async function claimAnalysis(chatId: string, now: Date = new Date(), db?: Db): Promise<ClaimResult> {
  const go = async (tx: Db): Promise<ClaimResult> => {
    const c = await loadChat(chatId, tx, true);
    if (!c) return { ok: false, code: "CHAT_NOT_FOUND" };
    if (c.status === "active") return { ok: false, code: "CHAT_ACTIVE" };
    if (c.learner_message_count === 0) return { ok: false, code: "NOTHING_TO_ANALYZE" };
    const st = effectiveStatus(c, now);
    if (st === "done") return { ok: false, code: "ANALYSIS_DONE" };
    if (st === "running") return { ok: false, code: "ANALYSIS_RUNNING" };
    const r = await tx.query<{ attempt: string }>(
      `UPDATE chats SET analysis_status = 'running', analysis_started_at = $2, analysis_attempt = gen_random_uuid()
        WHERE id = $1 RETURNING analysis_attempt AS attempt`,
      [chatId, now],
    );
    return { ok: true, attempt: r.rows[0]!.attempt };
  };
  return db ? go(db) : withTx(go);
}

async function markFailed(chatId: string, attempt: string, usage: Usage): Promise<void> {
  await withTx(async (db) => {
    await addUsage(chatId, usage, db);
    await db.query(
      `UPDATE chats SET analysis_status = 'failed'
        WHERE id = $1 AND analysis_attempt = $2 AND analysis_status = 'running'`,
      [chatId, attempt],
    );
  });
}

type CatalogPoint = JudgeGrammarPoint & { id: string };

// Catalog points at or below the chat's level (N5 is the lowest).
async function grammarCatalog(level: string, db: Db = pool): Promise<CatalogPoint[]> {
  const r = await db.query<CatalogPoint>(
    `SELECT id, slug, title, meaning FROM grammar_points
      WHERE substr(jlpt_level, 2)::int >= substr($1, 2)::int
      ORDER BY jlpt_level DESC, sort_order`,
    [level],
  );
  return r.rows;
}

async function runAnalysis(chatId: string, attempt: string, now: Date): Promise<void> {
  const c = await loadChat(chatId);
  if (!c) return;
  const messages = await loadMessages(chatId);
  const transcript: JudgeTurn[] = messages.map((m) => ({ position: m.position, role: m.role, text: m.text }));
  const catalog = await grammarCatalog(c.jlpt_level);

  let judgement: ChatJudgement;
  let usage: Usage;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), JUDGE_TIMEOUT_MS);
  try {
    const out = await chatAi.judge({
      brief: briefOf(c), transcript,
      grammar_points: catalog.map(({ slug, title, meaning }) => ({ slug, title, meaning })),
      signal: ac.signal,
    });
    judgement = out.judgement;
    usage = out.usage;
  } catch (e) {
    logFailure("judge", chatId, e);
    await markFailed(chatId, attempt, usageOf(e));
    return;
  } finally {
    clearTimeout(timer);
  }

  try {
    const committed = await withTx((db) => commitAnalysis(db, {
      chatId, attempt, now, judgement, usage, catalog,
      messageIds: new Map(messages.map((m) => [m.position, m.id])),
    }));
    // Superseded by a newer attempt: its cost still counts.
    if (!committed) await addUsage(chatId, usage);
  } catch (e) {
    logFailure("analysis commit", chatId, e);
    await markFailed(chatId, attempt, usage);
  }
}

type CardRow = { item_id: string; skill: "vocab" | "grammar"; word: string };

// Everything the analysis writes, in the caller's transaction. False (and
// nothing written) when this attempt no longer owns the run.
async function commitAnalysis(db: PoolClient, a: {
  chatId: string; attempt: string; now: Date; judgement: ChatJudgement; usage: Usage;
  catalog: CatalogPoint[]; messageIds: Map<number, string>;
}): Promise<boolean> {
  const { chatId, now, judgement: j } = a;
  const own = await db.query<{ jlpt_level: string }>(
    `SELECT jlpt_level FROM chats
      WHERE id = $1 AND analysis_attempt = $2 AND analysis_status = 'running' FOR UPDATE`,
    [chatId, a.attempt],
  );
  const level = own.rows[0]?.jlpt_level;
  if (!level) return false;
  await addUsage(chatId, a.usage, db);

  // 1. Outcomes per card.
  const hints = await db.query<{ at_messages: number; suggestions: string[] }>(
    `SELECT at_messages, suggestions FROM chat_hint_log WHERE chat_id = $1`, [chatId]);
  const hintsAt = (p: number) => hints.rows.filter((h) => h.at_messages === p).flatMap((h) => h.suggestions);
  const cards = (await db.query<CardRow>(
    `SELECT item_id, skill, word FROM chat_card_results WHERE chat_id = $1`, [chatId])).rows;
  const verdicts = new Map(j.verdicts.map((v) => [v.item_id, v]));
  const outcome = new Map(cards.map((c) => [c.item_id, outcomeOf(verdicts.get(c.item_id), hintsAt)]));
  const effect = new Map<string, CardEffect>(cards.map((c) => [c.item_id, "none"]));

  // 2. Moves, one per word.
  const groups = new Map<string, CardRow[]>();
  for (const c of cards) {
    const k = `${c.skill}:${wordKey(c.word)}`;
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  for (const group of groups.values()) {
    const decided = group.filter((c) => decisive(outcome.get(c.item_id)!));
    if (decided.length === 0) continue;
    const o = groupOutcome(decided.map((c) => outcome.get(c.item_id) as "used" | "misused"));
    const verdict = verdicts.get(decided.find((c) => outcome.get(c.item_id) === o)!.item_id)!;
    const { skill, word } = group[0]!;
    const key = wordKey(word);
    const cands = key ? (await db.query<MoveState>(
      `SELECT rs.item_id, rs.box, rs.next_review_at, rs.last_reviewed_at, rs.total_reviews, rs.total_missed, rs.suspended
         FROM items i JOIN review_state rs ON rs.item_id = i.id
        WHERE i.skill = $1 AND ${WORD_KEY_SQL} = $2
        ORDER BY rs.item_id
        FOR UPDATE OF rs`,
      [skill, key],
    )).rows : [];
    const mover = chooseMover(cands, now, new Set(group.map((c) => c.item_id)));
    for (const c of decided) effect.set(c.item_id, "skipped");
    if (!mover) continue;
    const move = planMove(o, mover, now);
    if (group.some((c) => c.item_id === mover.item_id)) effect.set(mover.item_id, move.effect);
    if (move.next) {
      await db.query(
        `UPDATE review_state SET box = $2, next_review_at = $3, last_reviewed_at = $4 WHERE item_id = $1`,
        [mover.item_id, move.next.box, move.next.next_review_at, move.next.last_reviewed_at],
      );
    }
    if (move.review) {
      await db.query(
        `INSERT INTO reviews (item_id, reviewed_at, result, box_before, box_after, answer_given, free_practice,
                              total_reviews, total_missed, suspended, chat_id)
         VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8, $9, $10)`,
        [mover.item_id, now, move.review, mover.box, move.next?.box ?? mover.box, verdict.quote.slice(0, 200),
         mover.total_reviews, mover.total_missed, mover.suspended, chatId],
      );
    }
  }
  for (const c of cards) {
    const v = verdicts.get(c.item_id);
    await db.query(
      `UPDATE chat_card_results SET outcome = $3, effect = $4, message_id = $5 WHERE chat_id = $1 AND item_id = $2`,
      [chatId, c.item_id, outcome.get(c.item_id), effect.get(c.item_id),
       v ? a.messageIds.get(v.position) ?? null : null],
    );
  }

  // 3. Mistakes, tagged with the grammar point they are about.
  const pointBySlug = new Map(a.catalog.map((p) => [p.slug, p.id]));
  await db.query(`DELETE FROM chat_mistakes WHERE chat_id = $1`, [chatId]);
  for (const m of j.corrections) {
    const messageId = a.messageIds.get(m.position);
    if (!messageId) continue;
    await db.query(
      `INSERT INTO chat_mistakes (chat_id, message_id, kind, original, correction, explanation, grammar_point_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [chatId, messageId, m.kind, m.quote, m.correction, m.explanation,
       m.grammar_point ? pointBySlug.get(m.grammar_point) ?? null : null, now],
    );
  }

  // 4. Study areas.
  await db.query(`DELETE FROM chat_study_areas WHERE chat_id = $1`, [chatId]);
  const areas = await suggestStudyAreas(db, chatId, level, now);
  for (const [i, s] of areas.entries()) {
    await db.query(
      `INSERT INTO chat_study_areas (chat_id, position, skill, title, detail, grammar_point_id, occurrences)
       VALUES ($1, $2, 'grammar', $3, $4, $5, $6)`,
      [chatId, i, s.title, `${s.meaning}. Came up ${s.occurrences} times in your chats in the last ${CHAT_LIMITS.study_area_days} days.`,
       s.id, s.occurrences],
    );
  }

  // 5. The saved analysis.
  const stored: StoredAnalysis = {
    summary: j.summary,
    areas: j.areas,
    missing_words: j.missing_words.map((w) => ({ ...w, item_id: null })),
  };
  await db.query(
    `UPDATE chats SET analysis_status = 'done', analysis = $2, analyzed_at = $3 WHERE id = $1`,
    [chatId, JSON.stringify(stored), now],
  );
  return true;
}

type Suggestion = { id: string; title: string; meaning: string; occurrences: number };

// Grammar points from this chat's mistakes that came up at least
// study_area_min_occurrences times in 30 days, at or below the chat's level,
// with no grammar card or lesson yet. A dismissed one needs that many new
// occurrences since it was dismissed. Most frequent first, at most 2.
//
// "Has a grammar card": a card made from an earlier suggestion that still
// exists, a lesson built on the point, or a grammar card whose pattern is one
// of the point's forms (the catalog writes alternatives as A・B).
export async function suggestStudyAreas(db: Db, chatId: string, level: string, now: Date): Promise<Suggestion[]> {
  const normp = (x: string) => `regexp_replace(normalize(coalesce(${x}, ''), NFKC), '[[:space:]〜~]', '', 'g')`;
  const r = await db.query<Suggestion>(
    `WITH recent AS (
       SELECT m.grammar_point_id AS gp, m.created_at
         FROM chat_mistakes m
        WHERE m.grammar_point_id IS NOT NULL
          AND m.created_at > $3::timestamptz - make_interval(days => $4)
          AND m.created_at <= $3
     ),
     dismissed AS (
       SELECT grammar_point_id AS gp, max(acted_at) AS at
         FROM chat_study_areas WHERE status = 'dismissed' AND grammar_point_id IS NOT NULL
        GROUP BY grammar_point_id
     )
     SELECT g.id, g.title, g.meaning, count(*)::int AS occurrences
       FROM recent JOIN grammar_points g ON g.id = recent.gp
       LEFT JOIN dismissed d ON d.gp = g.id
      WHERE substr(g.jlpt_level, 2)::int >= substr($2, 2)::int
        AND EXISTS (SELECT 1 FROM chat_mistakes m WHERE m.chat_id = $1 AND m.grammar_point_id = g.id)
        AND (d.at IS NULL OR recent.created_at > d.at)
        AND NOT EXISTS (
          SELECT 1 FROM chat_study_areas sa JOIN items i ON i.id = sa.item_id
           WHERE sa.grammar_point_id = g.id AND sa.status = 'card')
        AND NOT EXISTS (
          SELECT 1 FROM lessons l WHERE g.id = ANY(l.grammar_point_ids) AND l.status <> 'failed')
        AND NOT EXISTS (
          SELECT 1 FROM items i
           WHERE i.skill = 'grammar'
             AND ${normp("i.prompt->>'pattern'")} <> ''
             AND ${normp("i.prompt->>'pattern'")} IN (
               SELECT ${normp("f")} FROM unnest(string_to_array(g.title, '・')) AS f))
      GROUP BY g.id, g.title, g.meaning, g.jlpt_level, g.sort_order
     HAVING count(*) >= $5
      ORDER BY count(*) DESC, g.jlpt_level DESC, g.sort_order
      LIMIT $6`,
    [chatId, level, now, CHAT_LIMITS.study_area_days, CHAT_LIMITS.study_area_min_occurrences, CHAT_LIMITS.max_study_areas],
  );
  return r.rows;
}

// ---------- reading it back ----------

export function loadAnalysis(c: ChatRow, now: Date = new Date()): ChatAnalysis | null {
  const status = effectiveStatus(c, now);
  if (!status) return null;
  const a = status === "done" ? c.analysis : null;
  return {
    status,
    summary: a?.summary ?? null,
    areas: a?.areas ?? [],
    missing_words: a?.missing_words ?? [],
  };
}

type AreaRow = Omit<ChatStudyArea, "skill"> & { skill: ChatStudyArea["skill"] };

export async function loadStudyAreas(chatId: string, db: Db = pool): Promise<ChatStudyArea[]> {
  const r = await db.query<AreaRow>(
    `SELECT position, grammar_point_id, skill, title, detail, occurrences, status, item_id, lesson_id
       FROM chat_study_areas WHERE chat_id = $1 ORDER BY position`,
    [chatId],
  );
  return r.rows;
}
