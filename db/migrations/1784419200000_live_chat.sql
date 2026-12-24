-- 1784419200000_live_chat.sql
-- Live chat (ASC-223): a short role-play conversation with Claude in one of a
-- fixed list of scenarios, capped at the learner's saved level
-- (app_settings.jlpt_level, copied onto the chat when it starts so changing the
-- setting mid-chat doesn't move the goalposts).
--
-- Storage only; the endpoints come later. What a chat leaves behind:
--   chat_messages      the transcript, in order
--   chat_card_results  the deck cards the chat was built around, and how they went
--   chat_mistakes      corrections to the learner's messages
--   chat_study_areas   what to study next, written when the chat ends
--   reviews.chat_id    review rows a chat logs against a card
--
-- A finished chat (ended_at set) with at least 3 learner messages counts toward
-- the streak, on the day End was tapped. Review rows with a chat_id are kept out
-- of the streak, milestones, accuracy, totals and the daily chart, so a chat
-- can't inflate them.

CREATE TABLE chats (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- A scenario id from shared CHAT_SCENARIOS. Not an FK: the list lives in code.
  scenario      text NOT NULL,
  jlpt_level    text NOT NULL CHECK (jlpt_level IN ('N5','N4','N3','N2','N1')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended')),
  input_tokens  integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cost_usd      numeric(10,6) NOT NULL DEFAULT 0,
  started_at    timestamptz NOT NULL DEFAULT now(),
  -- When End was tapped (or the chat hit its message cap). The streak buckets
  -- this into the caller's local day.
  ended_at      timestamptz,
  CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);

-- At most one active chat: starting a new one means ending the old one first.
CREATE UNIQUE INDEX chats_one_active_idx ON chats ((true)) WHERE status = 'active';
CREATE INDEX chats_ended_at_idx ON chats (ended_at) WHERE ended_at IS NOT NULL;

CREATE TABLE chat_messages (
  id          bigserial PRIMARY KEY,
  chat_id     uuid NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  -- 0-based position in the transcript.
  position    integer NOT NULL CHECK (position >= 0),
  role        text NOT NULL CHECK (role IN ('learner','partner')),
  -- What was typed (learner) or the partner's reply as plain Japanese.
  text        text NOT NULL,
  -- Partner replies: sanitized <ruby> markup and an English gloss.
  text_ruby   text,
  english     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chat_id, position)
);

CREATE TABLE chat_card_results (
  chat_id     uuid NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  -- No FK: deleting a card must not delete the history of the chat it was in.
  item_id     uuid NOT NULL,
  word        text NOT NULL,
  -- 'unused' until the learner tries the word; then whether they got it right.
  outcome     text NOT NULL DEFAULT 'unused' CHECK (outcome IN ('unused','used','misused')),
  message_id  bigint REFERENCES chat_messages(id) ON DELETE SET NULL,
  PRIMARY KEY (chat_id, item_id)
);

CREATE TABLE chat_mistakes (
  id          bigserial PRIMARY KEY,
  chat_id     uuid NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id  bigint NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('grammar','particle','conjugation','vocab','politeness','other')),
  original    text NOT NULL,     -- the learner's wording
  correction  text NOT NULL,     -- what they should have written
  explanation text NOT NULL,     -- one short English sentence
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_mistakes_chat_idx ON chat_mistakes (chat_id);

CREATE TABLE chat_study_areas (
  chat_id     uuid NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  position    integer NOT NULL CHECK (position >= 0),
  skill       text,              -- a Skill when the area maps onto one, else null
  title       text NOT NULL,
  detail      text NOT NULL,
  PRIMARY KEY (chat_id, position)
);

-- Review rows logged by a chat. Excluded from streak, milestones and stats.
ALTER TABLE reviews ADD COLUMN chat_id uuid REFERENCES chats(id) ON DELETE CASCADE;
CREATE INDEX reviews_chat_idx ON reviews (chat_id) WHERE chat_id IS NOT NULL;
