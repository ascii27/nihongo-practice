// Live chat (ASC-227): run the judge over the ten sample chats, and two
// scripted chats (N5 and N3) through the real partner, hint, translation and
// judge, against the real model. It spends API credit, so it never runs in
// tests or CI: `npm run eval:chat` with ANTHROPIC_API_KEY set.
//
//   npm run eval:chat                 # both parts
//   npm run eval:chat -- judge        # only the ten samples
//   npm run eval:chat -- partner      # only the two scripted chats
//   NIHONGO_FAKE_AI=1 npm run eval:chat   # free dry run on the fakes
//
// Prints each sample's result, every partner line (to read for language above
// the level), and what each call and each whole chat cost.
import {
  generatePartnerReply, generateChatHint, generateChatTranslation,
  type ChatBrief, type ChatTurn,
} from "../chat.js";
import { judgeChat, parseJudgeOutput, type JudgeTurn } from "../chat-judge.js";
import { computeCost, MODEL, type Usage } from "../pricing.js";
import { CHAT_SAMPLES, SAMPLE_GRAMMAR_POINTS, scoreJudgement } from "./chat-samples.js";

const add = (a: Usage, b: Usage): Usage => ({ input_tokens: a.input_tokens + b.input_tokens, output_tokens: a.output_tokens + b.output_tokens });
const ZERO: Usage = { input_tokens: 0, output_tokens: 0 };
const usd = (u: Usage) => `$${computeCost(u).toFixed(4)}`;
const tokens = (u: Usage) => `${u.input_tokens} in / ${u.output_tokens} out`;

async function runJudge(): Promise<{ failed: number; usage: Usage }> {
  console.log(`\n=== Judge: ${CHAT_SAMPLES.length} sample chats (${MODEL}) ===`);
  let failed = 0;
  let total = ZERO;
  for (const s of CHAT_SAMPLES) {
    const { judgement, usage, raw } = await judgeChat(s.input);
    total = add(total, usage);
    const problems = scoreJudgement(s, judgement);
    if (problems.length > 0) failed++;
    console.log(`\n[${problems.length === 0 ? "PASS" : "FAIL"}] ${s.id} — ${s.what}  (${tokens(usage)}, ${usd(usage)})`);
    for (const p of problems) console.log(`   ✗ ${p}`);
    for (const v of judgement.verdicts) console.log(`   verdict ${v.outcome.padEnd(7)} 「${v.quote}」${v.note ? ` — ${v.note}` : ""}`);
    for (const c of judgement.corrections) console.log(`   fix ${c.kind}: 「${c.quote}」 → 「${c.correction}」 ${c.explanation}`);
    for (const w of judgement.missing_words) console.log(`   missing ${w.japanese}（${w.reading}）= ${w.english}`);
    if (judgement.dropped.verdicts + judgement.dropped.corrections > 0) {
      console.log(`   dropped (unknown card, repeat, or quote not found): ${judgement.dropped.verdicts} verdicts, ${judgement.dropped.corrections} corrections`);
      const out = parseJudgeOutput(raw);
      for (const v of out.verdicts) if (!judgement.verdicts.some((k) => k.item_id === v.item_id && k.quote === v.quote)) console.log(`     - verdict ${v.outcome} 「${v.quote}」`);
      for (const c of out.corrections) if (!judgement.corrections.some((k) => k.quote === c.quote)) console.log(`     - fix ${c.kind} 「${c.quote}」 → 「${c.correction}」`);
    }
  }
  console.log(`\nJudge: ${CHAT_SAMPLES.length - failed}/${CHAT_SAMPLES.length} passed; ${tokens(total)}, ${usd(total)}, ${usd({ input_tokens: total.input_tokens / CHAT_SAMPLES.length, output_tokens: total.output_tokens / CHAT_SAMPLES.length })} per judgement`);
  return { failed, usage: total };
}

type Script = { brief: ChatBrief; learner: string[] };

