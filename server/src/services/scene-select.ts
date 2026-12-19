import { pool } from "../db/pool.js";
import { SCENE_MIN_WORDS } from "@nihongo/shared";

// Which drilled words go into today's scene (ASC-172).
//
// Eligible: vocab cards at Leitner box 3 or higher (the 7-day box and up),
// not suspended, with review history. A scene takes 5 of them: about 3–4 from
// boxes 3–4 and 1–2 from box 5. The middle-box slots go to Coto Academy tagged
// words first. Words used in a scene in the last 7 days are skipped unless the
// pool is too small without them. Under 4 eligible words there is no scene:
// the bar is never lowered.

export const SCENE_SIZE = 5;
export const RECENT_DAYS = 7;
// The class tag whose words come first (matched like tag names are unique:
// trimmed, case-insensitive).
export const PRIORITY_TAG = "coto academy";

export type SceneCandidate = {
  item_id: string;
  word: string;
  reading: string;
  meaning: string;
  box: number;
  tagged: boolean;   // carries the Coto Academy tag
  recent: boolean;   // in a scene within the last RECENT_DAYS days
};

export type Selection =
  | { ok: true; picked: SceneCandidate[] }
  | { ok: false; eligible: number };

function shuffle<T>(xs: T[], rng: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

// Pure: picks the scene's words from the eligible candidates.
export function selectSceneWords(candidates: SceneCandidate[], rng: () => number = Math.random): Selection {
  const eligible = candidates.filter((c) => c.box >= 3);
  if (eligible.length < SCENE_MIN_WORDS) return { ok: false, eligible: eligible.length };

  // Recent words only come back when the fresh ones can't fill a scene.
  const fresh = eligible.filter((c) => !c.recent);
  const pool = fresh.length >= SCENE_SIZE ? fresh : eligible;
  // Shuffle, then a stable sort: fresh before recent and, for the middle
  // boxes, tagged before untagged — random within each group.
  const byPriority = (tagFirst: boolean) => (a: SceneCandidate, b: SceneCandidate) =>
    Number(a.recent) - Number(b.recent) || (tagFirst ? Number(b.tagged) - Number(a.tagged) : 0);
  const high = shuffle(pool.filter((c) => c.box >= 5), rng).sort(byPriority(false));
  const mid = shuffle(pool.filter((c) => c.box < 5), rng).sort(byPriority(true));

  let highCount = Math.min(high.length, mid.length >= 4 ? 1 : 2);
  const midCount = Math.min(mid.length, SCENE_SIZE - highCount);
  // Not enough middle-box words: let box 5 fill the rest.
  highCount = Math.min(high.length, SCENE_SIZE - midCount);
  const picked = [...mid.slice(0, midCount), ...high.slice(0, highCount)];
  return { ok: true, picked: shuffle(picked, rng) };
}

// Loads every eligible candidate for a scene on `localDate` (YYYY-MM-DD).
export async function loadSceneCandidates(localDate: string): Promise<SceneCandidate[]> {
  const r = await pool.query<SceneCandidate>(
    `SELECT i.id AS item_id,
            i.prompt->>'target' AS word,
            coalesce(i.answer->>'reading', '') AS reading,
            coalesce(i.answer->>'meaning', '') AS meaning,
            rs.box::int AS box,
            EXISTS (
              SELECT 1 FROM item_tags it JOIN tags t ON t.id = it.tag_id
               WHERE it.item_id = i.id AND lower(btrim(t.name)) = $2
            ) AS tagged,
            EXISTS (
              SELECT 1 FROM scenes s
               WHERE i.id = ANY(s.target_item_ids)
                 AND s.local_date >= $1::date - $3::int
                 AND s.local_date < $1::date
            ) AS recent
       FROM items i JOIN review_state rs ON rs.item_id = i.id
      WHERE i.skill = 'vocab'
        AND rs.box >= 3
        AND rs.suspended = false
        AND rs.total_reviews > 0
        AND coalesce(btrim(i.prompt->>'target'), '') <> ''`,
    [localDate, PRIORITY_TAG, RECENT_DAYS],
  );
  return r.rows;
}
