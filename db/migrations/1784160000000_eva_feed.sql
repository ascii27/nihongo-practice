-- 1784160000000_eva_feed.sql
-- The read side of the Eva feed (ASC-75): GET /api/eva/changes serves
-- `review_logged` rows from `reviews` and `milestone` rows from a new
-- `eva_events` table, in one cursor space.
--
-- Shared sequence, not one combined table: `reviews` is already the log and
-- stays the only copy of a grade. Both tables draw `eva_seq` values from the
-- same sequence, so the feed can order them together with a single `seq`.
--
-- `recorded_at` is the server's clock when the row was written
-- (clock_timestamp(), so it tracks the moment nextval() ran, not the
-- transaction's start). The feed only serves rows recorded more than 60 s
-- ago: a lower seq can commit after a higher one, and the delay keeps the
-- cursor from stepping past it. `reviewed_at` can't do this job — it is
-- client-supplied.

CREATE SEQUENCE eva_seq AS bigint;

-- ---------------------------------------------------------------- reviews

-- Snapshot of review_state just after this grade, so `review_logged` can
-- carry the same totals Jester events carry today without reading live state
-- (which would show today's totals on a months-old review).
ALTER TABLE reviews
  ADD COLUMN eva_seq       bigint,
  ADD COLUMN recorded_at   timestamptz,
  ADD COLUMN total_reviews int,
  ADD COLUMN total_missed  int,
  ADD COLUMN suspended     boolean;

-- Existing history: seq follows the id order, so it reads in the order it
-- was written. recorded_at is the migration time — old enough to serve once
-- 60 s have passed.
UPDATE reviews SET eva_seq = id, recorded_at = now();

-- Totals for history, reconstructed from the log itself: the running count of
-- scheduled (non-drill) grades of the item up to and including this one. It is
-- an approximation where review_state was seeded or edited by hand.
WITH running AS (
  SELECT id,
         count(*) OVER w AS total_reviews,
         count(*) FILTER (WHERE result = 'missed') OVER w AS total_missed
    FROM reviews
   WHERE free_practice = false
  WINDOW w AS (PARTITION BY item_id ORDER BY id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
)
UPDATE reviews r
   SET total_reviews = running.total_reviews,
       total_missed  = running.total_missed,
       suspended     = running.total_missed >= 8
  FROM running
 WHERE r.id = running.id;

SELECT setval('eva_seq', GREATEST((SELECT max(id) FROM reviews), 1), (SELECT max(id) FROM reviews) IS NOT NULL);

ALTER TABLE reviews
  ALTER COLUMN eva_seq SET DEFAULT nextval('eva_seq'),
  ALTER COLUMN eva_seq SET NOT NULL,
  ALTER COLUMN recorded_at SET DEFAULT clock_timestamp(),
  ALTER COLUMN recorded_at SET NOT NULL;

CREATE UNIQUE INDEX reviews_eva_seq_idx ON reviews (eva_seq);

-- ---------------------------------------------------------------- eva_events

-- Feed events with no other row to live in. Today only streak milestones.
-- `dedupe_key` is the event's natural key (e.g. 'streak:7:2026-11-29'), so a
-- retried or racing write can't log the same milestone twice.
CREATE TABLE eva_events (
  seq         bigint PRIMARY KEY DEFAULT nextval('eva_seq'),
  kind        text NOT NULL CHECK (kind IN ('milestone')),
  occurred_at timestamptz NOT NULL,
  data        jsonb NOT NULL,
  dedupe_key  text NOT NULL UNIQUE,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
