import { describe, it, expect } from "vitest";
import { pickCards, pickRecurringMistakes, selectChatTargets, type CardCandidate, type MistakeRow } from "./chat-targets.js";

let n = 0;
function card(over: Partial<CardCandidate> = {}): CardCandidate {
  n++;
  return {
    item_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    skill: "vocab", word: `w${n}`, reading: "", meaning: "m",
    due: false, tagged: false, recent: false,
    ...over,
  };
}
const many = (k: number, over: Partial<CardCandidate> = {}) => Array.from({ length: k }, () => card(over));
const rng = () => 0.42;

describe("pickCards (vocab: 8, about 5 due)", () => {
  it("takes 5 due and 3 others", () => {
    const due = many(10, { due: true });
    const other = many(10);
    const picked = pickCards([...due, ...other], 8, 5, rng);
    expect(picked).toHaveLength(8);
    expect(picked.filter((c) => c.due)).toHaveLength(5);
  });

  it("puts Coto Academy cards first in each group", () => {
    const due = [...many(6, { due: true }), ...many(2, { due: true, tagged: true })];
    const other = [...many(6), ...many(1, { tagged: true })];
    const picked = pickCards([...due, ...other], 8, 5, rng);
    expect(picked.filter((c) => c.tagged)).toHaveLength(3);
  });

  it("fills with due cards when there aren't enough others, and vice versa", () => {
    expect(pickCards([...many(10, { due: true }), ...many(1)], 8, 5, rng).filter((c) => c.due)).toHaveLength(7);
    expect(pickCards([...many(1, { due: true }), ...many(10)], 8, 5, rng).filter((c) => c.due)).toHaveLength(1);
  });

  it("skips cards from recent chats unless there aren't enough others", () => {
    const recentDue = many(5, { due: true, recent: true });
    const fresh = many(8);
    const a = pickCards([...recentDue, ...fresh], 8, 5, rng);
    expect(a.some((c) => c.recent)).toBe(false);
    const b = pickCards([...recentDue, ...many(3)], 8, 5, rng);
    expect(b).toHaveLength(8);
    expect(b.filter((c) => c.recent)).toHaveLength(5);
  });

  it("returns nothing when nothing is studied", () => {
    expect(pickCards([], 8, 5, rng)).toEqual([]);
  });
});

describe("selectChatTargets", () => {
  it("caps vocab at 8 and grammar at 2, due grammar first", () => {
    const t = selectChatTargets([
      ...many(12, { due: true }), ...many(4),
      ...many(3, { skill: "grammar" }), ...many(1, { skill: "grammar", due: true, word: "〜たい" }),
    ], [], rng);
    expect(t.cards.filter((c) => c.skill === "vocab")).toHaveLength(8);
    const g = t.cards.filter((c) => c.skill === "grammar");
    expect(g).toHaveLength(2);
    expect(g.map((c) => c.word)).toContain("〜たい");
    expect(Object.keys(t.cards[0]!).sort()).toEqual(["item_id", "meaning", "reading", "skill", "word"]);
  });

  it("is empty with no studied cards and no mistakes", () => {
    expect(selectChatTargets([], [], rng)).toEqual({ cards: [], mistakes: [] });
  });
});

describe("pickRecurringMistakes", () => {
  const m = (kind: MistakeRow["kind"], day: number, original = `o${day}`): MistakeRow => ({
    kind, original, correction: `c${day}`, explanation: "e", created_at: new Date(Date.UTC(2026, 11, day)),
  });

  it("keeps kinds seen at least twice, most frequent first, with the latest example", () => {
    const out = pickRecurringMistakes([
      m("particle", 1), m("particle", 5, "latest"), m("particle", 3),
      m("conjugation", 2), m("conjugation", 4),
      m("politeness", 6), m("vocab", 7), m("vocab", 8),
    ]);
    expect(out.map((x) => x.kind)).toEqual(["particle", "vocab"]);
    expect(out[0]).toMatchObject({ count: 3, original: "latest", correction: "c5" });
  });

  it("ignores one-off mistakes", () => {
    expect(pickRecurringMistakes([m("particle", 1), m("vocab", 2)])).toEqual([]);
  });
});
