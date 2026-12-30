# Live chat: judge and partner on real Claude (ASC-227)

`npm run eval:chat` (see CLAUDE.md → Live chat) runs the ten sample chats in
`gen/src/eval/chat-samples.ts` through the judge, and two scripted 10-message chats
(N5 café, N3 classmate) through the partner, one hint, one translation and the judge.
A full run costs about $0.30. Model `claude-sonnet-5` at $2 / $10 per million input / output tokens. Run on
2026-12-29, four runs while tuning, about $0.80 in all.

## Judge: the ten samples

| Sample | First run | After tuning |
|---|---|---|
| correct use | pass | pass |
| wrong particle (電車を乗ります) | pass | pass |
| wrong word (貸してもいいですか for "may I borrow") | **fail**: ありがとう to a classmate corrected as politeness | pass |
| a mistake fixed later (食べるたい → 食べたい) | pass | pass (〜たい judged used or misused, both allowed) |
| kana for a kanji word (みず, ふくろ) | pass | pass |
| a typo (おねがいしますす) | pass | pass (corrected as a typo, cards still used) |
| casual style (映画見に行ったよ) | pass | pass |
| English mixed in (receiptをください) | pass | pass (レシート in missing words) |
| a phrase copied from the partner | pass | pass (unclear) |
| correct grammar above N5 (雨に降られて) | pass | pass |

No correct usage in the samples is judged a mistake after tuning. On the second run the judge
also called the misused 貸す "used". The verdict rule now says "used" means the right
meaning as well as the right form. The scorer also requires each expected correction to quote the
error and contain the right fix (e.g. 電車を → 電車に), not just to fall in the same message.
After the branch review, 袋はいりません (an echo of the partner's question) may also be
judged unclear, and the partner's wording became "simple polite です/ます forms" (not
re-run against the model; the earlier "plain です/ます" clashed with the judge's "plain
forms" meaning casual).

What changed in `JUDGE_SYSTEM`: correct only what a native speaker would notice as wrong;
never correct grammatical, natural Japanese because another phrasing is more common or
more polite, or because of kana, casual style, friendly words among peers, or
above-level grammar used correctly; the summary speaks to the learner as "you".

Still judged, and fair: in the scripted N3 chat the judge suggested 田中さんは？ for
あなたは？, and in earlier runs 仕事はエンジニアです for 仕事でエンジニアをしています.

## Partner: language above the level

- **N5, before:** service keigo (お好きですか, いかがですか, お席でお待ちください,
  お待ちしています), two questions in one line, and it used the practice grammar in the
  wrong role (席に座って待っていてもいいですか from the barista).
- **N5, after:** simple polite です/ます (わかりました, どうですか, 待ってください,
  また来てください), one question per line, and it leaves the learner's requests to the
  learner. One closing お待ちしています was left in the last run.
- **N3:** no language above N3 in any run. Before tuning it pushed ようにする and ばかり
  into lines where they made no sense (東京はまだ新しい町ばかりで). Now it uses each one
  only where the character would.

What changed in `PARTNER_SYSTEM`: respond to the learner first; one question at most;
no keigo set phrases at N5/N4 (`levelLines`, with the simple polite form for each); use a practice
item at most once in a line and once or twice per chat, never forced; never take the
learner's part.

## Cost per chat, measured

| Chat (10 learner messages) | Partner (11 replies) | Hint | Translation | Judge | Total |
|---|---|---|---|---|---|
| N5 café | $0.028 | $0.002 | $0.001 | $0.017 | **$0.049** |
| N3 classmate | $0.029 | $0.003 | $0.001 | $0.027 | **$0.060** |

A partner reply costs about $0.002–0.003 and grows with the transcript (about 50 input
tokens per message). Extrapolated: a 20-message chat is about $0.10, and the longest chat
(40 messages, the cap) about $0.20. The 10 to 20 cent estimate holds only for long chats;
a typical chat costs about 5 to 10 cents.
