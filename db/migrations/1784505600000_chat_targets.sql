-- 1784505600000_chat_targets.sql
-- Live chat 2 (ASC-224): what a chat is built around, and safe resends.
--
-- chats.targets      the partner's brief, fixed when the chat starts: the
--                    vocab and grammar cards it works in (with reading and
--                    meaning, so a deleted card doesn't change the chat) and
--                    up to 2 recurring mistakes from recent chats.
-- chat_card_results.skill
--                    'vocab' or 'grammar'; `word` holds the grammar pattern.
-- chat_messages.client_id
--                    the client's id for a learner message, so resending it
--                    after a failed reply never stores it twice.

ALTER TABLE chats ADD COLUMN targets jsonb NOT NULL DEFAULT '{"cards":[],"mistakes":[]}'::jsonb;

ALTER TABLE chat_card_results
  ADD COLUMN skill text NOT NULL DEFAULT 'vocab' CHECK (skill IN ('vocab','grammar'));

ALTER TABLE chat_messages ADD COLUMN client_id uuid;
CREATE UNIQUE INDEX chat_messages_client_id_idx ON chat_messages (chat_id, client_id) WHERE client_id IS NOT NULL;
