// Live chat (ASC-224): the judge. One call over the whole transcript once the
// chat is over. It returns a short summary, corrections to the learner's
// messages, a verdict for each target card the learner used, ratings by
// grammar area, and words the learner was missing.
//
// The model must quote the learner's own words for every verdict and
// correction. validateJudgeOutput checks each quote against the learner's
// messages — ignoring differences in character width (Ａ/A, ｶ/カ, full-width
// spaces) and spacing — and drops any that isn't really there, so the judge
// can't credit or blame the learner for something they never wrote.
import { CHAT_LIMITS, ChatJudgeOutput, type ChatAreaRating, type ChatMistakeKind } from "@nihongo/shared";
import type { Usage } from "./pricing.js";
import type { PromptPair } from "./prompt.js";
import { callChatModel, type ChatBrief, type ChatCardTarget } from "./chat.js";
import { stripFences } from "./parse.js";

export type JudgeTurn = { position: number; role: "learner" | "partner"; text: string };

// A catalog grammar point the judge may tag a correction with (at or below
// the chat's level). `slug` is the stable key, e.g. 'n5-3'.
export type JudgeGrammarPoint = { slug: string; title: string; meaning: string };

export type JudgeInput = {
  brief: ChatBrief;
  transcript: JudgeTurn[];
  grammar_points?: JudgeGrammarPoint[];
};

export type JudgedCorrection = {
  position: number;        // the learner message it quotes
  quote: string;
  kind: ChatMistakeKind;
  correction: string;
  explanation: string;
  grammar_point: string | null;   // a slug from input.grammar_points
};

export type JudgedVerdict = {
  item_id: string;
  outcome: "used" | "misused" | "unclear";
  position: number;        // the learner message it quotes
  quote: string;
  note: string | null;
};

export type ChatJudgement = {
  summary: string;
  corrections: JudgedCorrection[];
  verdicts: JudgedVerdict[];
  areas: Array<{ area: string; rating: ChatAreaRating; note: string }>;
  missing_words: Array<{ english: string; japanese: string; reading: string }>;
  // How many quoted items were thrown out because the quote didn't match.
  dropped: { verdicts: number; corrections: number };
};

// Width- and spacing-insensitive form for quote matching: NFKC folds
// full-width ASCII and half-width katakana into their usual forms, then all
// whitespace goes. Wave-dash variants are folded too.
export function normalizeQuote(s: string): string {
  return s.normalize("NFKC").replace(/[〜～]/g, "~").replace(/\s+/g, "");
}

// The learner message (by position) that contains `quote`, or null.
export function findQuote(quote: string, learner: JudgeTurn[]): number | null {
  const q = normalizeQuote(quote);
  if (!q) return null;
  for (const t of learner) {
    if (normalizeQuote(t.text).includes(q)) return t.position;
  }
  return null;
}

const JUDGE_SYSTEM = `You review a Japanese role-play conversation that one adult learner just had with a partner. Judge only the LEARNER's messages; the partner's lines are context.

Return:
- "summary": 2 to 3 encouraging, specific English sentences about how the learner did, addressed to them as "you".
- "corrections": each real mistake in a learner message. "quote" is the learner's wording copied EXACTLY from their message (a short span, not the whole message); "kind" is one of grammar, particle, conjugation, vocab, politeness, other; "correction" is the corrected Japanese for that span; "explanation" is one short English sentence; "grammar_point" is the slug of the grammar catalog entry the mistake is about, when one clearly fits (leave it out otherwise). At most ${CHAT_LIMITS.max_mistakes_per_message} per message.
  Correct only what a native speaker would notice as wrong: a wrong particle, conjugation, word or grammar, a typo, or speech plainly too rude for the person they're talking to (for example plain forms to a doctor). Never correct Japanese that is grammatical and natural just because another phrasing is more common or more polite; kana where kanji exists; casual style, plain forms or dropped particles in a relaxed talk; ordinary friendly words like ありがとう or すみません to a classmate or friend; grammar above the learner's level that is used correctly. When in doubt, leave it out.
- "verdicts": one entry (at most) for each practice card (by its id) that the learner actually tried to use. "outcome" is "used" when they used it correctly — the right form AND the right meaning for what they wanted to say; "misused" when they tried but got the form or the meaning wrong (for example 貸す, to lend, where they meant to borrow); and "unclear" when you can't tell (for example they only repeated the partner's words, or the sentence is too garbled to judge). "quote" is the exact span from the learner's message where they used it. Leave out cards they never tried. Never invent a quote.
- "areas": ratings for 2 to 5 grammar areas the conversation really exercised (for example particles, verb conjugation, politeness, question forms, counters), each "strong", "okay" or "needs_work", with a short English note.
- "missing_words": words the learner needed but didn't know (they used English, romaji, a description, or gave up), with the Japanese, its reading in hiragana and the English. Empty when there were none.

Reply ONLY with valid JSON in this exact shape, no prose, no fences:
{ "summary": "<English>",
  "corrections": [ { "quote": "<exact learner text>", "kind": "particle", "correction": "<Japanese>", "explanation": "<English>", "grammar_point": "<slug, optional>" } ],
  "verdicts": [ { "item_id": "<card id>", "outcome": "used", "quote": "<exact learner text>", "note": "<optional English>" } ],
  "areas": [ { "area": "<English>", "rating": "okay", "note": "<English>" } ],
  "missing_words": [ { "english": "<English>", "japanese": "<Japanese>", "reading": "<hiragana>" } ] }`;

