import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  buildScenePrompt, parseSceneOutput, validateScene, buildSceneContent, generateScene,
  fakeSceneOutput, locateWord, normalizeWord, type SceneTargetInput,
} from "./scene.js";
import { getTokenizer } from "./furigana.js";
import type { SceneGenOutput } from "@nihongo/shared";

const T = (word: string, reading = "", meaning = "m", n = 1): SceneTargetInput => ({
  item_id: `00000000-0000-4000-8000-00000000000${n}`, word, reading, meaning,
});

const TARGETS = [T("食べる", "たべる", "to eat", 1), T("高い", "たかい", "expensive", 2), T("勉強する", "べんきょうする", "to study", 3), T("電車", "でんしゃ", "train", 4)];

function scene(over: Partial<SceneGenOutput> = {}): SceneGenOutput {
  return {
    title: "Lunch with a coworker",
    setting: "Two coworkers talk over lunch near the office.",
    lines: [
      { speaker: "田中", jp: "お昼、もう食べましたか。", en: "Have you eaten lunch yet?" },
      { speaker: "山田", jp: "まだです。駅前の店は高かったです。", en: "Not yet. The place by the station was expensive." },
      { speaker: "田中", jp: "じゃあ、一緒に行きましょう。", en: "Then let's go together." },
      { speaker: "山田", jp: "午後は日本語を勉強しています。", en: "In the afternoon I'm studying Japanese." },
      { speaker: "田中", jp: "電車で学校に行きますか。", en: "Do you go to school by train?" },
      { speaker: "山田", jp: "はい、そうです。", en: "Yes, that's right." },
    ],
    targets: [
      { word: "食べる", surface: "食べました", reading: "たべる", meaning: "to eat" },
      { word: "高い", surface: "高かった", reading: "たかい", meaning: "expensive" },
      { word: "勉強する", surface: "勉強", reading: "べんきょう", meaning: "study" },
      { word: "電車", surface: "電車", reading: "でんしゃ", meaning: "train" },
    ],
    glosses: [{ surface: "駅前", reading: "えきまえ", meaning: "in front of the station" }],
    questions: [
      { question: "Has Tanaka's coworker eaten?", options: ["Yes", "Not yet", "Unknown"], answer_index: 1 },
      { question: "How does the coworker go to school?", options: ["By bus", "On foot", "By train"], answer_index: 2 },
    ],
    blanks: [
      { word: "食べる", line_index: 0, answer: "食べました", distractors: ["飲みました", "見ました"], alternates: [] },
      { word: "高い", line_index: 1, answer: "高かった", distractors: ["安かった", "広かった"], alternates: [] },
      { word: "電車", line_index: 4, answer: "電車", distractors: ["バス", "車"], alternates: [] },
    ],
    open_prompt: { prompt_en: "Invite your coworker to lunch.", model_answer_jp: "一緒に食べませんか。", model_answer_en: "Shall we eat together?" },
    ...over,
  };
}

describe("normalizeWord", () => {
  it("strips decoration a card may carry", () => {
    expect(normalizeWord("〜さん")).toBe("さん");
    expect(normalizeWord("大きい（おおきい）")).toBe("大きい");
    expect(normalizeWord(" 水 ")).toBe("水");
  });
});

describe("locateWord", () => {
  async function find(word: string, text: string) {
    const tok = await getTokenizer();
    return locateWord(word, text, tok.tokenize(text));
  }
  it("finds verbatim, inflected verbs, adjectives and する-verbs", async () => {
    expect(await find("電車", "電車で行く")).toBe("電車");
    expect(await find("食べる", "もう食べました。")).toBe("食べ");
    expect(await find("高い", "とても高かった。")).toBe("高かっ");
    expect(await find("勉強する", "毎日勉強しています。")).toBe("勉強");
    expect(await find("行く", "駅に行って")).toBe("行っ");
  });
  it("does not match a kanji stem that runs on into another word", async () => {
    expect(await find("高い", "高校に行きます。")).toBeNull();
    expect(await find("猫", "犬が好きです。")).toBeNull();
  });
});

describe("parseSceneOutput", () => {
  it("parses a fenced response", () => {
    const raw = "```json\n" + JSON.stringify(scene()) + "\n```";
    expect(parseSceneOutput(raw).title).toBe("Lunch with a coworker");
  });
  it("rejects bad JSON and schema violations", () => {
    expect(() => parseSceneOutput("not json")).toThrow();
    expect(() => parseSceneOutput(JSON.stringify(scene({ lines: scene().lines.slice(0, 3) })))).toThrow(/scene schema: lines/);
    expect(() => parseSceneOutput(JSON.stringify({ ...scene(), questions: [] }))).toThrow(/questions/);
  });
});

