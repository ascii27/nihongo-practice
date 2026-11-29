# The Eva changes feed

`GET /api/eva/changes` is what hermes polls (every 15 min) to learn what's new
in nihongo-practice. It replaces the push to hermes-jester (`services/hermes.ts`),
which runs alongside it until the hermes poller has proven itself (ASC-79
removes it). Design: eva repo, `docs/superpowers/specs/2026-11-29-app-data-to-hermes-design.md`.

## Request

```
GET /api/eva/changes?after=<seq>&limit=<1..200, default 200>
Authorization: Bearer <EVA_API_KEY>
```

```json
{ "items": [ { "seq": 1042, "kind": "review_logged", "occurred_at": "…", "data": { … } } ],
  "next": 1042,   // pass as `after` next time; equals `after` when nothing is new
  "more": false } // true → call again straight away
```

Schemas: `EvaChangesQuery` / `EvaChangesResponse` in `shared/src/types.ts`.

## The key

- `EVA_API_KEY` (≥ 16 chars) in the server env. The same value lives in hermes'
  `~/.hermes/.env`. Generate with `openssl rand -hex 32`.
- Accepted **only** on `/api/eva/*`; the passcode does not open these routes and
  the key opens nothing else (`middleware/eva-key.ts`, mounted before the passcode gate).
- Unset → 503. Wrong or missing key → 401. Compared with `timingSafeEqual`.

## Kinds

- **`review_logged`** — one per scheduled grade, from `reviews` joined to `items`.
  `data` is the Jester shape: `item_id, skill, result, reviewed_at, box_before,
  box_after, total_reviews, total_missed, suspended, session_id, front, meaning`.
  Totals are snapshotted on the review row at grade time (history before the
  feed was backfilled from the log, so it can be approximate). Drills
  (`free_practice = true`) are left out, as they were with Jester.
- **`milestone`** — 7/14/30-day streaks, from `eva_events`, written in the
  review's transaction (`services/eva-feed.ts → recordStreakMilestone`).
  `data`: `milestone_type: "streak", streak_days, session_date, item_id`.

## Ordering

`reviews.eva_seq` and `eva_events.seq` share one Postgres sequence (`eva_seq`),
so `seq` orders both kinds together. Rows are served only once their
`recorded_at` is more than 60 s old: a lower seq can commit after a higher one,
and the delay keeps the cursor from stepping past it. `seq` has gaps (drills,
rolled-back transactions); consumers must not expect it to be dense.
