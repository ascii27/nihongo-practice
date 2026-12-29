// Live chat (ASC-224): the chat partner. Claude plays someone in a fixed
// scenario and answers the learner in 1 to 3 short sentences, at or below
// their level. It works the chat's target words and grammar into the
// conversation so the learner gets a chance to use them, but it never
// corrects, teaches, or mentions them — feedback is the judge's job, once,
// at the end (chat-judge.ts).
//
// Also here: two suggested replies as a hint, and an English translation of
// one line. Every call has a fixed fake for NIHONGO_FAKE_AI=1.
import Anthropic from "@anthropic-ai/sdk";
import {
  CHAT_LIMITS, ChatHintOutput, ChatPartnerOutput, ChatTranslateOutput,
  type ChatMistakeKind, type ChatRole,
} from "@nihongo/shared";
import { MODEL, type Usage } from "./pricing.js";
import { stripFences } from "./parse.js";
import type { PromptPair } from "./prompt.js";

export type ChatCardTarget = {
  item_id: string;
  skill: "vocab" | "grammar";
  word: string;      // vocab: the word; grammar: the pattern
  reading: string;   // vocab only ('' for grammar)
  meaning: string;   // vocab: English meaning; grammar: a short explanation
};

export type ChatMistakeTarget = {
  kind: ChatMistakeKind;
  count: number;       // how often it came up in the lookback window
  original: string;    // the latest example: what the learner wrote
  correction: string;  // ...and what it should have been
  explanation: string;
};

export type ChatTargets = { cards: ChatCardTarget[]; mistakes: ChatMistakeTarget[] };

export type ChatBrief = {
  scenario: { title: string; description: string; partner: string };
  jlpt_level: string;
  targets: ChatTargets;
};

export type ChatTurn = { role: ChatRole; text: string };

type ClientLike = { messages: { create: (body: unknown, opts?: { signal?: AbortSignal }) => Promise<unknown> } };

export class ChatGenerateError extends Error {
  constructor(message: string, public usage: Usage, public raw: string | null) {
    super(message);
    this.name = "ChatGenerateError";
  }
}

const ATTEMPTS = 2; // one automatic retry on a bad response
const fake = () => process.env.NIHONGO_FAKE_AI === "1";

// When the partner starts steering towards a close, and when it must close.
export function wrapUpStage(learnerMessages: number): "none" | "soon" | "now" {
  const max = CHAT_LIMITS.max_learner_messages;
  if (learnerMessages >= max) return "now";
  if (learnerMessages >= max - 3) return "soon";
  return "none";
}

function transcriptText(turns: ChatTurn[]): string {
  if (turns.length === 0) return "(nothing yet)";
  return turns.map((t) => `${t.role === "learner" ? "Learner" : "You"}: ${t.text}`).join("\n");
}

function targetLines(t: ChatTargets): string[] {
  const vocab = t.cards.filter((c) => c.skill === "vocab");
  const grammar = t.cards.filter((c) => c.skill === "grammar");
  const out: string[] = [];
  if (vocab.length > 0) {
    out.push("Words the learner is practising (steer the talk so they have reasons to use them; you may use them too):");
    for (const c of vocab) out.push(`- ${c.word}${c.reading ? `（${c.reading}）` : ""}: ${c.meaning}`);
  }
  if (grammar.length > 0) {
    out.push("Grammar the learner is practising (ask things whose natural answer uses it, and use it yourself):");
    for (const c of grammar) out.push(`- ${c.word}: ${c.meaning.slice(0, 160)}`);
  }
  if (t.mistakes.length > 0) {
    out.push("Things the learner often gets wrong (use the correct form naturally in your own lines so they hear it; never point it out):");
    for (const m of t.mistakes) out.push(`- ${m.kind}: they wrote 「${m.original}」, correct is 「${m.correction}」 (${m.explanation})`);
  }
  if (out.length === 0) out.push("No particular words to practise: just keep a natural, easy conversation going.");
  return out;
}

// Tuned on real chats (ASC-227, gen/src/eval): at N5 the partner reached for
// service keigo (お待ちください, いかがですか, お好きですか), which the level
// cap alone didn't stop, so the lower levels name what to use instead.
export function levelLines(level: string): string[] {
  if (level !== "N5" && level !== "N4") return [];
  return [`At ${level}, no keigo set phrases: say 待ってください not (少々)お待ちください, また来てください not お待ちしています, どうですか not いかがですか, 好きですか not お好きですか, わかりました not かしこまりました, あります not ございます, and leave out ごゆっくり.`];
}

