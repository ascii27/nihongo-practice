import { describe, it, expect } from "vitest";
import { CHAT_SAMPLES, scoreJudgement, type ChatSample } from "./chat-samples.js";
import { buildJudgePrompt, normalizeQuote, type ChatJudgement } from "../chat-judge.js";

const learnerText = (s: ChatSample) => s.input.transcript.filter((t) => t.role === "learner").map((t) => t.text);

// The judgement a perfect judge would give: every card's first allowed
// outcome, quoting the first learner line that has the word; one correction
// per mustCorrect message; the missing words.
function ideal(s: ChatSample): ChatJudgement {
  const learner = s.input.transcript.filter((t) => t.role === "learner");
  const at = (part: string) => learner.find((t) => normalizeQuote(t.text).includes(normalizeQuote(part)))!;
  return {
    summary: "ok",
    verdicts: s.input.brief.targets.cards.flatMap((c) => {
      const outcome = s.expect.verdicts[c.item_id]![0]!;
      if (outcome === "absent") return [];
      const t = learner[0]!;
      return [{ item_id: c.item_id, outcome, position: t.position, quote: t.text, note: null }];
    }),
    corrections: (s.expect.mustCorrect ?? []).map((m) => ({
      position: at(m.message).position, quote: m.message, kind: m.kinds?.[0] ?? "other",
      correction: m.fix[0]!, explanation: "x", grammar_point: null,
    })),
    areas: [],
    missing_words: (s.expect.missingWords ?? []).map((o) => ({ english: "x", japanese: o[0]!, reading: "" })),
    dropped: { verdicts: 0, corrections: 0 },
  };
}

describe("chat samples", () => {
  it("cover the ten cases in the ticket, each with unique card ids", () => {
    expect(CHAT_SAMPLES.map((s) => s.id)).toEqual([
      "correct-use", "wrong-particle", "wrong-word", "fixed-later", "kana-spelling",
      "typo", "casual", "english-mixed", "copied", "above-level",
    ]);
    const ids = CHAT_SAMPLES.flatMap((s) => s.input.brief.targets.cards.map((c) => c.item_id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(CHAT_SAMPLES.map((s) => [s.id, s] as const))("%s: every expectation points at a real learner line and card", (_id, s) => {
    const lines = learnerText(s);
    const inSome = (part: string) => lines.some((l) => normalizeQuote(l).includes(normalizeQuote(part)));
    for (const m of s.expect.mustCorrect ?? []) expect(inSome(m.message), m.message).toBe(true);
    for (const m of s.expect.mayCorrect ?? []) expect(inSome(m), m).toBe(true);
    expect(Object.keys(s.expect.verdicts).sort()).toEqual(s.input.brief.targets.cards.map((c) => c.item_id).sort());
    // The prompt carries every card id and the whole transcript.
    const prompt = buildJudgePrompt(s.input).user;
    for (const c of s.input.brief.targets.cards) expect(prompt).toContain(c.item_id);
    for (const l of lines) expect(prompt).toContain(l);
  });

  it.each(CHAT_SAMPLES.map((s) => [s.id, s] as const))("%s: the ideal judgement passes", (_id, s) => {
    expect(scoreJudgement(s, ideal(s))).toEqual([]);
  });
});

describe("scoreJudgement", () => {
  const s = CHAT_SAMPLES.find((x) => x.id === "wrong-particle")!;
  const [noru, eki] = s.input.brief.targets.cards;

  it("flags a correction on a correct line", () => {
    const j = ideal(s);
    j.corrections.push({ position: 1, quote: "駅はどこですか", kind: "particle", correction: "駅がどこですか", explanation: "x", grammar_point: null });
    expect(scoreJudgement(s, j)).toEqual([expect.stringContaining("correct Japanese judged a mistake: 「駅はどこですか」")]);
  });

  it("flags a missed correction and a wrong kind", () => {
    const missed = ideal(s);
    missed.corrections = [];
    expect(scoreJudgement(s, missed)).toEqual(["no correction for 「電車を乗ります」"]);
    const kind = ideal(s);
    kind.corrections[0]!.kind = "vocab";
    expect(scoreJudgement(s, kind)).toEqual(["「電車を乗ります」 corrected as vocab, expected particle"]);
  });

  it("a correction elsewhere in the same message doesn't count for the span", () => {
    const w = CHAT_SAMPLES.find((x) => x.id === "wrong-word")!;
    const j = ideal(w);
    j.corrections = [{ ...j.corrections[0]!, quote: "あなたのペン", correction: "ペン" }];
    expect(scoreJudgement(w, j)).toEqual(["no correction for 「貸してもいいですか」"]);
  });

  it("counts a correction of the error however much of the line it quotes", () => {
    const j = ideal(s);
    j.corrections = [{ ...j.corrections[0]!, quote: "二番線の電車を", correction: "二番線の電車に" }];
    expect(scoreJudgement(s, j)).toEqual([]);
    const f = CHAT_SAMPLES.find((x) => x.id === "fixed-later")!;
    const k = ideal(f);
    k.corrections = [{ ...k.corrections[0]!, quote: "ラーメンを食べるたい", correction: "ラーメンを食べたい" }];
    expect(scoreJudgement(f, k)).toEqual([]);
  });

  it("doesn't count a correction of a scrap of the line, or with the wrong fix", () => {
    const scrap = ideal(s);
    scrap.corrections = [{ ...scrap.corrections[0]!, quote: "ます", correction: "ます" }];
    expect(scoreJudgement(s, scrap)).toEqual(["no correction for 「電車を乗ります」"]);
    const wrong = ideal(s);
    wrong.corrections = [{ ...wrong.corrections[0]!, correction: "電車で乗ります" }];
    expect(scoreJudgement(s, wrong)).toEqual(["no correction for 「電車を乗ります」"]);
  });

  it("flags a wrong or missing verdict", () => {
    const j = ideal(s);
    j.verdicts = j.verdicts.filter((v) => v.item_id !== eki!.item_id).map((v) => ({ ...v, outcome: "used" as const }));
    expect(scoreJudgement(s, j)).toEqual([
      `card ${noru!.word}: used, expected misused`,
      `card ${eki!.word}: absent, expected used`,
    ]);
  });

  it("flags a missing word that wasn't listed", () => {
    const e = CHAT_SAMPLES.find((x) => x.id === "english-mixed")!;
    const j = ideal(e);
    j.missing_words = [];
    expect(scoreJudgement(e, j)).toEqual(["missing word not listed: レシート / 領収書"]);
  });
});
