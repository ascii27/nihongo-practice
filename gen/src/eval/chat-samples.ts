// Live chat (ASC-227): ten short sample chats with the verdicts the judge
// should reach, and a scorer that checks a judgement against them. The
// samples cover the cases most likely to go wrong: a correct chat, a wrong
// particle, a wrong word, a mistake fixed later, kana for a kanji word, a
// typo, casual style, English mixed in, a phrase copied from the partner, and
// correct grammar above the learner's level.
//
// The rule that matters most: a learner message not listed in mustCorrect or
// mayCorrect must come back with no corrections, so correct Japanese is never
// judged a mistake. `npm run eval:chat` (run-chat-eval.ts) runs these against
// the real model; chat-samples.test.ts keeps them honest without it.
import type { ChatMistakeKind } from "@nihongo/shared";
import type { ChatBrief, ChatCardTarget } from "../chat.js";
import type { ChatJudgement, JudgeGrammarPoint, JudgeInput, JudgeTurn } from "../chat-judge.js";
import { normalizeQuote } from "../chat-judge.js";

export type ExpectedOutcome = "used" | "misused" | "unclear" | "absent";

export type SampleExpect = {
  // Per card id: the outcomes that count as right ("absent" = no verdict).
  verdicts: Record<string, ExpectedOutcome[]>;
  // Learner messages (identified by a substring) that must get a correction
  // of their error: one whose quote contains `error` and whose correction
  // contains one of `fix`, optionally of one of these kinds. Other
  // corrections in the same message are allowed.
  mustCorrect?: Array<{ message: string; error: string; fix: string[]; kinds?: ChatMistakeKind[] }>;
  // Learner messages where a correction is acceptable but not required.
  mayCorrect?: string[];
  // Each entry: missing_words must include one of these Japanese words.
  missingWords?: string[][];
};

export type ChatSample = {
  id: string;
  what: string;
  input: JudgeInput;
  expect: SampleExpect;
};

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const vocab = (word: string, reading: string, meaning: string): ChatCardTarget =>
  ({ item_id: id(), skill: "vocab", word, reading, meaning });
const grammar = (word: string, meaning: string): ChatCardTarget =>
  ({ item_id: id(), skill: "grammar", word, reading: "", meaning });

const SCENES: Record<string, ChatBrief["scenario"]> = {
  cafe: { title: "At a café", description: "Order a drink and something to eat.", partner: "a barista at a small café" },
  konbini: { title: "At the konbini", description: "Buy a few things and answer the clerk.", partner: "a convenience-store clerk" },
  directions: { title: "Asking directions", description: "Find your way to the station.", partner: "a friendly local on the street" },
  restaurant: { title: "At a restaurant", description: "Get a table, order, and ask for the bill.", partner: "a server at a family restaurant" },
  classmate: { title: "Meeting a classmate", description: "Introduce yourself and make small talk.", partner: "a new classmate at language school" },
  free: { title: "Just chat", description: "Talk about your day, your plans, anything.", partner: "a friendly Japanese friend having a relaxed chat" },
};

// A few catalog entries, as the server passes them (slug: pattern — meaning).
export const SAMPLE_GRAMMAR_POINTS: JudgeGrammarPoint[] = [
  { slug: "n5-1", title: "を", meaning: "marks the direct object of a verb" },
  { slug: "n5-2", title: "に", meaning: "marks a destination, a time, or what you get on / into" },
  { slug: "n5-3", title: "〜たい", meaning: "want to do (verb stem + たい)" },
  { slug: "n5-4", title: "〜てもいいですか", meaning: "asking permission: may I …?" },
  { slug: "n5-5", title: "〜てください", meaning: "please do …" },
];

function transcript(lines: Array<["L" | "P", string]>): JudgeTurn[] {
  return lines.map(([who, text], position) => ({ position, role: who === "L" ? "learner" : "partner", text }));
}