const PARTNER_SYSTEM = `You are a conversation partner in a Japanese role-play for one adult learner who lives in Japan. You stay in character the whole time, as a real person in the scene would.

Rules:
- Reply in Japanese only, 1 to 3 short sentences. Respond to what the learner just said first. Ask one question at most, never two in a line.
- Every word and every grammar pattern you use must be at or below the learner's JLPT level. When in doubt, use the simpler word. That includes polite set phrases: a shop or service worker talking to an N5 or N4 learner uses simple polite です/ます forms, not honorific or humble keigo.
- Never correct the learner, never explain grammar or vocabulary, never switch to English, never praise their Japanese, and never mention that they are practising anything. If you can't understand them, react the way a patient person in the scene would (ask again simply, or guess what they meant).
- Keep the conversation moving and create natural openings for the learner to use the practice words and grammar below, mostly by asking things whose natural answer uses them. Use a practice item yourself only where your character would really say it: at most one in a line, and each one only once or twice in the whole chat. Never force one in where it doesn't make sense, and never take the learner's part: a request or question that belongs to them (like asking permission to sit) is theirs to make, so invite it instead.
- Write normal Japanese with kanji suitable for the level. Do not add readings in brackets, romaji, or translations.

Reply ONLY with valid JSON, no prose, no fences: { "reply": "<your Japanese line>" }`;

export function buildPartnerPrompt(brief: ChatBrief, turns: ChatTurn[]): PromptPair {
  const learnerCount = turns.filter((t) => t.role === "learner").length;
  const stage = wrapUpStage(learnerCount);
  const lines = [
    `Scene: ${brief.scenario.title}. ${brief.scenario.description}`,
    `You are ${brief.scenario.partner}.`,
    `Learner level: JLPT ${brief.jlpt_level}.`,
    ...levelLines(brief.jlpt_level),
    ...targetLines(brief.targets),
    ``,
    `Conversation so far:`,
    transcriptText(turns),
    ``,
  ];
  if (turns.length === 0) lines.push("Open the scene with your first line, as your character would greet the learner.");
  else lines.push("Write your next line.");
  if (stage === "soon") lines.push("The conversation should end within the next few turns: start steering naturally towards a close.");
  if (stage === "now") lines.push("This is your last line: wrap the conversation up naturally and say goodbye, in character. Don't ask a question.");
  return { system: PARTNER_SYSTEM, user: lines.join("\n") };
}

const HINT_SYSTEM = `You help one adult learner of Japanese who is stuck in a role-play conversation. Suggest two different replies they could send next.

Rules:
- Each suggestion is 1 short sentence (2 at most) in natural Japanese at or below the learner's JLPT level, and fits what was just said.
- Make the two suggestions meaningfully different (e.g. one answers, one asks something back).
- Where it fits naturally, use one of the practice words or grammar patterns.
- "en" is a plain English translation of the suggestion.

Reply ONLY with valid JSON, no prose, no fences: { "suggestions": [ { "jp": "<Japanese>", "en": "<English>" }, { "jp": "<Japanese>", "en": "<English>" } ] }`;

export function buildHintPrompt(brief: ChatBrief, turns: ChatTurn[]): PromptPair {
  return {
    system: HINT_SYSTEM,
    user: [
      `Scene: ${brief.scenario.title}. ${brief.scenario.description}`,
      `The other person is ${brief.scenario.partner}.`,
      `Learner level: JLPT ${brief.jlpt_level}.`,
      ...targetLines(brief.targets),
      ``,
      `Conversation so far ("You" is the other person):`,
      transcriptText(turns),
    ].join("\n"),
  };
}

const TRANSLATE_SYSTEM = `You translate one line from a Japanese role-play conversation into natural English for a learner. Translate faithfully; don't explain, don't correct. If the line has mistakes, translate what it most likely means.

Reply ONLY with valid JSON, no prose, no fences: { "english": "<English>" }`;

export function buildTranslatePrompt(args: { scenario: ChatBrief["scenario"]; line: string; context: ChatTurn[] }): PromptPair {
  return {
    system: TRANSLATE_SYSTEM,
    user: [
      `Scene: ${args.scenario.title}. ${args.scenario.description}`,
      `Recent lines, for context:`,
      transcriptText(args.context),
      ``,
      `Translate this line: ${args.line}`,
    ].join("\n"),
  };
}

type SafeParser<T> = {
  safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ path: Array<string | number>; message: string }> } };
};

function parseWith<T>(schema: SafeParser<T>, name: string) {
  return (raw: string): T => {
    const json: unknown = JSON.parse(stripFences(raw));
    const r = schema.safeParse(json);
    if (!r.success) {
      const first = r.error.issues[0];
      throw new Error(`${name} schema: ${first ? `${first.path.join(".")} ${first.message}` : "invalid"}`);
    }
    return r.data;
  };
}

