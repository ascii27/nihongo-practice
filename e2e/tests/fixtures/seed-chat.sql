-- Live chat (ASC-226): a small drilled deck (two vocab cards due, so a new
-- chat has targets), and one chat finished yesterday and already analysed —
-- six corrections, three cards moved, two study areas still open and a
-- missing word — so the analysis screen and its actions can be driven
-- without the judge (NIHONGO_FAKE_AI's judge never corrects anything).
TRUNCATE TABLE reviews, review_state, items, sessions, kanji, tags, lessons, scenes, scene_attempts,
  chats, chat_messages, chat_card_results, chat_mistakes, chat_study_areas, chat_hint_log RESTART IDENTITY CASCADE;
UPDATE app_settings SET daily_review_target = 30, jlpt_level = 'N5';

INSERT INTO items (id, skill, prompt, answer, source, external_id) VALUES
('a0000000-0000-4000-8000-000000000001', 'vocab', '{"sentence_ruby":"コーヒー","target":"コーヒー","sentence_english":"coffee"}', '{"meaning":"coffee","reading":"こーひー"}', 'seed', 'chat-01'),
('a0000000-0000-4000-8000-000000000002', 'vocab', '{"sentence_ruby":"水","target":"水","sentence_english":"water"}',               '{"meaning":"water","reading":"みず"}',      'seed', 'chat-02'),
('a0000000-0000-4000-8000-000000000003', 'vocab', '{"sentence_ruby":"電車","target":"電車","sentence_english":"train"}',           '{"meaning":"train","reading":"でんしゃ"}',  'seed', 'chat-03'),
('a0000000-0000-4000-8000-000000000004', 'vocab', '{"sentence_ruby":"切符","target":"切符","sentence_english":"ticket"}',          '{"meaning":"ticket","reading":"きっぷ"}',   'seed', 'chat-04');

INSERT INTO review_state (item_id, box, next_review_at, last_reviewed_at, total_reviews) VALUES
('a0000000-0000-4000-8000-000000000001', 2, now() - interval '1 day', now() - interval '4 days', 3),
('a0000000-0000-4000-8000-000000000002', 2, now() - interval '1 day', now() - interval '4 days', 3),
('a0000000-0000-4000-8000-000000000003', 3, now() + interval '5 days', now() - interval '2 days', 4),
('a0000000-0000-4000-8000-000000000004', 3, now() + interval '5 days', now() - interval '2 days', 4);

-- Yesterday's café chat.
INSERT INTO chats (id, scenario, jlpt_level, status, started_at, ended_at, targets,
                   analysis_status, analysis_started_at, analysis_attempt, analyzed_at, analysis)
VALUES ('c0000000-0000-4000-8000-000000000001', 'cafe', 'N5', 'ended',
        now() - interval '1 day 10 minutes', now() - interval '1 day', '{"cards":[],"mistakes":[]}',
        'done', now() - interval '1 day', gen_random_uuid(), now() - interval '1 day',
        '{"summary":"You ordered and asked about the menu. A few particles slipped.",
          "areas":[{"area":"Particles","rating":"needs_work","note":"を and が mixed up twice."},
                   {"area":"Politeness","rating":"strong","note":"です/ます all the way through."}],
          "missing_words":[{"english":"oat milk","japanese":"オーツミルク","reading":"おーつみるく","item_id":null}]}');

INSERT INTO chat_messages (chat_id, position, role, text, text_ruby, english, client_id) VALUES
('c0000000-0000-4000-8000-000000000001', 0, 'partner', 'いらっしゃいませ。', 'いらっしゃいませ。', 'Welcome.', NULL),
('c0000000-0000-4000-8000-000000000001', 1, 'learner', 'コーヒーがください。', NULL, NULL, gen_random_uuid()),
('c0000000-0000-4000-8000-000000000001', 2, 'partner', 'ホットですか。', 'ホットですか。', NULL, NULL),
('c0000000-0000-4000-8000-000000000001', 3, 'learner', 'はい、水も飲むたいです。', NULL, NULL, gen_random_uuid()),
('c0000000-0000-4000-8000-000000000001', 4, 'partner', 'かしこまりました。', 'かしこまりました。', NULL, NULL),
('c0000000-0000-4000-8000-000000000001', 5, 'learner', '電車で来たでした。', NULL, NULL, gen_random_uuid());

INSERT INTO chat_mistakes (chat_id, message_id, kind, original, correction, explanation, grammar_point_id)
SELECT 'c0000000-0000-4000-8000-000000000001', m.id, x.kind, x.original, x.correction, x.explanation,
       (SELECT id FROM grammar_points WHERE slug = 'n5-3')
  FROM (VALUES
    (1, 'particle',    'コーヒーが',     'コーヒーを',     'ください takes を for the thing you want.'),
    (3, 'conjugation', '飲むたい',       '飲みたい',       'たい attaches to the ます stem.'),
    (5, 'conjugation', '来たでした',     '来ました',       'Past polite is ました, not たでした.'),
    (3, 'grammar',     '水も飲む',       '水も飲みたい',   'Want to drink: 飲みたい, not 飲む.'),
    (1, 'politeness',  'ください',       'お願いします',   'お願いします sounds softer when ordering.'),
    (5, 'vocab',       '電車で来た',     '電車で来ました', 'Keep it polite to match the rest.')
  ) AS x(pos, kind, original, correction, explanation)
  JOIN chat_messages m ON m.chat_id = 'c0000000-0000-4000-8000-000000000001' AND m.position = x.pos;

INSERT INTO chat_card_results (chat_id, item_id, skill, word, outcome, effect) VALUES
('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'vocab', 'コーヒー', 'used',    'promoted'),
('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'vocab', '電車',     'misused', 'made_due'),
('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000004', 'vocab', '切符',     'unused',  'none');

INSERT INTO chat_study_areas (chat_id, position, skill, title, detail, grammar_point_id, occurrences)
SELECT 'c0000000-0000-4000-8000-000000000001', p.position, 'grammar', g.title, g.meaning, g.id, p.n
  FROM (VALUES (0, 'n5-3', 3), (1, 'n5-10', 2)) AS p(position, slug, n)
  JOIN grammar_points g ON g.slug = p.slug;
