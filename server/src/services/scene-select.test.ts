import { describe, it, expect } from "vitest";
import { selectSceneWords, SCENE_SIZE, type SceneCandidate } from "./scene-select.js";

let n = 0;
function c(box: number, over: Partial<SceneCandidate> = {}): SceneCandidate {
  n += 1;
  return { item_id: `id-${n}`, word: `w${n}`, reading: "", meaning: "", box, tagged: false, recent: false, ...over };
}

// A seeded rng so shuffles are reproducible.
function rng(seed = 1): () => number {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

function picked(cands: SceneCandidate[], seed = 1): SceneCandidate[] {
  const r = selectSceneWords(cands, rng(seed));
  if (!r.ok) throw new Error(`not enough: ${r.eligible}`);
  return r.picked;
}

describe("selectSceneWords", () => {
  it("refuses under 4 eligible words, without lowering the bar", () => {
    expect(selectSceneWords([c(3), c(4), c(5)])).toEqual({ ok: false, eligible: 3 });
    // Boxes 1 and 2 never count, however many there are.
    expect(selectSceneWords([c(3), c(4), c(5), c(1), c(2), c(2)])).toEqual({ ok: false, eligible: 3 });
  });

  it("takes 5 words: 3–4 from boxes 3–4 and 1–2 from box 5", () => {
    for (let seed = 1; seed < 20; seed++) {
      const cands = [c(3), c(3), c(4), c(4), c(4), c(3), c(5), c(5), c(5)];
      const p = picked(cands, seed);
      expect(p).toHaveLength(SCENE_SIZE);
      const high = p.filter((x) => x.box === 5).length;
      expect(high).toBeGreaterThanOrEqual(1);
      expect(high).toBeLessThanOrEqual(2);
    }
  });

  it("uses 4 words when only 4 are eligible", () => {
    expect(picked([c(3), c(4), c(5), c(5)])).toHaveLength(4);
  });

  it("lets box 5 fill in when the middle boxes run short", () => {
    const p = picked([c(3), c(5), c(5), c(5), c(5), c(5)]);
    expect(p).toHaveLength(5);
    expect(p.filter((x) => x.box === 5)).toHaveLength(4);
  });

  it("fills the middle-box slots with Coto Academy words first", () => {
    for (let seed = 1; seed < 20; seed++) {
      const tagged = [c(3, { tagged: true }), c(4, { tagged: true }), c(3, { tagged: true })];
      const untagged = Array.from({ length: 10 }, () => c(3));
      const p = picked([...untagged, ...tagged, c(5), c(5)], seed);
      const mid = p.filter((x) => x.box < 5);
      // Every tagged word is in before any untagged one is.
      expect(mid.filter((x) => x.tagged)).toHaveLength(3);
    }
  });

  it("skips words from the last 7 days' scenes when the pool allows", () => {
    const recent = [c(3, { recent: true }), c(4, { recent: true }), c(5, { recent: true })];
    const fresh = [c(3), c(3), c(4), c(4), c(5)];
    for (let seed = 1; seed < 10; seed++) {
      expect(picked([...recent, ...fresh], seed).some((x) => x.recent)).toBe(false);
    }
  });

  it("brings recent words back when the pool is too small without them", () => {
    const p = picked([c(3, { recent: true }), c(3), c(4), c(5)]);
    expect(p).toHaveLength(4);
    expect(p.filter((x) => x.recent)).toHaveLength(1);
  });

  it("prefers fresh words over recent ones when topping up", () => {
    const fresh = [c(3), c(4), c(5)];
    const recent = Array.from({ length: 6 }, () => c(3, { recent: true }));
    const p = picked([...recent, ...fresh]);
    expect(p).toHaveLength(5);
    for (const f of fresh) expect(p).toContainEqual(f);
  });
});
