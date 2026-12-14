// Daily Scene (ASC-172): prompt, parse, validation and rendering for the
// once-a-day real-life scenario built around words the learner has drilled.
//
// The model returns SceneGenOutput (shared Zod schema). Before anything is
// stored, validateScene checks that every target word really appears in the
// text (inflection-aware, via kuromoji's base forms) and that each fill-in
// blank is cut from a real word in its line. A response that fails either
// check is retried once; a second failure is an error, never a cached scene.
import Anthropic from "@anthropic-ai/sdk";
import { SceneGenOutput, sanitizeRuby, type SceneContent, type SceneFillSegment, type SceneGloss, type SceneSegment } from "@nihongo/shared";
import { MODEL, type Usage } from "./pricing.js";
import { stripFences } from "./parse.js";
import { getTokenizer, toRubyHtml } from "./furigana.js";
import type { PromptPair } from "./prompt.js";

export type SceneTargetInput = {
  item_id: string;
  word: string;      // as stored on the card (items.prompt.target)
  reading: string;
  meaning: string;
};

// Real situations a learner meets. The model picks one that isn't among the
// recently used settings.
export const SCENE_SITUATIONS = [
  "ordering at a cafe", "buying a ticket or asking at a train station", "shopping in a store",
  "at a clinic or pharmacy", "at school or a language school", "chatting with a neighbor",
  "a chat with a coworker", "a short work meeting", "a phone call", "asking for or giving directions",
  "at a restaurant", "at the post office", "checking in at a hotel", "at a convenience store",
  "at the city office", "at a hair salon", "in a taxi", "making weekend plans with a friend",
];

const SCENE_SYSTEM = `You write short, natural Japanese scenes for one adult learner who lives in Japan. Each scene is a real, plausible everyday situation (a cafe, a station, a shop, a clinic, school, neighbors, a coworker chat, a short work meeting, a phone call, directions, and so on). Never an abstract exercise, never a textbook drill, never a list of sentences about the words.

Rules:
- 6 to 10 lines of dialogue (or a short narration plus dialogue). Each line is one or two short sentences.
- Use EVERY target word at least once, inflected naturally for the sentence (食べる may appear as 食べました). The target words are the only stretch: every other word and all grammar must be at or below the learner's level.
- "targets": one entry per target word. "word" is copied exactly as given; "surface" is the exact form as it appears in the text.
- "glosses": short glosses for any non-target word a learner at this level might not know (0 to 8 entries). "surface" must appear verbatim in the text.
- "questions": exactly 2 multiple-choice comprehension questions in English about what happens in the scene, 3 options each, one correct.
- "blanks": 3 or 4 fill-in blanks, each a DIFFERENT target word. "line_index" is the 0-based line; "answer" is the exact substring of that line's "jp" to cut out (the target as used, e.g. 食べました or 食べ); "distractors" are 2 plausible wrong choices in the same grammatical form; "alternates" lists other answers that would also be correct (often empty).
- "open_prompt": one short English prompt asking the learner to respond to the scene in their own words using one or two target words, plus a short model answer in Japanese and its English translation.
- Write Japanese with normal kanji usage for the level. Furigana is added later; do not add readings in brackets.

Reply ONLY with valid JSON in this exact shape, no prose, no fences:
{ "title": "<short English title>", "setting": "<one English sentence: where, who, what>",
  "lines": [ { "speaker": "<role or name in Japanese>", "jp": "<Japanese>", "en": "<English>" } ],
  "targets": [ { "word": "<as given>", "surface": "<as used>", "reading": "<hiragana>", "meaning": "<English>" } ],
  "glosses": [ { "surface": "<as used>", "reading": "<hiragana>", "meaning": "<English>" } ],
  "questions": [ { "question": "<English>", "options": ["<a>", "<b>", "<c>"], "answer_index": 0 } ],
  "blanks": [ { "word": "<target as given>", "line_index": 0, "answer": "<exact substring>", "distractors": ["<x>", "<y>"], "alternates": [] } ],
  "open_prompt": { "prompt_en": "<English>", "model_answer_jp": "<Japanese>", "model_answer_en": "<English>" } }`;

