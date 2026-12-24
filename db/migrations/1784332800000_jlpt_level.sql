-- 1784332800000_jlpt_level.sql
-- "My level" (ASC-223): the learner's JLPT level, saved once in Settings. Live
-- chat caps the partner's language at this level. It sits on the app_settings
-- singleton beside daily_review_target; the two are saved independently.
--
-- Backfill: the level of the newest lesson is the best guess at where the
-- learner is today; with no lessons yet, start at N5.

ALTER TABLE app_settings
  ADD COLUMN jlpt_level text NOT NULL DEFAULT 'N5'
    CHECK (jlpt_level IN ('N5','N4','N3','N2','N1'));

UPDATE app_settings
   SET jlpt_level = latest.jlpt_level
  FROM (SELECT jlpt_level FROM lessons
         WHERE jlpt_level IN ('N5','N4','N3','N2','N1')
         ORDER BY created_at DESC
         LIMIT 1) AS latest;
