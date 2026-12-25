import { describe, it, expect } from "vitest";
import { chooseMover, groupOutcome, outcomeOf, planMove, wordKey, type MoveState } from "./chat-analysis.js";

const NOW = new Date("2026-12-25T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function state(over: Partial<MoveState> = {}): MoveState {
  return {
    item_id: "a", box: 2, next_review_at: new Date(NOW.getTime() - DAY), last_reviewed_at: new Date(NOW.getTime() - 4 * DAY),
    total_reviews: 5, total_missed: 1, suspended: false, ...over,
  };
}
const due = state();
const notDue = state({ next_review_at: new Date(NOW.getTime() + 2 * DAY) });

describe("planMove: the movement table", () => {
  it("used + due: up one box, normal next interval", () => {
    const m = planMove("used", due, NOW);
    expect(m.effect).toBe("promoted");
    expect(m.review).toBe("got_it");
    expect(m.next!.box).toBe(3);
    expect(m.next!.next_review_at.getTime()).toBe(NOW.getTime() + 7 * DAY);
    expect(m.next!.last_reviewed_at).toEqual(NOW);
  });

  it("used + not due: no change", () => {
    expect(planMove("used", notDue, NOW)).toEqual({ effect: "none" });
  });

  it("misused + due: stays due, same box, logged as missed", () => {
    expect(planMove("misused", due, NOW)).toEqual({ effect: "kept_due", review: "missed" });
  });

  it("misused + not due: due now, same box", () => {
    const m = planMove("misused", notDue, NOW);
    expect(m.effect).toBe("made_due");
    expect(m.review).toBe("missed");
    expect(m.next).toEqual({ box: 2, next_review_at: NOW, last_reviewed_at: notDue.last_reviewed_at });
  });

  it("copied, unclear and unused: no change either way", () => {
    for (const o of ["copied", "unclear", "unused"] as const) {
      expect(planMove(o, due, NOW)).toEqual({ effect: "none" });
      expect(planMove(o, notDue, NOW)).toEqual({ effect: "none" });
    }
  });

  it("a box-5 card stays in box 5", () => {
    expect(planMove("used", state({ box: 5 }), NOW).next!.box).toBe(5);
  });

  it("deleted, suspended and never-drilled cards are skipped", () => {
    expect(planMove("used", null, NOW).effect).toBe("skipped");
    expect(planMove("misused", state({ suspended: true }), NOW).effect).toBe("skipped");
    expect(planMove("used", state({ total_reviews: 0 }), NOW).effect).toBe("skipped");
  });
});

describe("chooseMover", () => {
  it("prefers the due card, then the lowest box", () => {
    const a = state({ item_id: "a", box: 1, next_review_at: notDue.next_review_at });
    const b = state({ item_id: "b", box: 4 });
    expect(chooseMover([a, b], NOW)!.item_id).toBe("b");
    const c = state({ item_id: "c", box: 3, next_review_at: notDue.next_review_at });
    expect(chooseMover([c, a], NOW)!.item_id).toBe("a");
  });

  it("ignores suspended and never-drilled cards", () => {
    const s = state({ item_id: "s", suspended: true, box: 1 });
    const n = state({ item_id: "n", total_reviews: 0, box: 1 });
    expect(chooseMover([s, n], NOW)).toBeNull();
    expect(chooseMover([s, n, state({ item_id: "ok", box: 3 })], NOW)!.item_id).toBe("ok");
  });

  it("breaks a tie towards the chat's own card", () => {
    const x = state({ item_id: "x" });
    const y = state({ item_id: "y" });
    expect(chooseMover([x, y], NOW, new Set(["y"]))!.item_id).toBe("y");
  });
});

describe("outcomeOf and groupOutcome", () => {
  const v = { outcome: "used" as const, position: 3, quote: "コーヒーをお願いします" };
  it("a line copied from a hint shown for that message is 'copied'", () => {
    expect(outcomeOf(v, (p) => (p === 3 ? ["コーヒーをお願いします。"] : []))).toBe("copied");
    expect(outcomeOf(v, (p) => (p === 1 ? ["コーヒーをお願いします。"] : []))).toBe("used");
    expect(outcomeOf(undefined, () => [])).toBe("unused");
    expect(outcomeOf({ ...v, outcome: "unclear" }, () => [])).toBe("unclear");
  });

  it("a misuse outweighs a correct use", () => {
    expect(groupOutcome(["used", "misused"])).toBe("misused");
    expect(groupOutcome(["used"])).toBe("used");
  });

  it("word keys ignore width, spaces and the wave dash", () => {
    expect(wordKey("〜てもいい")).toBe(wordKey("～ても いい"));
    expect(wordKey("ｺｰﾋｰ")).toBe(wordKey("コーヒー"));
  });
});
