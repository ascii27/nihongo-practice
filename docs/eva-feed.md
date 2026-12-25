# The Eva changes feed

`GET /api/eva/changes` is what hermes polls (every 15 min) to learn what's new
in nihongo-practice. It is the app's only channel to Eva: the old push to
hermes-jester was removed in ASC-79. hermes' `eva-intake` skill consumes it, so a
change to a kind or its `data` is a contract change on both sides. Design: eva repo, `docs/superpowers/specs/2026-11-29-app-data-to-hermes-design.md`.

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

Delivery is at-least-once from hermes' side; dedupe on `seq`, or on each kind's
natural key below.

### `review_logged`

One per **scheduled** grade, from `reviews` joined to `items`. An idempotent
re-submit of the same grade adds no row. Drills (`free_practice = true`) are
left out: they make no SRS progress. Natural key: `item_id` + `reviewed_at`.

**A live chat can change a card without a `review_logged` event.** When a
chat is analysed (ASC-225, `services/chat-analysis.ts`), a word used correctly
while due goes up one box, and a misused word becomes due now in the same box.
Those moves log review rows with `chat_id` set and `free_practice = true`, and
the feed leaves them out — so a card's next `review_logged` can show a
`box_before` that differs from the last `box_after` hermes saw. A chat never
changes `total_reviews`, `total_missed` or `suspended`, and never writes a
`milestone`.

| Field | Meaning |
|---|---|
| `item_id` | the card (UUID) |
| `skill` | vocab, grammar, particle, conjugation, reading, listening, explain or kanji |
| `result` | `"got_it"` or `"missed"` |
| `reviewed_at` | ISO timestamp of the grade (client-supplied) |
| `front` / `meaning` | the card's label (word, pattern, verb) and English gloss, so it can be named |
| `box_before` / `box_after` | Leitner box before and after the grade |
| `total_reviews` / `total_missed` | lifetime counts for the card after this grade |
| `suspended` | true once the card has ≥ 8 lifetime misses (dropped from rotation) |
| `session_id` | the study session, or null |

Boxes map to the next-review interval: 1 → 1 day, 2 → 3, 3 → 7, 4 → 14,
5 → 30 (max). A brand-new card has `box_before = 0`. `got_it` moves up one box
(capped at 5); `missed` resets to 1. So `4 → 1` is a lapse on a mature card,
`3 → 4` a promotion, and `0 → 1` a first exposure.

Totals are snapshotted on the review row at grade time. History from before
the feed existed was backfilled from the log, so those totals can be
approximate.

### `milestone`

A 7, 14 or 30-day study streak, logged to `eva_events` inside the transaction
of the review that reached it (`services/eva-feed.ts → recordStreakMilestone`),
at most once per threshold per day. Drills count toward the streak. Natural
key: `streak_days` + `session_date`.

| Field | Meaning |
|---|---|
| `milestone_type` | `"streak"` |
| `streak_days` | 7, 14 or 30 consecutive days with at least one review |
| `session_date` | the learner's local date (YYYY-MM-DD) the streak was reached |
| `item_id` | the card whose review reached it |

## Ordering

`reviews.eva_seq` and `eva_events.seq` share one Postgres sequence (`eva_seq`),
so `seq` orders both kinds together. Rows are served only once their
`recorded_at` is more than 60 s old: a lower seq can commit after a higher one,
and the delay keeps the cursor from stepping past it. `seq` has gaps (drills,
chat review rows, rolled-back transactions); consumers must not expect it to be dense.
