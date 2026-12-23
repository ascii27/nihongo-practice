import { describe, it, expect } from "vitest";
import { parseVocabBatch, parseSentencesForCards, stripFences, parseGrammarBatch, parseParticleBatch, parseConjugationBatch, parseReadingBatch, parseManualVocab, parseManualGrammar, parseExplainBatch, parseExplainGrade, parseKanjiMnemonic } from "./parse.js";
import { parseGrammarLesson, parseGrammarSelection, parseLessonQuiz } from "./parse.js";

describe("stripFences", () => {
  it("strips ```json fences", () => {
    expect(stripFences("```json\n{\"a\":1}\n```")).toBe('{"a":1}');
  });
  it("strips bare ``` fences", () => {
    expect(stripFences("```\n{\"a\":1}\n```")).toBe('{"a":1}');
  });
  it("returns trimmed input when no fences", () => {
    expect(stripFences("  {\"a\":1}  ")).toBe('{"a":1}');
  });
});

describe("parseVocabBatch", () => {
  it("returns items with target/sentence_japanese/sentence_english", () => {
    const raw = JSON.stringify({
      items: [
        { target: "本", sentence_japanese: "私は本を読みます。", sentence_english: "I read a book." },
        { target: "水", sentence_japanese: "水を飲みます。", sentence_english: "I drink water." },
      ],
    });
    expect(parseVocabBatch(raw)).toEqual([
      { target: "本", sentence_japanese: "私は本を読みます。", sentence_english: "I read a book." },
      { target: "水", sentence_japanese: "水を飲みます。", sentence_english: "I drink water." },
    ]);
  });

  it("strips ```json code fences before parsing", () => {
    const inner = JSON.stringify({
      items: [{ target: "本", sentence_japanese: "本。", sentence_english: "A book." }],
    });
    expect(parseVocabBatch("```json\n" + inner + "\n```")).toHaveLength(1);
  });

  it("throws on malformed JSON", () => {
    expect(() => parseVocabBatch("not json")).toThrow();
  });

  it("throws when entries are missing required fields", () => {
    expect(() => parseVocabBatch(JSON.stringify({ items: [{ target: "本" }] }))).toThrow();
  });

  it("throws when items is not an array", () => {
    expect(() => parseVocabBatch(JSON.stringify({ items: "nope" }))).toThrow();
  });
});

describe("parseSentencesForCards", () => {
  it("returns sentences keyed by external_id", () => {
    const raw = JSON.stringify({
      sentences: [
        { external_id: "a", sentence_japanese: "本。", sentence_english: "A book." },
      ],
    });
    expect(parseSentencesForCards(raw)).toEqual([
      { external_id: "a", sentence_japanese: "本。", sentence_english: "A book." },
    ]);
  });

  it("throws on malformed entries", () => {
    expect(() => parseSentencesForCards(JSON.stringify({ sentences: [{ external_id: "a" }] }))).toThrow();
  });

  it("strips code fences", () => {
    const inner = JSON.stringify({
      sentences: [{ external_id: "a", sentence_japanese: "本。", sentence_english: "A book." }],
    });
    expect(parseSentencesForCards("```json\n" + inner + "\n```")).toHaveLength(1);
  });
});

describe("parseGrammarBatch", () => {
  it("returns items with pattern/sentence_japanese/sentence_english/explanation", () => {
    const raw = JSON.stringify({
      items: [
        {
          pattern: "〜ながら",
          sentence_japanese: "音楽を聞きながら勉強します。",
          sentence_english: "I study while listening to music.",
          explanation: "〜ながら attaches to the masu-stem and means 'while doing X'.",
        },
      ],
    });
    expect(parseGrammarBatch(raw)).toEqual([
      {
        pattern: "〜ながら",
        sentence_japanese: "音楽を聞きながら勉強します。",
        sentence_english: "I study while listening to music.",
        explanation: "〜ながら attaches to the masu-stem and means 'while doing X'.",
      },
    ]);
  });

  it("accepts an optional another_example_japanese field", () => {
    const raw = JSON.stringify({
      items: [
        {
          pattern: "〜ながら",
          sentence_japanese: "歩きながら話す。",
          sentence_english: "Talk while walking.",
          explanation: "...",
          another_example_japanese: "食べながら見る。",
        },
      ],
    });
    const out = parseGrammarBatch(raw);
    expect(out[0]!.another_example_japanese).toBe("食べながら見る。");
  });

  it("throws when a required field is missing", () => {
    expect(() => parseGrammarBatch(JSON.stringify({
      items: [{ pattern: "x", sentence_japanese: "y" }],
    }))).toThrow();
  });

  it("throws when items is not an array", () => {
    expect(() => parseGrammarBatch(JSON.stringify({ items: "x" }))).toThrow();
  });

  it("strips ```json fences", () => {
    const inner = JSON.stringify({
      items: [{ pattern: "x", sentence_japanese: "y", sentence_english: "z", explanation: "w" }],
    });
    expect(parseGrammarBatch("```json\n" + inner + "\n```")).toHaveLength(1);
  });
});

