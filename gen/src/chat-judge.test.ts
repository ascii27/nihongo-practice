import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { ChatJudgeOutput } from "@nihongo/shared";
import {
  buildJudgePrompt, parseJudgeOutput, validateJudgeOutput, fakeJudgeOutput, judgeChat,
  normalizeQuote, findQuote, type JudgeInput,
} from "./chat-judge.js";

const CARD1 = "00000000-0000-4000-8000-000000000001";
const CARD2 = "00000000-0000-4000-8000-000000000002";

const INPUT: JudgeInput = {
  brief: {
    scenario: { title: "At a café", description: "Order a drink.", partner: "a barista" },
    jlpt_level: "N5",
    targets: {
      cards: [
        { item_id: CARD1, skill: "vocab", word: "コーヒー", reading: "こーひー", meaning: "coffee" },
        { item_id: CARD2, skill: "grammar", word: "〜たい", reading: "", meaning: "want to" },
      ],
      mistakes: [],
    },
  },
  transcript: [
    { position: 0, role: "partner", text: "いらっしゃいませ。" },
    { position: 1, role: "learner", text: "ＡＢＣカフェ の コーヒーが のみます。" },
    { position: 2, role: "partner", text: "コーヒーですね。ケーキも食べたいですか。" },
    { position: 3, role: "learner", text: "はい、ケーキを食べたいです。" },
  ],
};

function out(over: Partial<ChatJudgeOutput> = {}): ChatJudgeOutput {
  return {
    summary: "Good job.",
    corrections: [{ quote: "コーヒーが のみます", kind: "particle", correction: "コーヒーを飲みます", explanation: "を marks the object." }],
    verdicts: [
      { item_id: CARD1, outcome: "used", quote: "コーヒーが" },
      { item_id: CARD2, outcome: "used", quote: "食べたいです" },
    ],
    areas: [{ area: "particles", rating: "needs_work", note: "を vs が." }],
    missing_words: [{ english: "cake", japanese: "ケーキ", reading: "けーき" }],
    ...over,
  };
}

describe("quote matching", () => {
  it("ignores character width and spacing", () => {
    expect(normalizeQuote("ＡＢＣ　ｶﾌｪ  です")).toBe("ABCカフェです");
    const learner = INPUT.transcript.filter((t) => t.role === "learner");
    expect(findQuote("ABCカフェのコーヒー", learner)).toBe(1);
    expect(findQuote("ＡＢＣカフェ　の", learner)).toBe(1);
    expect(findQuote("ケーキを 食べたい", learner)).toBe(3);
  });

  it("finds nothing for invented or partner-only text", () => {
    const learner = INPUT.transcript.filter((t) => t.role === "learner");
    expect(findQuote("紅茶をください", learner)).toBeNull();
    expect(findQuote("いらっしゃいませ", learner)).toBeNull();
    expect(findQuote("   ", learner)).toBeNull();
  });
});