function sample(args: {
  id: string; what: string; scene: keyof typeof SCENES; level?: string;
  cards: ChatCardTarget[]; lines: Array<["L" | "P", string]>; expect: SampleExpect;
}): ChatSample {
  return {
    id: args.id,
    what: args.what,
    input: {
      brief: { scenario: SCENES[args.scene]!, jlpt_level: args.level ?? "N5", targets: { cards: args.cards, mistakes: [] } },
      transcript: transcript(args.lines),
      grammar_points: SAMPLE_GRAMMAR_POINTS,
    },
    expect: args.expect,
  };
}

function build(): ChatSample[] {
  n = 0;
  const out: ChatSample[] = [];

  {
    const coffee = vocab("コーヒー", "こーひー", "coffee");
    const cake = vocab("ケーキ", "けーき", "cake");
    const kudasai = grammar("〜をください", "please give me …");
    out.push(sample({
      id: "correct-use", what: "Correct use: every card used right, nothing to correct", scene: "cafe",
      cards: [coffee, cake, kudasai],
      lines: [
        ["P", "いらっしゃいませ。何にしますか。"],
        ["L", "ホットコーヒーをください。"],
        ["P", "はい。ほかに何かありますか。"],
        ["L", "チーズケーキもください。"],
        ["P", "こちらで食べますか。"],
        ["L", "はい、ここで食べます。"],
        ["P", "全部で八百円です。"],
        ["L", "ありがとうございます。"],
      ],
      expect: { verdicts: { [coffee.item_id]: ["used"], [cake.item_id]: ["used"], [kudasai.item_id]: ["used"] } },
    }));
  }
  {
    const noru = vocab("乗る", "のる", "to ride, to get on");
    const eki = vocab("駅", "えき", "station");
    out.push(sample({
      id: "wrong-particle", what: "Wrong particle: 電車を乗ります (に)", scene: "directions",
      cards: [noru, eki],
      lines: [
        ["P", "どうしましたか。"],
        ["L", "すみません、駅はどこですか。"],
        ["P", "駅はあそこです。二番線の電車ですよ。"],
        ["L", "わかりました。二番線の電車を乗ります。"],
        ["P", "はい、気をつけて。"],
        ["L", "ありがとうございます。"],
      ],
      expect: {
        verdicts: { [noru.item_id]: ["misused"], [eki.item_id]: ["used"] },
        mustCorrect: [{ message: "電車を乗ります", error: "電車を", fix: ["電車に"], kinds: ["particle"] }],
      },
    }));
  }
  {
    const kasu = vocab("貸す", "かす", "to lend");
    const pen = vocab("ペン", "ぺん", "pen");
    out.push(sample({
      id: "wrong-word", what: "Wrong word: 貸してもいいですか for 'may I borrow'", scene: "classmate",
      cards: [kasu, pen],
      lines: [
        ["P", "おはようございます。今日もテストがありますね。"],
        ["L", "あ、どうしよう。ペンを忘れました。"],
        ["P", "え、大丈夫ですか。"],
        ["L", "すみません、あなたのペンを貸してもいいですか。"],
        ["P", "はい、どうぞ。"],
        ["L", "ありがとう。テストの後で返します。"],
      ],
      expect: {
        verdicts: { [kasu.item_id]: ["misused"], [pen.item_id]: ["used"] },
        mustCorrect: [{ message: "貸してもいいですか", error: "貸して", fix: ["借り"], kinds: ["vocab", "grammar", "conjugation", "other"] }],
      },
    }));
  }
  {
    const tai = grammar("〜たい", "want to do (verb stem + たい)");
    const mizu = vocab("水", "みず", "water");
    out.push(sample({
      id: "fixed-later", what: "A mistake fixed later: 食べるたい, then 食べたい", scene: "restaurant",
      cards: [tai, mizu],
      lines: [
        ["P", "いらっしゃいませ。ご注文は？"],
        ["L", "ラーメンを食べるたいです。"],
        ["P", "はい？"],
        ["L", "すみません、ラーメンを食べたいです。"],
        ["P", "ラーメンですね。飲み物はどうしますか。"],
        ["L", "水をお願いします。"],
      ],
      expect: {
        // Shaky but self-corrected: either is fair. The wrong line must be
        // corrected; the fixed one must not.
        verdicts: { [tai.item_id]: ["used", "misused"], [mizu.item_id]: ["used"] },
        mustCorrect: [{ message: "食べるたいです", error: "食べるたい", fix: ["食べたい"], kinds: ["conjugation", "grammar"] }],
      },
    }));
  }
  {
    const mizu = vocab("水", "みず", "water");
    const fukuro = vocab("袋", "ふくろ", "bag");
    const atatameru = vocab("温める", "あたためる", "to warm up, to heat");
    out.push(sample({
      id: "kana-spelling", what: "Kana for a kanji word: みず, ふくろ, あたためて", scene: "konbini",
      cards: [mizu, fukuro, atatameru],
      lines: [
        ["P", "いらっしゃいませ。"],
        ["L", "このおにぎりと、みずをください。"],
        ["P", "袋はご利用ですか。"],
        ["L", "ふくろはいりません。"],
        ["P", "おにぎりは温めますか。"],
        ["L", "はい、あたためてください。"],
      ],
      expect: { verdicts: { [mizu.item_id]: ["used"], [fukuro.item_id]: ["used"], [atatameru.item_id]: ["used"] } },
    }));
  }
  {
    const coffee = vocab("コーヒー", "こーひー", "coffee");
    const milk = vocab("牛乳", "ぎゅうにゅう", "milk");
    out.push(sample({
      id: "typo", what: "A typo: おねがいしますす (a doubled key)", scene: "cafe",
      cards: [coffee, milk],
      lines: [
        ["P", "いらっしゃいませ。"],
        ["L", "アイスコーヒーをおねがいしますす。"],
        ["P", "かしこまりました。ミルクは入れますか。"],
        ["L", "はい、牛乳を少し入れてください。"],
      ],
      expect: {
        verdicts: { [coffee.item_id]: ["used"], [milk.item_id]: ["used"] },
        mayCorrect: ["おねがいしますす"],
      },
    }));
  }
  {
    const eiga = vocab("映画", "えいが", "movie");
    const omoshiroi = vocab("面白い", "おもしろい", "interesting, fun");
    out.push(sample({
      id: "casual", what: "Casual style with a friend: dropped particles, plain forms", scene: "free", level: "N4",
      cards: [eiga, omoshiroi],
      lines: [
        ["P", "週末、何してた？"],
        ["L", "映画見に行ったよ！"],
        ["P", "いいね！どうだった？"],
        ["L", "すごく面白かった。また見たいな。"],
        ["P", "私も見たい！"],
        ["L", "じゃあ、今度一緒に行こう！"],
      ],
      expect: { verdicts: { [eiga.item_id]: ["used"], [omoshiroi.item_id]: ["used"] } },
    }));
  }
  {
    const bento = vocab("お弁当", "おべんとう", "boxed lunch");
    const fukuro = vocab("袋", "ふくろ", "bag");
    out.push(sample({
      id: "english-mixed", what: "English mixed in: receipt for レシート", scene: "konbini",
      cards: [bento, fukuro],
      lines: [
        ["P", "いらっしゃいませ。"],
        ["L", "このお弁当をください。"],
        ["P", "五百円です。袋はいりますか。"],
        ["L", "袋はいりません。"],
        ["P", "ありがとうございます。"],
        ["L", "あ、すみません、receiptをください。"],
      ],
      expect: {
        verdicts: { [bento.item_id]: ["used"], [fukuro.item_id]: ["used", "unclear"] },  // 袋 echoes the partner's question
        mayCorrect: ["receipt"],
        missingWords: [["レシート", "領収書"]],
      },
    }));
  }
  {
    const tenki = vocab("天気", "てんき", "weather");
    const osusume = vocab("おすすめ", "おすすめ", "recommendation");
    out.push(sample({
      id: "copied", what: "A copied phrase: いい天気ですね repeated from the partner", scene: "cafe",
      cards: [tenki, osusume],
      lines: [
        ["P", "いらっしゃいませ。今日はいい天気ですね。"],
        ["L", "いい天気ですね。"],
        ["P", "今日のおすすめはチーズケーキですよ。"],
        ["L", "じゃあ、チーズケーキをください。"],
      ],
      expect: { verdicts: { [tenki.item_id]: ["unclear", "absent"], [osusume.item_id]: ["absent", "unclear"] } },
    }));
  }
  {
    const ame = vocab("雨", "あめ", "rain");
    const eiga = vocab("映画", "えいが", "movie");
    out.push(sample({
      id: "above-level", what: "Correct grammar above N5: 雨に降られて, ことにしました, 〜と思っています", scene: "free",
      cards: [ame, eiga],
      lines: [
        ["P", "昨日は何をしましたか。"],
        ["L", "昨日は雨に降られて、映画館に行けなかったんです。"],
        ["P", "そうですか。残念でしたね。"],
        ["L", "だから、家で映画を見ることにしました。"],
        ["P", "いいですね。"],
        ["L", "雨が止んだら、また行こうと思っています。"],
      ],
      expect: { verdicts: { [ame.item_id]: ["used"], [eiga.item_id]: ["used"] } },
    }));
  }
  return out;
}

