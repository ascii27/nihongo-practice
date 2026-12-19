import { pool } from "../db/pool.js";
import {
  SceneContent, SCENE_MIN_WORDS,
  type SceneAttemptRequest, type SceneProgress, type SceneTodayResponse, type SceneWordResult,
} from "@nihongo/shared";
import { generateScene, buildSceneContent, computeCost, SceneGenerateError, type SceneTargetInput } from "@nihongo/gen";
import { loadSceneCandidates, selectSceneWords } from "./scene-select.js";
import { ymdInTz } from "./streak.js";

// The Daily Scene (ASC-172): one scene per local day, generated on the first
// request and cached. Nothing here reads or writes review_state — a scene is
// practice outside the SRS and never moves a card's box, due date or place in
// the pile. What happened to each word is logged in scene_attempts.

// Settings the prompt is told to avoid.
const AVOID_SETTINGS = 14;
// A 'generating' row older than this was orphaned (a restart mid-call).
const STALE_MS = 5 * 60 * 1000;
// The level everything but the target words stays at, when no lesson says otherwise.
const DEFAULT_LEVEL = "N5";

type SceneRow = {
  id: string;
  local_date: string;
  status: "generating" | "ready" | "failed";
  error: string | null;
  content: unknown;
  requested_at: Date;
};

type AttemptRow = {
  step: "read" | "fill";
  comprehension: SceneProgress["comprehension"];
  word_results: SceneWordResult[];
  completed_at: Date | null;
};

// In-flight generations, so tests (and only tests) can wait for them.
const inflight = new Set<Promise<void>>();
export async function settleSceneGenerations(): Promise<void> {
  while (inflight.size > 0) await Promise.all([...inflight]);
}

function kick(sceneId: string): void {
  const p = generateSceneInto(sceneId).finally(() => inflight.delete(p));
  inflight.add(p);
}

async function findScene(localDate: string): Promise<SceneRow | null> {
  const r = await pool.query<SceneRow>(
    `SELECT id, to_char(local_date, 'YYYY-MM-DD') AS local_date, status, error, content, requested_at
       FROM scenes WHERE local_date = $1::date`,
    [localDate],
  );
  return r.rows[0] ?? null;
}

export async function getTodayScene(tz: string, now: Date = new Date()): Promise<SceneTodayResponse> {
  const localDate = ymdInTz(now, tz);
  let row = await findScene(localDate);

  if (!row) {
    const sel = selectSceneWords(await loadSceneCandidates(localDate));
    // Not enough practiced words: say so, and never call the model.
    if (!sel.ok) return { state: "not_enough", eligible_count: sel.eligible, needed: SCENE_MIN_WORDS };
    const ins = await pool.query<{ id: string }>(
      `INSERT INTO scenes (local_date, target_item_ids) VALUES ($1::date, $2::uuid[])
       ON CONFLICT (local_date) DO NOTHING RETURNING id`,
      [localDate, sel.picked.map((c) => c.item_id)],
    );
    if (ins.rows[0]) {
      kick(ins.rows[0].id);
      return { state: "preparing", scene_id: ins.rows[0].id };
    }
    // Another request created it first.
    row = await findScene(localDate);
    if (!row) throw new Error("scene vanished");
  }

  if (row.status === "generating") {
    if (now.getTime() - row.requested_at.getTime() > STALE_MS) {
      await pool.query(
        `UPDATE scenes SET status = 'failed', error = 'generation did not finish' WHERE id = $1 AND status = 'generating'`,
        [row.id],
      );
      return { state: "error", scene_id: row.id, error: "generation did not finish" };
    }
    return { state: "preparing", scene_id: row.id };
  }
  if (row.status === "failed") return { state: "error", scene_id: row.id, error: row.error ?? "generation failed" };

  return {
    state: "ready",
    scene: {
      id: row.id,
      local_date: row.local_date,
      content: SceneContent.parse(row.content),
      progress: toProgress(await loadAttempt(row.id)),
    },
  };
}

