-- 1784678400000_chat_analysis.sql
-- Live chat 3 (ASC-225): analysing a finished chat.
--
-- When a chat ends the judge reads it in the background. Its result lands in
-- one transaction: card outcomes and moves, the review rows those moves log,
-- the mistakes, the study areas and the saved analysis — all or nothing.
--
-- chats.analysis_status   null while active; 'running' → 'done' | 'failed'.
--                         A run older than 5 minutes counts as failed.
-- chats.analysis_attempt  id of the run that may commit. A retry takes a new
--                         id, so a slow earlier run that finishes late can't
--                         commit a second time.
-- chats.analysis          {summary, areas, missing_words} once done.
-- chat_card_results       outcome also 'copied' (from a hint) or 'unclear';
--                         effect = what happened to the card's schedule.
-- chat_mistakes.grammar_point_id
--                         the catalog point a correction is about, if any:
--                         two of these within 30 days suggest a study area.
-- chat_hint_log           every hint shown, so a learner message copied from
--                         one isn't credited as their own.
-- chat_study_areas        the grammar point suggested, and what the learner
--                         did with it (card, lesson, dismissed).
-- reviews (chat_id, item_id)
--                         a chat logs at most one review row per card.

ALTER TABLE chats
  ADD COLUMN analysis_status     text CHECK (analysis_status IN ('running','done','failed')),
  ADD COLUMN analysis_started_at timestamptz,
  ADD COLUMN analysis_attempt    uuid,
  ADD COLUMN analysis            jsonb,
  ADD COLUMN analyzed_at         timestamptz;

ALTER TABLE chat_card_results DROP CONSTRAINT chat_card_results_outcome_check;
ALTER TABLE chat_card_results
  ADD CONSTRAINT chat_card_results_outcome_check
    CHECK (outcome IN ('unused','used','misused','copied','unclear')),
  ADD COLUMN effect text CHECK (effect IN ('promoted','made_due','kept_due','none','skipped'));

ALTER TABLE chat_mistakes
  ADD COLUMN grammar_point_id uuid REFERENCES grammar_points(id) ON DELETE SET NULL;
CREATE INDEX chat_mistakes_grammar_idx ON chat_mistakes (grammar_point_id, created_at)
  WHERE grammar_point_id IS NOT NULL;

CREATE TABLE chat_hint_log (
  id          bigserial PRIMARY KEY,
  chat_id     uuid NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  -- Transcript length when the hint was shown: it was for the learner
  -- message at this position.
  at_messages integer NOT NULL,
  suggestions text[] NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_hint_log_chat_idx ON chat_hint_log (chat_id);

ALTER TABLE chat_study_areas
  ADD COLUMN grammar_point_id uuid REFERENCES grammar_points(id) ON DELETE SET NULL,
  ADD COLUMN occurrences      integer NOT NULL DEFAULT 0,
  ADD COLUMN status           text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','creating','card','lesson','dismissed')),
  ADD COLUMN item_id          uuid,
  ADD COLUMN lesson_id        uuid,
  ADD COLUMN acted_at         timestamptz;
CREATE INDEX chat_study_areas_grammar_idx ON chat_study_areas (grammar_point_id)
  WHERE grammar_point_id IS NOT NULL;

CREATE UNIQUE INDEX reviews_chat_item_idx ON reviews (chat_id, item_id) WHERE chat_id IS NOT NULL;