const SCRIPTS: Script[] = [
  {
    brief: {
      scenario: { title: "At a café", description: "Order a drink and something to eat.", partner: "a barista at a small café" },
      jlpt_level: "N5",
      targets: {
        cards: [
          { item_id: "00000000-0000-4000-8000-000000000101", skill: "vocab", word: "紅茶", reading: "こうちゃ", meaning: "black tea" },
          { item_id: "00000000-0000-4000-8000-000000000102", skill: "vocab", word: "甘い", reading: "あまい", meaning: "sweet" },
          { item_id: "00000000-0000-4000-8000-000000000103", skill: "vocab", word: "砂糖", reading: "さとう", meaning: "sugar" },
          { item_id: "00000000-0000-4000-8000-000000000104", skill: "vocab", word: "席", reading: "せき", meaning: "seat" },
          { item_id: "00000000-0000-4000-8000-000000000105", skill: "grammar", word: "〜てもいいですか", reading: "", meaning: "asking permission: may I …?" },
        ],
        mistakes: [{ kind: "particle", count: 2, original: "コーヒーがください", correction: "コーヒーをください", explanation: "を marks what you ask for." }],
      },
    },
    learner: [
      "こんにちは。紅茶をください。",
      "ホットでお願いします。",
      "砂糖はいりません。",
      "甘いケーキはありますか。",
      "じゃあ、チーズケーキもください。",
      "ここで食べます。窓の近くの席に座ってもいいですか。",
      "ありがとうございます。この店はいつも人が多いですか。",
      "そうですか。私は毎週土曜日に来ます。",
      "カードで払ってもいいですか。",
      "ありがとうございました。また来ます。",
    ],
  },
  {
    brief: {
      scenario: { title: "Meeting a classmate", description: "Introduce yourself and make small talk.", partner: "a new classmate at language school" },
      jlpt_level: "N3",
      targets: {
        cards: [
          { item_id: "00000000-0000-4000-8000-000000000201", skill: "vocab", word: "締め切り", reading: "しめきり", meaning: "deadline" },
          { item_id: "00000000-0000-4000-8000-000000000202", skill: "vocab", word: "慣れる", reading: "なれる", meaning: "to get used to" },
          { item_id: "00000000-0000-4000-8000-000000000203", skill: "vocab", word: "引っ越す", reading: "ひっこす", meaning: "to move house" },
          { item_id: "00000000-0000-4000-8000-000000000204", skill: "grammar", word: "〜ようにする", reading: "", meaning: "make an effort to, try to make a habit of" },
          { item_id: "00000000-0000-4000-8000-000000000205", skill: "grammar", word: "〜ばかり", reading: "", meaning: "nothing but; just did" },
        ],
        mistakes: [],
      },
    },
    learner: [
      "はじめまして。マイケルです。先月、東京に引っ越してきました。",
      "アメリカから来ました。仕事でエンジニアをしています。",
      "まだ東京の生活に慣れていないんですが、毎日楽しいです。",
      "そうですね、電車が混んでいて大変です。",
      "最近は仕事ばかりで、あまり勉強する時間がないんです。",
      "来週、プロジェクトの締め切りがあるので、ちょっと忙しいです。",
      "でも、毎日三十分は日本語を勉強するようにしています。",
      "週末はよく公園を散歩します。あなたは？",
      "いいですね。今度一緒に行きませんか。",
      "じゃあ、また来週の授業で会いましょう。",
    ],
  },
];

async function runScript(script: Script): Promise<Usage> {
  const { brief } = script;
  console.log(`\n=== Partner at ${brief.jlpt_level}: ${brief.scenario.title} (${script.learner.length} learner messages) ===`);
  const turns: ChatTurn[] = [];
  let partner = ZERO;
  const say = async () => {
    const { reply, usage } = await generatePartnerReply({ brief, turns });
    partner = add(partner, usage);
    turns.push({ role: "partner", text: reply });
    console.log(`  P: ${reply}   (${tokens(usage)})`);
  };
  await say();
  for (const line of script.learner) {
    turns.push({ role: "learner", text: line });
    console.log(`  L: ${line}`);
    await say();
  }
  // One hint (mid-chat) and one translation, as a learner might use them.
  const mid = turns.slice(0, 7);
  const hint = await generateChatHint({ brief, turns: mid });
  console.log(`  hint after #${mid.length - 1}: ${hint.suggestions.map((s) => `${s.jp} (${s.en})`).join(" | ")}   (${tokens(hint.usage)})`);
  const tr = await generateChatTranslation({ scenario: brief.scenario, line: turns[2]!.text, context: turns.slice(0, 2) });
  console.log(`  translate #2: ${tr.english}   (${tokens(tr.usage)})`);

  const transcript: JudgeTurn[] = turns.map((t, position) => ({ position, role: t.role, text: t.text }));
  const { judgement, usage: judge } = await judgeChat({ brief, transcript, grammar_points: SAMPLE_GRAMMAR_POINTS });
  console.log(`  judge: ${judgement.summary}   (${tokens(judge)})`);
  for (const v of judgement.verdicts) console.log(`    verdict ${v.outcome.padEnd(7)} 「${v.quote}」`);
  for (const c of judgement.corrections) console.log(`    fix ${c.kind}: 「${c.quote}」 → 「${c.correction}」 ${c.explanation}`);

  const total = [hint.usage, tr.usage, judge].reduce(add, partner);
  console.log(`  cost: partner ${usd(partner)} (${script.learner.length + 1} replies), hint ${usd(hint.usage)}, translation ${usd(tr.usage)}, judge ${usd(judge)}`);
  console.log(`  whole chat: ${tokens(total)}, ${usd(total)}`);
  return total;
}

async function main(): Promise<void> {
  // NIHONGO_FAKE_AI=1 is a free dry run of the plumbing (the fake judge
  // corrects nothing, so the mistake samples fail).
  if (process.env.NIHONGO_FAKE_AI === "1") console.log("Dry run on the fake AI: nothing is judged for real and costs are zero.");
  else if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");
  const part = process.argv[2] ?? "all";
  let failed = 0;
  if (part === "all" || part === "judge") failed = (await runJudge()).failed;
  if (part === "all" || part === "partner") {
    const costs: number[] = [];
    for (const s of SCRIPTS) costs.push(computeCost(await runScript(s)));
    console.log(`\nMeasured cost per ${SCRIPTS[0]!.learner.length}-message chat: ${costs.map((c) => `$${c.toFixed(4)}`).join(", ")}`);
  }
  if (failed > 0) process.exitCode = 1;
}

await main();
