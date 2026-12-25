-- 1784592000000_chat_hint_cache.sql
-- Live chat (ASC-224 review): the last hint, keyed by the transcript length it
-- was made for, so asking again before anything new is said doesn't call the
-- model again. {"messages": <count>, "suggestions": [...]} or null.
ALTER TABLE chats ADD COLUMN hint_cache jsonb;
