-- Daily Scene (ASC-172): only three drilled words (box 3+), one short of a
-- scene. Today must show "not enough practiced words" and never call the model.
TRUNCATE TABLE reviews, review_state, items, sessions, kanji, tags, scenes, scene_attempts, chats RESTART IDENTITY CASCADE;
UPDATE app_settings SET daily_review_target = 30, jlpt_level = 'N5';

INSERT INTO items (skill, prompt, answer, source, external_id) VALUES
('vocab', '{"sentence_ruby":"猫","target":"猫","sentence_english":"cat"}',   '{"meaning":"cat","reading":"ねこ"}',   'seed', 'few-01'),
('vocab', '{"sentence_ruby":"本","target":"本","sentence_english":"book"}',  '{"meaning":"book","reading":"ほん"}',  'seed', 'few-02'),
('vocab', '{"sentence_ruby":"水","target":"水","sentence_english":"water"}', '{"meaning":"water","reading":"みず"}', 'seed', 'few-03'),
('vocab', '{"sentence_ruby":"犬","target":"犬","sentence_english":"dog"}',   '{"meaning":"dog","reading":"いぬ"}',   'seed', 'few-04');

INSERT INTO review_state (item_id, box, next_review_at, last_reviewed_at, total_reviews)
SELECT id, CASE WHEN external_id = 'few-04' THEN 2 ELSE 4 END, now() + interval '5 days', now() - interval '2 days', 4
  FROM items;