describe("parseConjugationBatch", () => {
  it("returns items with base/tense/expected (+ optional alternates)", () => {
    const raw = JSON.stringify({
      items: [{ base: "食べる", tense: "past polite", expected: "食べました", alternates: ["たべました"] }],
    });
    const out = parseConjugationBatch(raw);
    expect(out).toHaveLength(1);
    expect(out[0]!.alternates).toEqual(["たべました"]);
  });
  it("alternates is optional", () => {
    const raw = JSON.stringify({
      items: [{ base: "食べる", tense: "past polite", expected: "食べました" }],
    });
    expect(parseConjugationBatch(raw)[0]!.alternates).toBeUndefined();
  });
  it("throws when expected is missing", () => {
    expect(() => parseConjugationBatch(JSON.stringify({
      items: [{ base: "食べる", tense: "past polite" }],
    }))).toThrow();
  });
  it("throws when alternates is not a string array", () => {
    expect(() => parseConjugationBatch(JSON.stringify({
      items: [{ base: "x", tense: "y", expected: "z", alternates: [1,2,3] }],
    }))).toThrow();
  });
  it("strips fences", () => {
    const inner = JSON.stringify({ items: [{ base: "x", tense: "y", expected: "z" }] });
    expect(parseConjugationBatch("```json\n" + inner + "\n```")).toHaveLength(1);
  });
});

describe("parseParticleBatch", () => {
  it("returns items with sentence_japanese_blanked, options (4), answer_index, explanation", () => {
    const raw = JSON.stringify({
      items: [{
        sentence_japanese_blanked: "学校___行きます。",
        options: ["は", "が", "に", "を"],
        answer_index: 2,
        explanation: "に marks the destination of movement.",
      }],
    });
    const out = parseParticleBatch(raw);
    expect(out).toHaveLength(1);
    expect(out[0]!.options).toHaveLength(4);
    expect(out[0]!.answer_index).toBe(2);
  });

  it("throws when options is not a 4-element array", () => {
    expect(() => parseParticleBatch(JSON.stringify({
      items: [{ sentence_japanese_blanked: "x", options: ["a","b","c"], answer_index: 0, explanation: "y" }],
    }))).toThrow();
  });

  it("throws when answer_index is out of range", () => {
    expect(() => parseParticleBatch(JSON.stringify({
      items: [{ sentence_japanese_blanked: "x", options: ["a","b","c","d"], answer_index: 4, explanation: "y" }],
    }))).toThrow();
  });

  it("throws when a required field is missing", () => {
    expect(() => parseParticleBatch(JSON.stringify({
      items: [{ sentence_japanese_blanked: "x", options: ["a","b","c","d"], answer_index: 0 }],
    }))).toThrow();
  });

  it("strips ```json fences", () => {
    const inner = JSON.stringify({
      items: [{ sentence_japanese_blanked: "x", options: ["a","b","c","d"], answer_index: 0, explanation: "y" }],
    });
    expect(parseParticleBatch("```json\n" + inner + "\n```")).toHaveLength(1);
  });
});

describe("parseReadingBatch", () => {
  it("returns items with passage_japanese/question_english/answer_english", () => {
    const raw = JSON.stringify({
      items: [{ passage_japanese: "山田さんは...", question_english: "What does Yamada do?", answer_english: "He is a teacher." }],
    });
    const out = parseReadingBatch(raw);
    expect(out).toHaveLength(1);
    expect(out[0]!.passage_japanese).toContain("山田");
  });
  it("answer_japanese is optional", () => {
    const raw = JSON.stringify({
      items: [{ passage_japanese: "x", question_english: "y", answer_english: "z", answer_japanese: "w" }],
    });
    expect(parseReadingBatch(raw)[0]!.answer_japanese).toBe("w");
  });
  it("throws on missing required field", () => {
    expect(() => parseReadingBatch(JSON.stringify({
      items: [{ passage_japanese: "x", question_english: "y" }],
    }))).toThrow();
  });
  it("strips fences", () => {
    const inner = JSON.stringify({ items: [{ passage_japanese: "x", question_english: "y", answer_english: "z" }] });
    expect(parseReadingBatch("```json\n" + inner + "\n```")).toHaveLength(1);
  });
});