function cardLine(c: ChatCardTarget): string {
  return `- id ${c.item_id} (${c.skill}): ${c.word}${c.reading ? `（${c.reading}）` : ""} — ${c.meaning.slice(0, 160)}`;
}

export function buildJudgePrompt(input: JudgeInput): PromptPair {
  const { brief, transcript } = input;
  const lines = [
    `Scene: ${brief.scenario.title}. ${brief.scenario.description} The partner played ${brief.scenario.partner}.`,
    `Learner level: JLPT ${brief.jlpt_level}.`,
    brief.targets.cards.length > 0 ? `Practice cards:` : `Practice cards: none.`,
    ...brief.targets.cards.map(cardLine),
    ``,
    ...(input.grammar_points && input.grammar_points.length > 0
      ? [`Grammar catalog (slug: pattern — meaning):`,
         ...input.grammar_points.map((g) => `${g.slug}: ${g.title} — ${g.meaning.slice(0, 80)}`), ``]
      : []),
    `Transcript (#position role: text):`,
    ...transcript.map((t) => `#${t.position} ${t.role === "learner" ? "LEARNER" : "partner"}: ${t.text}`),
  ];
  return { system: JUDGE_SYSTEM, user: lines.join("\n") };
}

export function parseJudgeOutput(raw: string): ChatJudgeOutput {
  const json: unknown = JSON.parse(stripFences(raw));
  const r = ChatJudgeOutput.safeParse(json);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new Error(`chat judge schema: ${first ? `${first.path.join(".")} ${first.message}` : "invalid"}`);
  }
  return r.data;
}

// Keeps only what the transcript backs up: verdicts for the chat's own cards,
// at most one per card, and corrections — each with a quote found in a
// learner message.
export function validateJudgeOutput(out: ChatJudgeOutput, input: JudgeInput): ChatJudgement {
  const learner = input.transcript.filter((t) => t.role === "learner");
  const cardIds = new Set(input.brief.targets.cards.map((c) => c.item_id));
  const slugs = new Set((input.grammar_points ?? []).map((g) => g.slug));
  const dropped = { verdicts: 0, corrections: 0 };

  const verdicts: JudgedVerdict[] = [];
  const seen = new Set<string>();
  for (const v of out.verdicts) {
    if (!cardIds.has(v.item_id) || seen.has(v.item_id)) { dropped.verdicts++; continue; }
    const position = findQuote(v.quote, learner);
    if (position === null) { dropped.verdicts++; continue; }
    seen.add(v.item_id);
    verdicts.push({ item_id: v.item_id, outcome: v.outcome, position, quote: v.quote, note: v.note?.trim() || null });
  }

  const corrections: JudgedCorrection[] = [];
  const perMessage = new Map<number, number>();
  for (const c of out.corrections) {
    const position = findQuote(c.quote, learner);
    const n = position === null ? 0 : perMessage.get(position) ?? 0;
    if (position === null || n >= CHAT_LIMITS.max_mistakes_per_message) { dropped.corrections++; continue; }
    perMessage.set(position, n + 1);
    const gp = c.grammar_point?.trim().toLowerCase();
    corrections.push({
      position, quote: c.quote, kind: c.kind, correction: c.correction, explanation: c.explanation,
      grammar_point: gp && slugs.has(gp) ? gp : null,
    });
  }

  return {
    summary: out.summary,
    corrections,
    verdicts,
    areas: out.areas.map((a) => ({ area: a.area, rating: a.rating, note: a.note })),
    missing_words: out.missing_words,
    dropped,
  };
}

// The fixed judgement for NIHONGO_FAKE_AI=1: a card counts as used when its
// word appears in a learner message; no corrections.
export function fakeJudgeOutput(input: JudgeInput): ChatJudgeOutput {
  const learner = input.transcript.filter((t) => t.role === "learner");
  const verdicts = input.brief.targets.cards.flatMap((c) => {
    const word = c.word.replace(/^[〜～~]+/, "");
    const hit = learner.find((t) => word && normalizeQuote(t.text).includes(normalizeQuote(word)));
    return hit ? [{ item_id: c.item_id, outcome: "used" as const, quote: hit.text }] : [];
  });
  return {
    summary: "You kept the conversation going and answered every question. Nice work.",
    corrections: [],
    verdicts,
    areas: [{ area: "politeness", rating: "okay", note: "You used です/ます consistently." }],
    missing_words: [],
  };
}

export async function judgeChat(args: JudgeInput & {
  client?: Parameters<typeof callChatModel>[0]["client"];
  signal?: AbortSignal;
}): Promise<{ judgement: ChatJudgement; usage: Usage; raw: string }> {
  const input: JudgeInput = { brief: args.brief, transcript: args.transcript, grammar_points: args.grammar_points };
  if (process.env.NIHONGO_FAKE_AI === "1") {
    const out = fakeJudgeOutput(input);
    return { judgement: validateJudgeOutput(out, input), usage: { input_tokens: 0, output_tokens: 0 }, raw: JSON.stringify(out) };
  }
  const { value, usage, raw } = await callChatModel({
    prompt: buildJudgePrompt(input),
    parse: parseJudgeOutput,
    max_tokens: 4096,
    client: args.client,
    signal: args.signal,
  });
  return { judgement: validateJudgeOutput(value, input), usage, raw };
}