describe("validateJudgeOutput", () => {
  it("keeps a grammar point slug only when it is in the catalog given", () => {
    const base = out().corrections[0]!;
    const input = { ...INPUT, grammar_points: [{ slug: "n5-20", title: "を", meaning: "object marker" }] };
    const j = validateJudgeOutput(out({
      corrections: [{ ...base, grammar_point: "N5-20" }, { ...base, grammar_point: "n1-999" }],
    }), input);
    expect(j.corrections.map((c) => c.grammar_point)).toEqual(["n5-20", null]);
    expect(buildJudgePrompt(input).user).toContain("n5-20: を — object marker");
  });

  it("passes an unclear verdict through", () => {
    const v = out().verdicts[0]!;
    const j = validateJudgeOutput(out({ verdicts: [{ ...v, outcome: "unclear" }] }), INPUT);
    expect(j.verdicts[0]!.outcome).toBe("unclear");
  });

  it("keeps quoted verdicts and corrections with their message", () => {
    const j = validateJudgeOutput(out(), INPUT);
    expect(j.verdicts).toEqual([
      { item_id: CARD1, outcome: "used", position: 1, quote: "コーヒーが", note: null },
      { item_id: CARD2, outcome: "used", position: 3, quote: "食べたいです", note: null },
    ]);
    expect(j.corrections).toEqual([
      { position: 1, quote: "コーヒーが のみます", kind: "particle", correction: "コーヒーを飲みます", explanation: "を marks the object.", grammar_point: null },
    ]);
    expect(j.summary).toBe("Good job.");
    expect(j.areas).toHaveLength(1);
    expect(j.missing_words).toHaveLength(1);
    expect(j.dropped).toEqual({ verdicts: 0, corrections: 0 });
  });

  it("drops invented quotes, quotes from the partner, unknown cards and duplicates", () => {
    const j = validateJudgeOutput(out({
      verdicts: [
        { item_id: CARD1, outcome: "used", quote: "コーヒーをください" },            // invented
        { item_id: CARD2, outcome: "used", quote: "食べたいですか" },               // partner's line
        { item_id: "00000000-0000-4000-8000-00000000000f", outcome: "used", quote: "はい" }, // not a target
        { item_id: CARD1, outcome: "misused", quote: "コーヒーが　のみます" },        // matches (width/space)
        { item_id: CARD1, outcome: "used", quote: "コーヒー" },                     // duplicate
      ],
      corrections: [{ quote: "紅茶", kind: "vocab", correction: "x", explanation: "y" }],
    }), INPUT);
    expect(j.verdicts).toEqual([{ item_id: CARD1, outcome: "misused", position: 1, quote: "コーヒーが　のみます", note: null }]);
    expect(j.corrections).toEqual([]);
    expect(j.dropped).toEqual({ verdicts: 4, corrections: 1 });
  });

  it("caps corrections per message", () => {
    const c = { quote: "コーヒー", kind: "other" as const, correction: "x", explanation: "y" };
    const j = validateJudgeOutput(out({ corrections: [c, c, c, c] }), INPUT);
    expect(j.corrections).toHaveLength(3);
    expect(j.dropped.corrections).toBe(1);
  });
});

describe("prompt and parse", () => {
  it("lists the cards by id and marks learner lines", () => {
    const p = buildJudgePrompt(INPUT);
    expect(p.user).toContain(`id ${CARD1} (vocab): コーヒー`);
    expect(p.user).toContain("#1 LEARNER:");
    expect(p.user).toContain("#0 partner:");
    expect(p.system).toMatch(/EXACTLY/);
  });

  it("says so when there are no cards", () => {
    const p = buildJudgePrompt({ ...INPUT, brief: { ...INPUT.brief, targets: { cards: [], mistakes: [] } } });
    expect(p.user).toContain("Practice cards: none.");
  });

  it("parses valid output and rejects a bad rating", () => {
    expect(parseJudgeOutput(JSON.stringify(out())).summary).toBe("Good job.");
    const bad = { ...out(), areas: [{ area: "x", rating: "great", note: "" }] };
    expect(() => parseJudgeOutput(JSON.stringify(bad))).toThrow(/chat judge schema/);
  });
});

describe("judgeChat", () => {
  const prev = process.env.NIHONGO_FAKE_AI;
  beforeEach(() => { delete process.env.NIHONGO_FAKE_AI; });
  afterEach(() => { if (prev === undefined) delete process.env.NIHONGO_FAKE_AI; else process.env.NIHONGO_FAKE_AI = prev; });

  it("makes one call over the transcript and validates it", async () => {
    let calls = 0;
    const client = { messages: { create: async () => {
      calls++;
      return { content: [{ type: "text", text: JSON.stringify(out()) }], usage: { input_tokens: 100, output_tokens: 50 } };
    } } };
    const r = await judgeChat({ ...INPUT, client });
    expect(calls).toBe(1);
    expect(r.judgement.verdicts).toHaveLength(2);
    expect(r.usage).toEqual({ input_tokens: 100, output_tokens: 50 });
  });

  it("has a fixed fake that credits words the learner typed", async () => {
    process.env.NIHONGO_FAKE_AI = "1";
    const r = await judgeChat(INPUT);
    expect(r.judgement.verdicts.map((v) => v.item_id)).toEqual([CARD1, CARD2]);
    expect(fakeJudgeOutput(INPUT).corrections).toEqual([]);
    const none = await judgeChat({ ...INPUT, brief: { ...INPUT.brief, targets: { cards: [], mistakes: [] } } });
    expect(none.judgement.verdicts).toEqual([]);
  });
});