describe("parseManualVocab", () => {
  it("parses a single object (no items wrapper)", () => {
    const raw = JSON.stringify({
      japanese: "食べる",
      english: "to eat",
      sentence_japanese: "ご飯を食べる。",
      sentence_english: "I eat rice.",
    });
    const out = parseManualVocab(raw);
    expect(out).toEqual({
      japanese: "食べる",
      english: "to eat",
      sentence_japanese: "ご飯を食べる。",
      sentence_english: "I eat rice.",
    });
  });

  it("strips fences", () => {
    const inner = JSON.stringify({
      japanese: "猫", english: "cat", sentence_japanese: "猫が好き。", sentence_english: "I like cats.",
    });
    expect(parseManualVocab("```json\n" + inner + "\n```").japanese).toBe("猫");
  });

  it("throws on missing required field", () => {
    expect(() => parseManualVocab(JSON.stringify({ japanese: "x", english: "y" }))).toThrow();
  });
});

describe("parseManualGrammar", () => {
  it("parses a single grammar object", () => {
    const raw = JSON.stringify({
      pattern: "～てから",
      explanation: "after doing X",
      sentence_japanese: "食べてから行く。",
      sentence_english: "I go after eating.",
    });
    expect(parseManualGrammar(raw)).toEqual({
      pattern: "～てから",
      explanation: "after doing X",
      sentence_japanese: "食べてから行く。",
      sentence_english: "I go after eating.",
    });
  });

  it("throws on missing required field", () => {
    expect(() => parseManualGrammar(JSON.stringify({ pattern: "x", explanation: "y" }))).toThrow();
  });
});

describe("parseExplainBatch", () => {
  it("parses valid explain items", () => {
    const raw = JSON.stringify({ items: [
      {
        task_english: "Explain to a colleague why you migrated to TiDB.",
        task_japanese: "同僚に、TiDBへ移行する理由を説明してください。",
        required_connectives: ["つまり", "その結果", "一方で"],
        register: "polite",
        model_explanation_japanese: "まず結論として、TiDBに移行しました。その結果、拡張性が向上しました。",
        rubric_notes: "Should state conclusion first, then reasons.",
      },
    ]});
    const items = parseExplainBatch(raw);
    expect(items).toHaveLength(1);
    expect(items).toMatchObject([
      { register: "polite", required_connectives: ["つまり", "その結果", "一方で"] },
    ]);
  });

  it("throws when register is invalid", () => {
    const raw = JSON.stringify({ items: [
      { task_english: "x", task_japanese: "x", required_connectives: [], register: "shouting",
        model_explanation_japanese: "x", rubric_notes: "x" },
    ]});
    expect(() => parseExplainBatch(raw)).toThrow();
  });

  it("throws when required_connectives is not a string array", () => {
    const raw = JSON.stringify({ items: [
      { task_english: "x", task_japanese: "x", required_connectives: [1, 2], register: "casual",
        model_explanation_japanese: "x", rubric_notes: "x" },
    ]});
    expect(() => parseExplainBatch(raw)).toThrow();
  });
});

describe("parseExplainGrade", () => {
  it("parses a valid grade", () => {
    const raw = JSON.stringify({
      connective_use: 0.8, structure: 0.7, register: 1.0, grammar: 0.9, overall: 0.82,
      corrected_japanese: "結論として、移行しました。", feedback: "Good structure.",
    });
    const g = parseExplainGrade(raw);
    expect(g.overall).toBeCloseTo(0.82);
    expect(g.corrected_japanese).toContain("移行");
  });

  it("clamps out-of-range scores into 0..1", () => {
    const raw = JSON.stringify({
      connective_use: 1.4, structure: -0.2, register: 0.5, grammar: 0.5, overall: 2,
      corrected_japanese: "x", feedback: "x",
    });
    const g = parseExplainGrade(raw);
    expect(g.connective_use).toBe(1);
    expect(g.structure).toBe(0);
    expect(g.overall).toBe(1);
  });

  it("throws when a score is missing", () => {
    const raw = JSON.stringify({ structure: 0.5, register: 0.5, grammar: 0.5, overall: 0.5,
      corrected_japanese: "x", feedback: "x" });
    expect(() => parseExplainGrade(raw)).toThrow();
  });
});

