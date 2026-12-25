-- seed-chat plus an active "Just chat" conversation 30 messages long (15
-- each, the partner's line last), the longest a screen has to hold in the fit checks.
\ir seed-chat.sql

INSERT INTO chats (id, scenario, jlpt_level, status, started_at, targets)
VALUES ('c0000000-0000-4000-8000-000000000002', 'free', 'N5', 'active', now() - interval '20 minutes', '{"cards":[],"mistakes":[]}');

INSERT INTO chat_messages (chat_id, position, role, text, text_ruby, client_id)
SELECT 'c0000000-0000-4000-8000-000000000002', i,
       CASE WHEN i % 2 = 1 THEN 'partner' ELSE 'learner' END,
       CASE WHEN i % 2 = 1 THEN '週末は何をしましたか。友達と出かけましたか。' ELSE '土曜日に友達と映画を見ました。とても面白かったです。' END,
       CASE WHEN i % 2 = 1 THEN '<ruby>週末<rt>しゅうまつ</rt></ruby>は<ruby>何<rt>なに</rt></ruby>をしましたか。<ruby>友達<rt>ともだち</rt></ruby>と<ruby>出<rt>で</rt></ruby>かけましたか。' END,
       CASE WHEN i % 2 = 0 THEN gen_random_uuid() END
  FROM generate_series(0, 29) AS i;
