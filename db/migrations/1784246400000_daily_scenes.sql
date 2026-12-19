-- 1784246400000_daily_scenes.sql
-- Daily Scene (ASC-172): one short real-life scenario per local day, written by
-- Claude around a handful of vocab words the learner has already drilled.
--
-- A scene never touches review_state: it is practice outside the SRS. What the
-- learner did with each word is logged in scene_attempts.word_results so later
-- drill accuracy for scene words can be compared against words never seen in
-- a scene.

CREATE TABLE scenes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The learner's local day (caller-supplied IANA zone), one scene per day.
  local_date      date NOT NULL UNIQUE,
  status          text NOT NULL DEFAULT 'generating' CHECK (status IN ('generating','ready','failed')),
  error           text,
  -- The vocab items the scene is built around, in selection order. No FK:
  -- deleting a card must not delete the history of the scene it was in.
  target_item_ids uuid[] NOT NULL,
  -- Short English setting ("Buying a ticket at the station"), kept out of the
  -- jsonb so the next prompt can cheaply avoid the last 14 settings.
  setting         text,
  -- Validated, render-ready scene (shared SceneContent). NULL until ready: a
  -- failed generation never stores content.
  content         jsonb,
  input_tokens    integer NOT NULL DEFAULT 0,
  output_tokens   integer NOT NULL DEFAULT 0,
  cost_usd        numeric(10,6) NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- When the current generation attempt began (reset by Retry); a scene stuck
  -- in 'generating' long after this (a restart mid-call) is shown as failed.
  requested_at    timestamptz NOT NULL DEFAULT now(),
  generated_at    timestamptz
);

CREATE INDEX scenes_target_items_idx ON scenes USING gin (target_item_ids);

CREATE TABLE scene_attempts (
  scene_id      uuid PRIMARY KEY REFERENCES scenes(id) ON DELETE CASCADE,
  -- Furthest step finished: 'read' (step 1) or 'fill' (step 2, the scene is done).
  step          text NOT NULL CHECK (step IN ('read','fill')),
  -- Step 1's comprehension answers: [{ question_index, chosen_index, correct }].
  comprehension jsonb NOT NULL DEFAULT '[]',
  -- One entry per target word:
  -- [{ item_id, word, step: 'read'|'fill', correct: bool|null, looked_up: bool }]
  -- `correct` is null for a word that was read but not blanked.
  word_results  jsonb NOT NULL DEFAULT '[]',
  started_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz
);

CREATE INDEX scene_attempts_completed_idx ON scene_attempts (completed_at) WHERE completed_at IS NOT NULL;