import { parseListeningBatch } from "./parse.js";

describe("parseListeningBatch", () => {
  const one = {
    audio_kind: "dialogue", topic: "at a cafe", jlpt_level: "N4",
    segments: [{ text: "いらっしゃいませ。", speaker: 0 }, { text: "コーヒーをください。", speaker: 1 }],
    transcript_japanese: "いらっしゃいませ。コーヒーをください。",
    translation_english: "Welcome. A coffee please.",
    questions: [{ question_english: "What did the customer order?", options: ["tea", "coffee", "water", "juice"], answer_index: 1, explanation: "They said コーヒー." }],
  };

  it("parses a valid batch", () => {
    expect(parseListeningBatch(JSON.stringify({ items: [one] }))).toHaveLength(1);
  });

  it("rejects a question without 4 options", () => {
    const bad = { ...one, questions: [{ ...one.questions[0], options: ["a", "b"] }] };
    expect(() => parseListeningBatch(JSON.stringify({ items: [bad] }))).toThrow();
  });

  it("rejects a segment with an out-of-range speaker", () => {
    const bad = { ...one, segments: [{ text: "x", speaker: 2 }] };
    expect(() => parseListeningBatch(JSON.stringify({ items: [bad] }))).toThrow();
  });
});

describe("parseLessonQuiz", () => {
  const good = JSON.stringify({
    questions: [
      { question: "Fill in the blank:", sentence_japanese: "これを使っても___。", options: ["いい", "だめ", "ない", "です"], answer_index: 0, explanation: "permission" },
      { question: "What does 〜てもいい mean?", options: ["may", "must not", "want", "because"], answer_index: 0, explanation: "permission" },
    ],
  });

  it("accepts well-formed mixed quiz questions", () => {
    const qs = parseLessonQuiz(good);
    expect(qs).toHaveLength(2);
    expect(qs[0]!.options).toHaveLength(4);
    expect(qs[1]!.sentence_japanese).toBeUndefined();
  });

  it("rejects a missing questions array", () => {
    expect(() => parseLessonQuiz(JSON.stringify({}))).toThrow();
  });

  it("rejects a question without four options", () => {
    expect(() => parseLessonQuiz(JSON.stringify({ questions: [{ question: "q", options: ["a", "b"], answer_index: 0, explanation: "e" }] }))).toThrow();
  });

  it("rejects an out-of-range answer_index", () => {
    expect(() => parseLessonQuiz(JSON.stringify({ questions: [{ question: "q", options: ["a", "b", "c", "d"], answer_index: 5, explanation: "e" }] }))).toThrow();
  });
});

describe("parseGrammarLesson", () => {
  const good = JSON.stringify({
    dialog: [
      { speaker: "A", jp: "音楽を聞きながら勉強してもいいですか。", en: "May I study while listening to music?" },
      { speaker: "B", jp: "はい、聞きながらでもいいですよ。", en: "Yes, doing it while listening is fine." },
    ],
    explanation: "ながら attaches to the masu-stem and means 'while doing X'; the two actions are simultaneous and share one subject.",
  });

  it("accepts a well-formed grammar lesson", () => {
    const l = parseGrammarLesson(good);
    expect(l.dialog).toHaveLength(2);
    expect(l.dialog[0]!.speaker).toBe("A");
    expect(l.dialog[0]!.jp).toContain("ながら");
    expect(l.explanation).toContain("ながら");
  });

  it("strips code fences before parsing", () => {
    expect(parseGrammarLesson("```json\n" + good + "\n```").dialog.length).toBeGreaterThan(0);
  });

  it("rejects a missing dialog array", () => {
    expect(() => parseGrammarLesson(JSON.stringify({ explanation: "x" }))).toThrow();
  });

  it("rejects an empty dialog array", () => {
    expect(() => parseGrammarLesson(JSON.stringify({ dialog: [], explanation: "x" }))).toThrow();
  });

  it("rejects a dialog line missing speaker/jp/en", () => {
    expect(() => parseGrammarLesson(JSON.stringify({ dialog: [{ jp: "あ", en: "a" }], explanation: "x" }))).toThrow();
  });

  it("rejects a missing explanation", () => {
    expect(() => parseGrammarLesson(JSON.stringify({ dialog: [{ speaker: "A", jp: "あ", en: "a" }] }))).toThrow();
  });
});

