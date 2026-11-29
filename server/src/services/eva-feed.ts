// The Eva changes feed (ASC-75): what hermes polls instead of receiving
// Jester pushes. Two sources share one `eva_seq` cursor space:
//   - `review_logged` — scheduled grades in `reviews` (drills stay out, as
//     they did with Jester: they make no SRS progress)
//   - `milestone`     — rows in `eva_events`, written in the review's
//     transaction by recordStreakMilestone below
// Only rows recorded more than SETTLE_SECONDS ago are served, so a lower seq
// that commits late can't be stepped over by the cursor.
import type pg from "pg";
import type { EvaChange, EvaChangesResponse, EvaMilestoneData, Skill } from "@nihongo/shared";
import { pool } from "../db/pool.js";
import { itemDisplay } from "./item-display.js";
import { detectStreakMilestone, ymdInTz, type StreakThreshold } from "./streak.js";

export const SETTLE_SECONDS = 60;

type ReviewRow = {
  seq: string; // bigint arrives as a string
  item_id: string;
  skill: string;
  prompt: unknown;
  answer: unknown;
  result: "got_it" | "missed";
  reviewed_at: Date;
  box_before: number;
  box_after: number;
  total_reviews: number | null;
  total_missed: number | null;
  suspended: boolean | null;
  session_id: string | null;
};

type EventRow = {
  seq: string;
  kind: "milestone";
  occurred_at: Date;
  data: EvaMilestoneData;
};

export async function readChanges(after: number, limit: number): Promise<EvaChangesResponse> {
  // Fetch limit+1 from each source: the merged first `limit` is the page, and
  // anything beyond it means there's more.
  const [reviews, events] = await Promise.all([
    pool.query<ReviewRow>(
      `SELECT r.eva_seq AS seq, r.item_id, i.skill, i.prompt, i.answer, r.result, r.reviewed_at,
              r.box_before, r.box_after, r.total_reviews, r.total_missed, r.suspended, r.session_id
         FROM reviews r JOIN items i ON i.id = r.item_id
        WHERE r.eva_seq > $1
          AND r.free_practice = false
          AND r.recorded_at < now() - make_interval(secs => $3)
        ORDER BY r.eva_seq
        LIMIT $2`,
      [after, limit + 1, SETTLE_SECONDS],
    ),
    pool.query<EventRow>(
      `SELECT seq, kind, occurred_at, data
         FROM eva_events
        WHERE seq > $1
          AND recorded_at < now() - make_interval(secs => $3)
        ORDER BY seq
        LIMIT $2`,
      [after, limit + 1, SETTLE_SECONDS],
    ),
  ]);

  const merged: EvaChange[] = [
    ...reviews.rows.map((r): EvaChange => {
      const display = itemDisplay(r.skill as Skill, r.prompt, r.answer);
      return {
        seq: Number(r.seq),
        kind: "review_logged",
        occurred_at: r.reviewed_at.toISOString(),
        data: {
          item_id: r.item_id,
          skill: r.skill,
          result: r.result,
          reviewed_at: r.reviewed_at.toISOString(),
          box_before: r.box_before,
          box_after: r.box_after,
          total_reviews: r.total_reviews,
          total_missed: r.total_missed,
          suspended: r.suspended,
          session_id: r.session_id,
          front: display.front,
          meaning: display.meaning,
        },
      };
    }),
    ...events.rows.map((e): EvaChange => ({
      seq: Number(e.seq),
      kind: e.kind,
      occurred_at: e.occurred_at.toISOString(),
      data: e.data,
    })),
  ].sort((a, b) => a.seq - b.seq);

  const items = merged.slice(0, limit);
  return {
    items,
    next: items.length > 0 ? items[items.length - 1]!.seq : after,
    more: merged.length > limit,
  };
}

// Call inside the review's transaction, after its row is inserted. If this
// grade crossed a streak threshold, logs a milestone to eva_events (once per
// threshold per day — dedupe_key) and returns it so the caller can still
// notify Jester after COMMIT. Runs under a savepoint: a milestone is a side
// note, and a failure here (say, a bogus tz) must never cost the grade itself.
export async function recordStreakMilestone(
  client: pg.PoolClient,
  tz: string | undefined,
  item_id: string,
  now: Date = new Date(),
): Promise<{ threshold: StreakThreshold; data: EvaMilestoneData; occurred_at: string } | null> {
  if (!tz) return null;
  await client.query("SAVEPOINT eva_milestone");
  try {
    const threshold = await detectStreakMilestone(tz, client);
    if (!threshold) {
      await client.query("RELEASE SAVEPOINT eva_milestone");
      return null;
    }
    const data: EvaMilestoneData = {
      milestone_type: "streak",
      streak_days: threshold,
      session_date: ymdInTz(now, tz),
      item_id,
    };
    const occurred_at = now.toISOString();
    await client.query(
      `INSERT INTO eva_events (kind, occurred_at, data, dedupe_key)
       VALUES ('milestone', $1, $2, $3)
       ON CONFLICT (dedupe_key) DO NOTHING`,
      [occurred_at, JSON.stringify(data), `streak:${threshold}:${data.session_date}`],
    );
    await client.query("RELEASE SAVEPOINT eva_milestone");
    return { threshold, data, occurred_at };
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT eva_milestone");
    console.error("eva: streak milestone detection failed", err);
    return null;
  }
}