export function buildScenePrompt(args: {
  targets: SceneTargetInput[];
  jlpt_level: string;
  avoid_settings: string[];
}): PromptPair {
  const lines = [
    `Learner level: JLPT ${args.jlpt_level}. Keep everything except the target words at or below this level.`,
    `Target words (use every one):`,
    ...args.targets.map((t) => `- ${t.word}（${t.reading}）: ${t.meaning}`),
    `Pick a situation that suits these words, for example: ${SCENE_SITUATIONS.join("; ")}.`,
  ];
  if (args.avoid_settings.length > 0) {
    lines.push(`Do NOT reuse any of these recent settings; choose a different kind of situation:`);
    for (const s of args.avoid_settings) lines.push(`- ${s}`);
  }
  return { system: SCENE_SYSTEM, user: lines.join("\n") };
}

export function parseSceneOutput(raw: string): SceneGenOutput {
  const json: unknown = JSON.parse(stripFences(raw));
  const r = SceneGenOutput.safeParse(json);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new Error(`scene schema: ${first ? `${first.path.join(".")} ${first.message}` : "invalid"}`);
  }
  return r.data;
}

// ----- Finding a target word in the text -----

const HIRAGANA = /[ぁ-ゖ]/;
const KANJI = /[一-龯々]/;

// Cards sometimes carry decoration around the word: 〜さん, 大きい（おおきい）.
export function normalizeWord(word: string): string {
  return word
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/^[〜～~]+|[〜～~]+$/g, "")
    .trim();
}

export type Token = { surface_form: string; basic_form?: string; word_position?: number };

// Where `word` appears in `text`, inflection-aware: verbatim; as the surface of
// a token whose base form is the word (食べる → 食べ in 食べました); as the noun
// of a する-verb (勉強する → 勉強); or as a kanji stem followed by okurigana
// (高い → 高 in 高かった). Returns the surface as it appears, or null.
export function locateWord(word: string, text: string, tokens: Token[]): string | null {
  const w = normalizeWord(word);
  if (!w) return null;
  if (text.includes(w)) return w;
  for (const t of tokens) {
    if (t.basic_form === w) return t.surface_form;
  }
  if (w.endsWith("する") && w.length > 2) {
    const noun = w.slice(0, -2);
    if (text.includes(noun)) return noun;
  }
  const last = w.slice(-1);
  if (w.length >= 2 && HIRAGANA.test(last) && KANJI.test(w)) {
    const stem = w.slice(0, -1);
    let from = 0;
    for (;;) {
      const i = text.indexOf(stem, from);
      if (i < 0) break;
      const next = text.charAt(i + stem.length);
      if (HIRAGANA.test(next)) return stem;
      from = i + 1;
    }
  }
  return null;
}

export type ValidatedScene = {
  output: SceneGenOutput;
  // Per requested target (same order): the surface used in the text.
  surfaces: string[];
  // Blanks kept after validation, each tied to a requested target index.
  blanks: Array<SceneGenOutput["blanks"][number] & { target_index: number }>;
};

// Throws with a reason when the scene can't be used.
export async function validateScene(output: SceneGenOutput, targets: SceneTargetInput[]): Promise<ValidatedScene> {
  const tok = await getTokenizer();
  const fullText = output.lines.map((l) => l.jp).join("\n");
  const tokens = tok.tokenize(fullText) as Token[];

  const surfaces: string[] = [];
  const missing: string[] = [];
  for (const t of targets) {
    const found = locateWord(t.word, fullText, tokens);
    if (!found) { missing.push(t.word); continue; }
    // Prefer the model's own "surface" for this word when it is really in the
    // text and still contains what we found (it is usually the longer form).
    const declared = output.targets.find((x) => normalizeWord(x.word) === normalizeWord(t.word));
    surfaces.push(declared && fullText.includes(declared.surface) && declared.surface.includes(found)
      ? declared.surface
      : found);
  }
  if (missing.length > 0) throw new Error(`scene is missing target words: ${missing.join("、")}`);

  const blanks: ValidatedScene["blanks"] = [];
  const used = new Set<number>();
  for (const b of output.blanks) {
    const ti = targets.findIndex((t) => normalizeWord(t.word) === normalizeWord(b.word));
    if (ti < 0 || used.has(ti)) continue;
    const line = output.lines[b.line_index];
    if (!line || !line.jp.includes(b.answer)) continue;
    // The blank must actually be the target word, not a neighbour of it.
    const lineTokens = tok.tokenize(b.answer) as Token[];
    if (!locateWord(targets[ti]!.word, b.answer, lineTokens)) continue;
    if (b.distractors.some((d) => d === b.answer) || b.distractors[0] === b.distractors[1]) continue;
    used.add(ti);
    blanks.push({ ...b, target_index: ti });
    if (blanks.length === 4) break;
  }
  const needBlanks = Math.min(3, targets.length);
  if (blanks.length < needBlanks) {
    throw new Error(`scene has ${blanks.length} usable blanks, needs ${needBlanks}`);
  }
  return { output, surfaces, blanks };
}