describe("parseGrammarSelection", () => {
  it("accepts a well-formed ids array", () => {
    const raw = JSON.stringify({ ids: ["a", "b"] });
    expect(parseGrammarSelection(raw)).toEqual({ ids: ["a", "b"] });
  });

  it("strips code fences before parsing", () => {
    const inner = JSON.stringify({ ids: ["a"] });
    expect(parseGrammarSelection("```json\n" + inner + "\n```").ids).toEqual(["a"]);
  });

  it("rejects a missing ids field", () => {
    expect(() => parseGrammarSelection(JSON.stringify({}))).toThrow();
  });

  it("rejects a non-array ids field", () => {
    expect(() => parseGrammarSelection(JSON.stringify({ ids: "a" }))).toThrow();
  });

  it("rejects ids containing non-strings", () => {
    expect(() => parseGrammarSelection(JSON.stringify({ ids: ["a", 1] }))).toThrow();
  });
});

describe("parseKanjiMnemonic", () => {
  const reading = {
    type: "on",
    reading: "セイ",
    sound_hook: "SAY",
    scene: "You finish tidying and shout: SAY it looks good!",
    sentence_japanese: "部屋を整理しました。",
    sentence_english: "I organized the room.",
  };
  const valid = {
    meaning: { gloss: "organize", scene: "A messy bundle beaten into shape.", hook: "messy bundle -> ORGANIZE" },
    readings: [reading],
    recap: ["セイ -> SAY it looks good"],
  };

  it("returns the meaning, readings and recap", () => {
    const out = parseKanjiMnemonic(JSON.stringify(valid));
    expect(out.meaning.gloss).toBe("organize");
    expect(out.readings).toHaveLength(1);
    expect(out.readings[0]!.sound_hook).toBe("SAY");
    expect(out.readings[0]!.sentence_japanese).toBe("部屋を整理しました。");
    expect(out.recap).toEqual(["セイ -> SAY it looks good"]);
  });

  it("strips code fences", () => {
    const out = parseKanjiMnemonic("```json\n" + JSON.stringify(valid) + "\n```");
    expect(out.meaning.gloss).toBe("organize");
  });

  it("keeps an optional note when present", () => {
    const withNote = { ...valid, readings: [{ ...reading, note: "整える = you arrange something" }] };
    expect(parseKanjiMnemonic(JSON.stringify(withNote)).readings[0]!.note)
      .toBe("整える = you arrange something");
  });

  it("defaults a missing recap to an empty list", () => {
    const { recap, ...noRecap } = valid;
    expect(parseKanjiMnemonic(JSON.stringify(noRecap)).recap).toEqual([]);
  });

  it("truncates to four readings", () => {
    const five = { ...valid, readings: [1, 2, 3, 4, 5].map((n) => ({ ...reading, reading: `セイ${n}` })) };
    const out = parseKanjiMnemonic(JSON.stringify(five));
    expect(out.readings).toHaveLength(4);
    expect(out.readings[3]!.reading).toBe("セイ4");
  });

  it("throws when meaning fields are missing", () => {
    const bad = { ...valid, meaning: { gloss: "organize" } };
    expect(() => parseKanjiMnemonic(JSON.stringify(bad))).toThrow(/meaning/i);
  });

  it("throws when readings is empty", () => {
    expect(() => parseKanjiMnemonic(JSON.stringify({ ...valid, readings: [] }))).toThrow(/reading/i);
  });

  it("throws when a reading has no sentence", () => {
    const { sentence_japanese, ...noSentence } = reading;
    const bad = { ...valid, readings: [noSentence] };
    expect(() => parseKanjiMnemonic(JSON.stringify(bad))).toThrow(/reading/i);
  });

  it("throws when a reading type is not on or kun", () => {
    const bad = { ...valid, readings: [{ ...reading, type: "nanori" }] };
    expect(() => parseKanjiMnemonic(JSON.stringify(bad))).toThrow(/reading/i);
  });
});
