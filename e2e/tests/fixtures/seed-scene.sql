-- Daily Scene (ASC-172): six vocab cards the learner has drilled up to boxes
-- 3–5 (eligible for a scene), two that aren't (box 2, never reviewed), and a
-- Coto Academy tag on two of them. No scene yet: the first visit to Today
-- generates one (NIHONGO_FAKE_AI=1 supplies a canned scene).
TRUNCATE TABLE reviews, review_state, items, sessions, kanji, tags, scenes, scene_attempts, chats RESTART IDENTITY CASCADE;
UPDATE app_settings SET daily_review_target = 30, jlpt_level = 'N5';

INSERT INTO items (skill, prompt, answer, source, external_id) VALUES
('vocab', '{"sentence_ruby":"猫","target":"猫","sentence_english":"cat"}',           '{"meaning":"cat","reading":"ねこ"}',             'seed', 'scene-01'),
('vocab', '{"sentence_ruby":"本","target":"本","sentence_english":"book"}',          '{"meaning":"book","reading":"ほん"}',            'seed', 'scene-02'),
('vocab', '{"sentence_ruby":"水","target":"水","sentence_english":"water"}',         '{"meaning":"water","reading":"みず"}',           'seed', 'scene-03'),
('vocab', '{"sentence_ruby":"電車","target":"電車","sentence_english":"train"}',     '{"meaning":"train","reading":"でんしゃ"}',       'seed', 'scene-04'),
('vocab', '{"sentence_ruby":"切符","target":"切符","sentence_english":"ticket"}',    '{"meaning":"ticket","reading":"きっぷ"}',        'seed', 'scene-05'),
('vocab', '{"sentence_ruby":"天気","target":"天気","sentence_english":"weather"}',   '{"meaning":"weather","reading":"てんき"}',       'seed', 'scene-06'),
('vocab', '{"sentence_ruby":"犬","target":"犬","sentence_english":"dog"}',           '{"meaning":"dog","reading":"いぬ"}',             'seed', 'scene-07'),
('vocab', '{"sentence_ruby":"鳥","target":"鳥","sentence_english":"bird"}',          '{"meaning":"bird","reading":"とり"}',            'seed', 'scene-08');

-- Drilled: boxes 3, 3, 4, 4, 5, 5 with review history, not due for days.
INSERT INTO review_state (item_id, box, next_review_at, last_reviewed_at, total_reviews, total_missed)
SELECT id,
       (ARRAY[3,3,4,4,5,5])[substring(external_id from 7)::int],
       now() + interval '5 days', now() - interval '2 days', 5, 1
  FROM items WHERE external_id IN ('scene-01','scene-02','scene-03','scene-04','scene-05','scene-06');
-- Not eligible: box 2.
INSERT INTO review_state (item_id, box, next_review_at, last_reviewed_at, total_reviews)
SELECT id, 2, now() + interval '1 day', now() - interval '2 days', 2 FROM items WHERE external_id = 'scene-07';

INSERT INTO tags (id, name, description) VALUES ('33333333-3333-3333-3333-333333333333', 'Coto Academy', '');
INSERT INTO item_tags (tag_id, item_id)
SELECT '33333333-3333-3333-3333-333333333333', id FROM items WHERE external_id IN ('scene-01', 'scene-03');