export const parsePartnerOutput = parseWith<ChatPartnerOutput>(ChatPartnerOutput, "chat reply");
export const parseHintOutput = parseWith<ChatHintOutput>(ChatHintOutput, "chat hint");
export const parseTranslateOutput = parseWith<ChatTranslateOutput>(ChatTranslateOutput, "chat translation");

export async function callChatModel<T>(args: {
  prompt: PromptPair;
  parse: (raw: string) => T;
  max_tokens: number;
  client?: ClientLike;
  signal?: AbortSignal;
}): Promise<{ value: T; usage: Usage; raw: string }> {
  const client = (args.client ?? new Anthropic()) as ClientLike;
  const usage: Usage = { input_tokens: 0, output_tokens: 0 };
  let lastRaw: string | null = null;
  let lastErr: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    try {
      const resp = await client.messages.create({
        model: MODEL,
        max_tokens: args.max_tokens,
        system: args.prompt.system,
        messages: [{ role: "user", content: args.prompt.user }],
      }, args.signal ? { signal: args.signal } : undefined) as { content: Array<{ type: string; text?: string }>; usage: Usage };
      usage.input_tokens += resp.usage.input_tokens;
      usage.output_tokens += resp.usage.output_tokens;
      const text = resp.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("");
      lastRaw = text;
      return { value: args.parse(text), usage, raw: text };
    } catch (err) {
      lastErr = err;
    }
  }
  throw new ChatGenerateError(lastErr instanceof Error ? lastErr.message : "chat call failed", usage, lastRaw);
}

// ----- Fixed fakes for NIHONGO_FAKE_AI=1 -----

export const FAKE_OPENING = "いらっしゃいませ。今日は何にしますか。";
export const FAKE_REPLY = "そうですか。いいですね。ほかに何かありますか。";
export const FAKE_CLOSING = "今日はありがとうございました。また来てくださいね。";
export const FAKE_HINT: ChatHintOutput = {
  suggestions: [
    { jp: "コーヒーをお願いします。", en: "A coffee, please." },
    { jp: "おすすめは何ですか。", en: "What do you recommend?" },
  ],
};
export const FAKE_TRANSLATION = "(translation) Welcome. What would you like today?";

export function fakePartnerReply(turns: ChatTurn[]): string {
  if (turns.length === 0) return FAKE_OPENING;
  const learnerCount = turns.filter((t) => t.role === "learner").length;
  return wrapUpStage(learnerCount) === "now" ? FAKE_CLOSING : FAKE_REPLY;
}

const ZERO: Usage = { input_tokens: 0, output_tokens: 0 };

// ----- Calls -----

export async function generatePartnerReply(args: {
  brief: ChatBrief;
  turns: ChatTurn[];
  client?: ClientLike;
  signal?: AbortSignal;
}): Promise<{ reply: string; usage: Usage }> {
  if (fake()) return { reply: fakePartnerReply(args.turns), usage: { ...ZERO } };
  const { value, usage } = await callChatModel({
    prompt: buildPartnerPrompt(args.brief, args.turns),
    parse: parsePartnerOutput,
    max_tokens: 400,
    client: args.client,
    signal: args.signal,
  });
  return { reply: value.reply, usage };
}

export async function generateChatHint(args: {
  brief: ChatBrief;
  turns: ChatTurn[];
  client?: ClientLike;
  signal?: AbortSignal;
}): Promise<{ suggestions: ChatHintOutput["suggestions"]; usage: Usage }> {
  if (fake()) return { suggestions: FAKE_HINT.suggestions.map((s) => ({ ...s })), usage: { ...ZERO } };
  const { value, usage } = await callChatModel({
    prompt: buildHintPrompt(args.brief, args.turns),
    parse: parseHintOutput,
    max_tokens: 500,
    client: args.client,
    signal: args.signal,
  });
  return { suggestions: value.suggestions, usage };
}

export async function generateChatTranslation(args: {
  scenario: ChatBrief["scenario"];
  line: string;
  context: ChatTurn[];
  client?: ClientLike;
  signal?: AbortSignal;
}): Promise<{ english: string; usage: Usage }> {
  if (fake()) return { english: FAKE_TRANSLATION, usage: { ...ZERO } };
  const { value, usage } = await callChatModel({
    prompt: buildTranslatePrompt(args),
    parse: parseTranslateOutput,
    max_tokens: 400,
    client: args.client,
    signal: args.signal,
  });
  return { english: value.english, usage };
}