// ----- Rendering -----

type Span = { start: number; end: number; gloss: number };

// Non-overlapping spans for every gloss surface in `text`; earlier glosses
// (targets come first) and longer surfaces win.
function glossSpans(text: string, glosses: SceneGloss[]): Span[] {
  const order = glosses
    .map((g, i) => ({ g, i }))
    .sort((a, b) => (a.g.item_id ? 0 : 1) - (b.g.item_id ? 0 : 1) || b.g.surface.length - a.g.surface.length);
  const spans: Span[] = [];
  for (const { g, i } of order) {
    if (!g.surface) continue;
    let from = 0;
    for (;;) {
      const at = text.indexOf(g.surface, from);
      if (at < 0) break;
      const end = at + g.surface.length;
      if (!spans.some((s) => at < s.end && end > s.start)) spans.push({ start: at, end, gloss: i });
      from = at + 1;
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

async function ruby(text: string): Promise<string> {
  return sanitizeRuby(await toRubyHtml(text));
}

async function segmentLine(text: string, glosses: SceneGloss[]): Promise<SceneSegment[]> {
  const out: SceneSegment[] = [];
  let at = 0;
  for (const s of glossSpans(text, glosses)) {
    if (s.start > at) out.push({ ruby: await ruby(text.slice(at, s.start)) });
    out.push({ ruby: await ruby(text.slice(s.start, s.end)), gloss: s.gloss });
    at = s.end;
  }
  if (at < text.length) out.push({ ruby: await ruby(text.slice(at)) });
  return out;
}

async function fillLine(text: string, cuts: Array<{ answer: string; blank: number }>): Promise<SceneFillSegment[]> {
  const spans: Array<{ start: number; end: number; blank: number }> = [];
  for (const c of cuts) {
    let from = 0;
    for (;;) {
      const at = text.indexOf(c.answer, from);
      if (at < 0) break;
      const end = at + c.answer.length;
      if (!spans.some((s) => at < s.end && end > s.start)) { spans.push({ start: at, end, blank: c.blank }); break; }
      from = at + 1;
    }
  }
  spans.sort((a, b) => a.start - b.start);
  const out: SceneFillSegment[] = [];
  let at = 0;
  for (const s of spans) {
    if (s.start > at) out.push({ ruby: await ruby(text.slice(at, s.start)) });
    out.push({ blank: s.blank });
    at = s.end;
  }
  if (at < text.length) out.push({ ruby: await ruby(text.slice(at)) });
  return out;
}

// A stable small hash so option order is deterministic per scene but the
// answer isn't always first.
function hash(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h;
}

export async function buildSceneContent(v: ValidatedScene, targets: SceneTargetInput[]): Promise<SceneContent> {
  const out = v.output;
  const glosses: SceneGloss[] = [
    ...targets.map((t, i) => {
      const declared = out.targets.find((x) => normalizeWord(x.word) === normalizeWord(t.word));
      return {
        surface: v.surfaces[i]!,
        reading: declared?.reading || t.reading,
        meaning: declared?.meaning || t.meaning,
        item_id: t.item_id,
      };
    }),
    ...out.glosses
      .filter((g) => out.lines.some((l) => l.jp.includes(g.surface)))
      .map((g) => ({ surface: g.surface, reading: g.reading, meaning: g.meaning, item_id: null })),
  ];

  const blanks = v.blanks.map((b) => {
    const t = targets[b.target_index]!;
    const opts = [b.answer, ...b.distractors];
    const shift = hash(b.answer + t.item_id) % 3;
    const options = [...opts.slice(shift), ...opts.slice(0, shift)];
    return {
      item_id: t.item_id, word: t.word, answer: b.answer,
      options, answer_index: options.indexOf(b.answer),
      alternates: b.alternates,
    };
  });

  const lines = await Promise.all(out.lines.map(async (l, li) => ({
    speaker: l.speaker,
    en: l.en,
    segments: await segmentLine(l.jp, glosses),
    fill: await fillLine(
      l.jp,
      v.blanks.flatMap((b, bi) => (b.line_index === li ? [{ answer: b.answer, blank: bi }] : [])),
    ),
  })));

  return {
    title: out.title,
    setting: out.setting,
    lines,
    glosses,
    targets: targets.map((t, i) => ({
      item_id: t.item_id, word: t.word, surface: v.surfaces[i]!,
      reading: glosses[i]!.reading, meaning: glosses[i]!.meaning,
    })),
    questions: out.questions,
    blanks,
    open_prompt: {
      prompt_en: out.open_prompt.prompt_en,
      model_answer_ruby: await ruby(out.open_prompt.model_answer_jp),
      model_answer_en: out.open_prompt.model_answer_en,
    },
  };
}

// ----- Calling the model -----

type ClientLike = { messages: { create: (body: unknown, opts?: { signal?: AbortSignal }) => Promise<unknown> } };

export class SceneGenerateError extends Error {
  constructor(message: string, public usage: Usage, public raw: string | null) {
    super(message);
    this.name = "SceneGenerateError";
  }
}

const SCENE_ATTEMPTS = 2; // one automatic retry
const SCENE_MAX_TOKENS = 4096;

// A canned scene for NIHONGO_FAKE_AI=1, built around whatever targets it is
// given so it always passes validation.
export function fakeSceneOutput(targets: SceneTargetInput[]): SceneGenOutput {
  const words = targets.map((t) => normalizeWord(t.word));
  const fillers = ["電車", "天気", "時計", "公園"];
  const distract = (w: string) => fillers.filter((f) => f !== w).slice(0, 2);
  const lines = [
    { speaker: "店員", jp: "いらっしゃいませ。ご注文はお決まりですか。", en: "Welcome. Have you decided on your order?" },
    { speaker: "客", jp: "はい、コーヒーを一つお願いします。", en: "Yes, one coffee, please." },
    ...words.map((w, i) => ({
      speaker: i % 2 === 0 ? "店員" : "客",
      jp: `今日は「${w}」の話をしましょう。`,
      en: `Let's talk about "${targets[i]!.meaning}" today.`,
    })),
    { speaker: "店員", jp: "ありがとうございました。", en: "Thank you very much." },
  ].slice(0, 10);
  return {
    title: "At the cafe",
    setting: "Ordering a coffee at a small cafe near the station.",
    lines,
    targets: targets.map((t, i) => ({ word: t.word, surface: words[i]!, reading: t.reading, meaning: t.meaning })),
    glosses: [{ surface: "注文", reading: "ちゅうもん", meaning: "order" }],
    questions: [
      { question: "Where does this scene take place?", options: ["At a cafe", "At a station", "At a clinic"], answer_index: 0 },
      { question: "What does the customer order?", options: ["Tea", "A coffee", "A sandwich"], answer_index: 1 },
    ],
    blanks: words.slice(0, 4).map((w, i) => ({
      word: targets[i]!.word, line_index: i + 2, answer: w, distractors: distract(w), alternates: [],
    })),
    open_prompt: {
      prompt_en: "The clerk asks if you want anything else. Answer in your own words.",
      model_answer_jp: "いいえ、大丈夫です。",
      model_answer_en: "No, I'm fine.",
    },
  };
}

export async function generateScene(args: {
  targets: SceneTargetInput[];
  jlpt_level: string;
  avoid_settings: string[];
  client?: ClientLike;
}): Promise<{ scene: ValidatedScene; usage: Usage; raw: string }> {
  const usage: Usage = { input_tokens: 0, output_tokens: 0 };
  if (process.env.NIHONGO_FAKE_AI === "1") {
    const output = fakeSceneOutput(args.targets);
    const scene = await validateScene(output, args.targets);
    return { scene, usage, raw: JSON.stringify(output) };
  }
  const { system, user } = buildScenePrompt(args);
  const client = (args.client ?? new Anthropic()) as ClientLike;
  let lastRaw: string | null = null;
  let lastErr: unknown;
  for (let attempt = 0; attempt < SCENE_ATTEMPTS; attempt++) {
    try {
      const resp = await client.messages.create({
        model: MODEL,
        max_tokens: SCENE_MAX_TOKENS,
        system,
        messages: [{ role: "user", content: user }],
      }) as { content: Array<{ type: string; text?: string }>; usage: Usage };
      usage.input_tokens += resp.usage.input_tokens;
      usage.output_tokens += resp.usage.output_tokens;
      const text = resp.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("");
      lastRaw = text;
      const scene = await validateScene(parseSceneOutput(text), args.targets);
      return { scene, usage, raw: text };
    } catch (err) {
      lastErr = err;
    }
  }
  throw new SceneGenerateError(
    lastErr instanceof Error ? lastErr.message : "scene generation failed",
    usage,
    lastRaw,
  );
}