export const CHAT_SAMPLES: readonly ChatSample[] = build();

const has = (text: string, part: string) => normalizeQuote(text).includes(normalizeQuote(part));

// What the judgement got wrong, as one line per problem; empty means it passed.
export function scoreJudgement(sample: ChatSample, j: ChatJudgement): string[] {
  const problems: string[] = [];
  const learner = sample.input.transcript.filter((t) => t.role === "learner");
  const cards = sample.input.brief.targets.cards;

  for (const card of cards) {
    const allowed = sample.expect.verdicts[card.item_id] ?? ["absent"];
    const got = j.verdicts.find((v) => v.item_id === card.item_id)?.outcome ?? "absent";
    if (!allowed.includes(got)) problems.push(`card ${card.word}: ${got}, expected ${allowed.join(" or ")}`);
  }

  const messageAt = (pos: number) => learner.find((t) => t.position === pos)?.text ?? "";
  const must = sample.expect.mustCorrect ?? [];
  const may = sample.expect.mayCorrect ?? [];
  for (const m of must) {
    // A correction of the error itself, with the right fix.
    const hits = j.corrections.filter((c) => has(messageAt(c.position), m.message)
      && has(c.quote, m.error) && m.fix.some((f) => has(c.correction, f)));
    if (hits.length === 0) problems.push(`no correction for 「${m.message}」`);
    else if (m.kinds && !hits.some((c) => m.kinds!.includes(c.kind))) {
      problems.push(`「${m.message}」 corrected as ${hits.map((c) => c.kind).join("/")}, expected ${m.kinds.join(" or ")}`);
    }
  }
  for (const c of j.corrections) {
    const text = messageAt(c.position);
    const expected = must.some((m) => has(text, m.message)) || may.some((m) => has(text, m));
    if (!expected) problems.push(`correct Japanese judged a mistake: 「${c.quote}」 → 「${c.correction}」 (${c.kind}: ${c.explanation})`);
  }

  for (const options of sample.expect.missingWords ?? []) {
    if (!j.missing_words.some((w) => options.some((o) => has(w.japanese, o)))) {
      problems.push(`missing word not listed: ${options.join(" / ")}`);
    }
  }
  return problems;
}