describe("validateScene", () => {
  it("accepts a scene using every target and records the surfaces", async () => {
    const v = await validateScene(scene(), TARGETS);
    expect(v.surfaces).toEqual(["食べました", "高かった", "勉強", "電車"]);
    expect(v.blanks.map((b) => b.target_index)).toEqual([0, 1, 3]);
  });
  it("fails when a target word is missing", async () => {
    await expect(validateScene(scene(), [...TARGETS, T("猫", "ねこ", "cat", 5)])).rejects.toThrow(/missing target words: 猫/);
  });
  it("drops blanks that are not in their line or not a target, and fails under 3", async () => {
    const bad = scene({
      blanks: [
        { word: "食べる", line_index: 1, answer: "食べました", distractors: ["a", "b"], alternates: [] }, // wrong line
        { word: "高い", line_index: 1, answer: "高かった", distractors: ["安かった", "広かった"], alternates: [] },
        { word: "電車", line_index: 4, answer: "学校", distractors: ["バス", "車"], alternates: [] }, // not the word
      ],
    });
    await expect(validateScene(bad, TARGETS)).rejects.toThrow(/1 usable blanks/);
  });
  it("keeps one blank per target and at most 4", async () => {
    const b = scene().blanks;
    const many = scene({ blanks: [b[0]!, b[0]!, b[1]!, b[2]!, { word: "勉強する", line_index: 3, answer: "勉強", distractors: ["練習", "仕事"], alternates: [] }] });
    const v = await validateScene(many, TARGETS);
    expect(v.blanks.map((x) => x.word)).toEqual(["食べる", "高い", "電車", "勉強する"]);
  });
});

describe("buildSceneContent", () => {
  it("renders ruby segments with tappable glosses and blanked fill lines", async () => {
    const v = await validateScene(scene(), TARGETS);
    const c = await buildSceneContent(v, TARGETS);
    expect(c.lines).toHaveLength(6);
    // Line 0: the target 食べました is its own tappable segment.
    const tappable = c.lines[0]!.segments.filter((s) => s.gloss !== undefined);
    expect(tappable).toHaveLength(1);
    expect(c.glosses[tappable[0]!.gloss!]!.item_id).toBe(TARGETS[0]!.item_id);
    expect(tappable[0]!.ruby).toContain("<rt>");
    // 駅前 is a non-target gloss.
    expect(c.glosses.some((g) => g.surface === "駅前" && g.item_id === null)).toBe(true);
    // Fill: line 0 has a blank where 食べました was.
    expect(c.lines[0]!.fill.some((s) => "blank" in s && s.blank === 0)).toBe(true);
    expect(JSON.stringify(c.lines[0]!.fill)).not.toContain("食");
    // Options carry the answer exactly once at answer_index.
    for (const b of c.blanks) {
      expect(b.options).toHaveLength(3);
      expect(b.options[b.answer_index]).toBe(b.answer);
    }
  });
  it("sanitizes the ruby", async () => {
    const evil = scene({ lines: scene().lines.map((l, i) => (i === 5 ? { ...l, jp: "<img src=x onerror=alert(1)>はい" } : l)) });
    const c = await buildSceneContent(await validateScene(evil, TARGETS), TARGETS);
    expect(JSON.stringify(c.lines[5])).not.toContain("<img");
  });
});

describe("buildScenePrompt", () => {
  it("lists every target and the settings to avoid", () => {
    const p = buildScenePrompt({ targets: TARGETS, jlpt_level: "N4", avoid_settings: ["Ordering at a cafe"] });
    for (const t of TARGETS) expect(p.user).toContain(t.word);
    expect(p.user).toContain("Ordering at a cafe");
    expect(p.user).toContain("N4");
  });
});

describe("generateScene", () => {
  const prev = process.env.NIHONGO_FAKE_AI;
  beforeEach(() => { delete process.env.NIHONGO_FAKE_AI; });
  afterEach(() => { if (prev === undefined) delete process.env.NIHONGO_FAKE_AI; else process.env.NIHONGO_FAKE_AI = prev; });

  function client(texts: string[]) {
    let n = 0;
    return {
      calls: () => n,
      messages: {
        create: async () => ({
          content: [{ type: "text", text: texts[Math.min(n++, texts.length - 1)] }],
          usage: { input_tokens: 100, output_tokens: 50 },
        }),
      },
    };
  }

  it("retries once after an invalid scene, then succeeds", async () => {
    const c = client([JSON.stringify(scene({ lines: scene().lines.map((l) => ({ ...l, jp: "はい。" })) })), JSON.stringify(scene())]);
    const r = await generateScene({ targets: TARGETS, jlpt_level: "N4", avoid_settings: [], client: c });
    expect(c.calls()).toBe(2);
    expect(r.usage).toEqual({ input_tokens: 200, output_tokens: 100 });
  });

  it("gives up after the retry with the usage so far", async () => {
    const c = client(["nope"]);
    await expect(generateScene({ targets: TARGETS, jlpt_level: "N4", avoid_settings: [], client: c }))
      .rejects.toMatchObject({ name: "SceneGenerateError", usage: { input_tokens: 200, output_tokens: 100 } });
    expect(c.calls()).toBe(2);
  });

  it("returns a canned scene that validates under NIHONGO_FAKE_AI", async () => {
    process.env.NIHONGO_FAKE_AI = "1";
    const targets = [T("猫", "ねこ", "cat", 1), T("本", "ほん", "book", 2), T("水", "みず", "water", 3), T("走る", "はしる", "run", 4), T("高い", "たかい", "tall", 5)];
    const r = await generateScene({ targets, jlpt_level: "N5", avoid_settings: [] });
    expect(r.scene.surfaces).toHaveLength(5);
    expect(r.scene.blanks).toHaveLength(4);
    expect(fakeSceneOutput(targets).lines.length).toBeGreaterThanOrEqual(6);
  });
});
