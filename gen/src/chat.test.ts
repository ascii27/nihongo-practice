import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { CHAT_LIMITS } from "@nihongo/shared";
import {
  buildPartnerPrompt, buildHintPrompt, buildTranslatePrompt, parsePartnerOutput, parseHintOutput,
  generatePartnerReply, generateChatHint, generateChatTranslation, wrapUpStage, ChatGenerateError,
  FAKE_OPENING, FAKE_REPLY, FAKE_CLOSING, FAKE_HINT, FAKE_TRANSLATION,
  type ChatBrief, type ChatTurn,
} from "./chat.js";

const BRIEF: ChatBrief = {
  scenario: { title: "At a café", description: "Order a drink.", partner: "a barista at a small café" },
  jlpt_level: "N4",
  targets: {
    cards: [
      { item_id: "00000000-0000-4000-8000-000000000001", skill: "vocab", word: "飲み物", reading: "のみもの", meaning: "drink" },
      { item_id: "00000000-0000-4000-8000-000000000002", skill: "grammar", word: "〜たい", reading: "", meaning: "want to do" },
    ],
    mistakes: [{ kind: "particle", count: 3, original: "コーヒーが飲みます", correction: "コーヒーを飲みます", explanation: "を marks the object." }],
  },
};

const EMPTY: ChatBrief = { ...BRIEF, targets: { cards: [], mistakes: [] } };

function turns(learner: number): ChatTurn[] {
  const out: ChatTurn[] = [{ role: "partner", text: "いらっしゃいませ。" }];
  for (let i = 0; i < learner; i++) out.push({ role: "learner", text: `はい${i}` }, { role: "partner", text: "そうですか。" });
  return out;
}

function client(texts: string[]) {
  const calls: unknown[] = [];
  return {
    calls,
    messages: {
      create: async (body: unknown) => {
        calls.push(body);
        const text = texts.shift();
        if (text === undefined) throw new Error("no more responses");
        return { content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 5 } };
      },
    },
  };
}

describe("partner prompt", () => {
  it("sets the scene, the level, the character and the targets", () => {
    const p = buildPartnerPrompt(BRIEF, turns(1));
    expect(p.user).toContain("a barista at a small café");
    expect(p.user).toContain("JLPT N4");
    expect(p.user).toContain("飲み物（のみもの）: drink");
    expect(p.user).toContain("〜たい");
    expect(p.user).toContain("コーヒーを飲みます");
    expect(p.user).toContain("Learner: はい0");
    expect(p.system).toMatch(/1 to 3 short sentences/);
    expect(p.system).toMatch(/Never correct/);
    expect(p.system).toMatch(/never mention that they are practising/);
  });

  it("names plain words in place of service keigo at N5 and N4 only", () => {
    expect(buildPartnerPrompt(BRIEF, turns(1)).user).toContain("待ってください not (少々)お待ちください");
    expect(buildPartnerPrompt({ ...BRIEF, jlpt_level: "N5" }, []).user).toContain("At N5,");
    expect(buildPartnerPrompt({ ...BRIEF, jlpt_level: "N3" }, []).user).not.toContain("お待ちください");
  });

  it("works with no targets", () => {
    const p = buildPartnerPrompt(EMPTY, []);
    expect(p.user).toContain("No particular words to practise");
    expect(p.user).toContain("Open the scene");
  });

  it("wraps up at the message cap", () => {
    const max = CHAT_LIMITS.max_learner_messages;
    expect(max).toBe(40);
    expect(wrapUpStage(max - 4)).toBe("none");
    expect(wrapUpStage(max - 3)).toBe("soon");
    expect(wrapUpStage(max)).toBe("now");
    expect(buildPartnerPrompt(BRIEF, turns(max - 1)).user).toContain("start steering");
    expect(buildPartnerPrompt(BRIEF, turns(max)).user).toContain("This is your last line");
    expect(buildPartnerPrompt(BRIEF, turns(5)).user).not.toContain("last line");
  });

  it("hint and translate prompts carry the context", () => {
    expect(buildHintPrompt(BRIEF, turns(1)).user).toContain("飲み物");
    const t = buildTranslatePrompt({ scenario: BRIEF.scenario, line: "ありがとう", context: turns(1) });
    expect(t.user).toContain("Translate this line: ありがとう");
  });
});

describe("parsing", () => {
  it("accepts a reply, with or without fences", () => {
    expect(parsePartnerOutput('{"reply":"こんにちは。"}').reply).toBe("こんにちは。");
    expect(parsePartnerOutput('```json\n{"reply":" はい。 "}\n```').reply).toBe("はい。");
  });
  it("rejects an empty reply and a hint without exactly two suggestions", () => {
    expect(() => parsePartnerOutput('{"reply":""}')).toThrow(/chat reply schema/);
    expect(() => parseHintOutput('{"suggestions":[{"jp":"はい","en":"yes"}]}')).toThrow(/chat hint schema/);
  });
});

describe("calls", () => {
  const prev = process.env.NIHONGO_FAKE_AI;
  beforeEach(() => { delete process.env.NIHONGO_FAKE_AI; });
  afterEach(() => { if (prev === undefined) delete process.env.NIHONGO_FAKE_AI; else process.env.NIHONGO_FAKE_AI = prev; });

  it("retries one bad response and sums usage", async () => {
    const c = client(["not json", '{"reply":"いいですね。"}']);
    const r = await generatePartnerReply({ brief: BRIEF, turns: turns(1), client: c });
    expect(r.reply).toBe("いいですね。");
    expect(r.usage).toEqual({ input_tokens: 20, output_tokens: 10 });
  });

  it("throws with usage after two bad responses", async () => {
    const c = client(["nope", "still nope"]);
    const err = await generatePartnerReply({ brief: BRIEF, turns: turns(1), client: c }).catch((e) => e);
    expect(err).toBeInstanceOf(ChatGenerateError);
    expect(err.usage.input_tokens).toBe(20);
  });

  it("hint and translation", async () => {
    const h = await generateChatHint({ brief: BRIEF, turns: turns(1), client: client(['{"suggestions":[{"jp":"はい","en":"Yes"},{"jp":"いいえ","en":"No"}]}']) });
    expect(h.suggestions.map((s) => s.jp)).toEqual(["はい", "いいえ"]);
    const t = await generateChatTranslation({ scenario: BRIEF.scenario, line: "はい", context: [], client: client(['{"english":"Yes."}']) });
    expect(t.english).toBe("Yes.");
  });

  it("has fixed fakes", async () => {
    process.env.NIHONGO_FAKE_AI = "1";
    const boom = { messages: { create: async () => { throw new Error("should not be called"); } } };
    expect((await generatePartnerReply({ brief: BRIEF, turns: [], client: boom })).reply).toBe(FAKE_OPENING);
    expect((await generatePartnerReply({ brief: BRIEF, turns: turns(1), client: boom })).reply).toBe(FAKE_REPLY);
    expect((await generatePartnerReply({ brief: BRIEF, turns: turns(CHAT_LIMITS.max_learner_messages), client: boom })).reply).toBe(FAKE_CLOSING);
    expect((await generateChatHint({ brief: BRIEF, turns: [], client: boom })).suggestions).toEqual(FAKE_HINT.suggestions);
    expect((await generateChatTranslation({ scenario: BRIEF.scenario, line: "x", context: [], client: boom })).english).toBe(FAKE_TRANSLATION);
  });
});