// Re-runs a failed generation with the same words. False when the scene isn't
// in a failed state (already ready, or generating).
export async function retryScene(sceneId: string): Promise<boolean> {
  const r = await pool.query(
    `UPDATE scenes SET status = 'generating', error = NULL, requested_at = now()
      WHERE id = $1 AND status = 'failed' RETURNING id`,
    [sceneId],
  );
  if (r.rowCount === 0) return false;
  kick(sceneId);
  return true;
}

async function jlptLevel(): Promise<string> {
  const r = await pool.query<{ jlpt_level: string }>(
    `SELECT jlpt_level FROM lessons ORDER BY created_at DESC LIMIT 1`,
  );
  return r.rows[0]?.jlpt_level ?? DEFAULT_LEVEL;
}

// Generates and stores the scene. Never throws: a failure is recorded on the
// row (status 'failed', no content), so a bad scene is never cached.
export async function generateSceneInto(sceneId: string): Promise<void> {
  let cost = 0;
  let usage = { input_tokens: 0, output_tokens: 0 };
  try {
    const sr = await pool.query<{ target_item_ids: string[]; local_date: string }>(
      `SELECT target_item_ids, to_char(local_date, 'YYYY-MM-DD') AS local_date FROM scenes WHERE id = $1`,
      [sceneId],
    );
    const scene = sr.rows[0];
    if (!scene) return;
    const ir = await pool.query<{ id: string; word: string; reading: string; meaning: string }>(
      `SELECT id, prompt->>'target' AS word,
              coalesce(answer->>'reading', '') AS reading, coalesce(answer->>'meaning', '') AS meaning
         FROM items WHERE id = ANY($1::uuid[])`,
      [scene.target_item_ids],
    );
    const byId = new Map(ir.rows.map((r) => [r.id, r]));
    const targets: SceneTargetInput[] = scene.target_item_ids.flatMap((id) => {
      const it = byId.get(id);
      return it ? [{ item_id: id, word: it.word, reading: it.reading, meaning: it.meaning }] : [];
    });
    if (targets.length < SCENE_MIN_WORDS) throw new Error("some of this scene's words were deleted");

    const recent = await pool.query<{ setting: string }>(
      `SELECT setting FROM scenes
        WHERE setting IS NOT NULL AND id <> $1
        ORDER BY local_date DESC LIMIT $2`,
      [sceneId, AVOID_SETTINGS],
    );
    const gen = await generateScene({
      targets,
      jlpt_level: await jlptLevel(),
      avoid_settings: recent.rows.map((r) => r.setting),
    });
    usage = gen.usage;
    cost = computeCost(gen.usage);
    const content = SceneContent.parse(await buildSceneContent(gen.scene, targets));
    await pool.query(
      `UPDATE scenes
          SET status = 'ready', error = NULL, content = $2, setting = $3,
              input_tokens = input_tokens + $4, output_tokens = output_tokens + $5,
              cost_usd = cost_usd + $6, generated_at = now()
        WHERE id = $1`,
      [sceneId, JSON.stringify(content), content.setting, usage.input_tokens, usage.output_tokens, cost],
    );
  } catch (err) {
    if (err instanceof SceneGenerateError) {
      usage = err.usage;
      cost = computeCost(err.usage);
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error("scene generation failed", sceneId, message);
    try {
      await pool.query(
        `UPDATE scenes
            SET status = 'failed', error = $2, content = NULL,
                input_tokens = input_tokens + $3, output_tokens = output_tokens + $4,
                cost_usd = cost_usd + $5
          WHERE id = $1`,
        [sceneId, message.slice(0, 1000), usage.input_tokens, usage.output_tokens, cost],
      );
    } catch (writeErr) {
      console.error("scene generation: failed to record failure", sceneId, writeErr);
    }
  }
}

async function loadAttempt(sceneId: string, db: Pick<typeof pool, "query"> = pool): Promise<AttemptRow | null> {
  const r = await db.query<AttemptRow>(
    `SELECT step, comprehension, word_results, completed_at FROM scene_attempts WHERE scene_id = $1`,
    [sceneId],
  );
  return r.rows[0] ?? null;
}

function toProgress(a: AttemptRow | null): SceneProgress {
  if (!a) return { step: "not_started", comprehension: [], word_results: [], score: null, completed_at: null };
  const done = a.completed_at !== null;
  const graded = a.word_results.filter((w) => w.step === "fill");
  return {
    step: done ? "done" : "read",
    comprehension: a.comprehension,
    word_results: a.word_results,
    score: done ? { correct: graded.filter((w) => w.correct).length, total: graded.length } : null,
    completed_at: a.completed_at ? a.completed_at.toISOString() : null,
  };
}

export type AttemptResult =
  | { ok: true; progress: SceneProgress }
  | { ok: false; status: number; code: string; error: string };

// Finishes one step. The server grades from the stored scene; the client only
// says what was chosen. A finished scene is read-only: it can't be redone.
export async function recordAttempt(sceneId: string, body: SceneAttemptRequest): Promise<AttemptResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const sr = await client.query<{ status: string; content: unknown }>(
      `SELECT status, content FROM scenes WHERE id = $1 FOR UPDATE`,
      [sceneId],
    );
    const row = sr.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, code: "SCENE_NOT_FOUND", error: "scene not found" };
    }
    if (row.status !== "ready") {
      await client.query("ROLLBACK");
      return { ok: false, status: 409, code: "SCENE_NOT_READY", error: "scene is not ready" };
    }
    const content = SceneContent.parse(row.content);
    const prev = await loadAttempt(sceneId, client);
    if (prev?.completed_at) {
      await client.query("ROLLBACK");
      return { ok: false, status: 409, code: "SCENE_DONE", error: "today's scene is already done" };
    }

    const lookedUp = new Set<string>([
      ...(prev?.word_results ?? []).filter((w) => w.looked_up).map((w) => w.item_id),
      ...body.looked_up,
    ]);

    let comprehension = prev?.comprehension ?? [];
    const blankResult = new Map<string, boolean>();
    if (body.step === "read") {
      comprehension = body.comprehension
        .filter((c) => content.questions[c.question_index] !== undefined)
        .map((c) => ({
          question_index: c.question_index,
          chosen_index: c.chosen_index,
          correct: content.questions[c.question_index]!.answer_index === c.chosen_index,
        }));
    } else {
      content.blanks.forEach((b, i) => {
        const a = body.answers.find((x) => x.blank_index === i);
        blankResult.set(b.item_id, a !== undefined && a.chosen_index === b.answer_index);
      });
    }

    const word_results: SceneWordResult[] = content.targets.map((t) => {
      const blanked = body.step === "fill" && blankResult.has(t.item_id);
      return {
        item_id: t.item_id,
        word: t.word,
        step: blanked ? "fill" : "read",
        correct: blanked ? blankResult.get(t.item_id)! : null,
        looked_up: lookedUp.has(t.item_id),
      };
    });

    const step = body.step === "fill" ? "fill" : "read";
    await client.query(
      `INSERT INTO scene_attempts (scene_id, step, comprehension, word_results, completed_at)
       VALUES ($1, $2, $3, $4, CASE WHEN $2 = 'fill' THEN now() END)
       ON CONFLICT (scene_id) DO UPDATE
         SET step = EXCLUDED.step, comprehension = EXCLUDED.comprehension,
             word_results = EXCLUDED.word_results, completed_at = EXCLUDED.completed_at,
             updated_at = now()`,
      [sceneId, step, JSON.stringify(comprehension), JSON.stringify(word_results)],
    );
    const progress = toProgress(await loadAttempt(sceneId, client));
    await client.query("COMMIT");
    return { ok: true, progress };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
