# The Eva changes feed

`GET /api/eva/changes` is what hermes polls (every 15 min) to learn what's new
in nihongo-practice. It replaces the push to hermes-jester (`services/hermes.ts`),
which runs alongside it until the hermes poller has proven itself (ASC-79
removes it). Design: eva repo, `docs/superpowers/specs/2026-11-29-app-data-to-hermes-design.md`.

## Request

```
GET /api/eva/changes?after=<seq>&limit=<1..200, default 200>
Authorization: Bearer <NIHONGO_EVA_API_KEY>
```

```json
{ "items": [ { "seq": 1042, "kind": "review_logged", "occurred_at": "…", "data": { … } } ],
  "next": 1042,   // pass as `after` next time; equals `after` when nothing is new
  "more": false } // true → call again straight away
```

Schemas: `EvaChangesQuery` / `EvaChangesResponse` in `shared/src/types.ts`.

## The key, and hermes' side

Both vars are namespaced `NIHONGO_` so they sit unambiguously beside the other
apps' feed settings in hermes' `~/.hermes/.env`:

| Var | Where | Value |
|---|---|---|
| `NIHONGO_EVA_API_KEY` | app `.env` **and** `~/.hermes/.env` | the same long random secret (`openssl rand -hex 32`, ≥ 16 chars) |
| `NIHONGO_EVA_URL` | `~/.hermes/.env` only | `https://spruce-cedar.exe.xyz` — the poller calls `$NIHONGO_EVA_URL/api/eva/changes` |

- The key is accepted **only** on `/api/eva/*`; the passcode does not open these
  routes and the key opens nothing else (`middleware/eva-key.ts`, mounted before
  the passcode gate).
- Unset → 503. Wrong or missing key → 401. Compared with `timingSafeEqual`.
- 10 wrong keys from one IP in 15 min → that IP gets 429 (with `Retry-After`)
  for 15 min, even with the right key. Same rule, separate count, for the
  passcode (`middleware/attempt-limiter.ts`).

## Reachability

spruce-cedar's exe.dev HTTPS share is **public** (since 2026-11-29), so hermes
reaches the feed with only the key. Everything behind `/api` is still closed
by the app itself: the passcode for the app's API, the key for `/api/eva/*`.
Open without either: `/healthz`, the SPA shell, and `/audio/<uuid>.mp3`. The
VM can't reach its own public URL (no hairpin), so test the public path from
elsewhere. `TRUST_PROXY_HOPS=2` in the VM's `.env` (exe.dev proxy + nginx)
lets the limiter see the real client IP.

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
