import { describe, it, expect } from "vitest";
import { Skill, ListeningPrompt, ListeningAnswer, DashboardResponse, CreateLessonRequest, LessonDetail, TodayLessonResponse, LessonBlock, UpdateSettingsRequest, SettingsStatusResponse,
  CHAT_LIMITS, CHAT_SCENARIOS, ChatScenarioId, StartChatRequest, SendChatMessageRequest, ChatSummary,
  ChatHintOutput, ChatJudgeOutput, ChatPartnerOutput } from "./types.js";

describe("listening types", () => {
  it("accepts listening as a Skill", () => {
    expect(Skill.parse("listening")).toBe("listening");
  });

  it("parses a valid ListeningPrompt", () => {
    const p = {
      audio_url: "/audio/abc.mp3",
      audio_kind: "dialogue",
      topic: "at the station",
      jlpt_level: "N4",
      questions: [
        { question_english: "Where are they?", options: ["a", "b", "c", "d"], answer_index: 1 },
      ],
    };
    expect(ListeningPrompt.parse(p)).toEqual(p);
  });

  it("rejects a question without exactly 4 options", () => {
    const bad = {
      audio_url: "/audio/abc.mp3", audio_kind: "monologue", topic: "t", jlpt_level: "N5",
      questions: [{ question_english: "q", options: ["a", "b"], answer_index: 0 }],
    };
    expect(ListeningPrompt.safeParse(bad).success).toBe(false);
  });

  it("parses a ListeningAnswer", () => {
    const a = { transcript_ruby: "<ruby>駅<rt>えき</rt></ruby>です", translation_english: "It's a station." };
    expect(ListeningAnswer.parse(a)).toEqual(a);
  });

  it("DashboardResponse.by_skill requires a listening bucket", () => {
    const base = { due: 0, new: 0 };
    const without = {
      streak_days: 0, last_practiced_at: null,
      by_skill: { vocab: base, grammar: base, reading: base, conjugation: base, particle: base, explain: base },
    };
    expect(DashboardResponse.safeParse(without).success).toBe(false);
  });
});

describe("lesson types", () => {
  it("accepts a valid auto CreateLessonRequest", () => {
    const r = { mode: "auto", theme: "giving advice", jlpt_level: "N4" };
    expect(CreateLessonRequest.parse(r)).toEqual(r);
  });
  it("accepts a valid manual CreateLessonRequest", () => {
    const r = { mode: "manual", grammar_point_ids: ["11111111-1111-1111-1111-111111111111"], jlpt_level: "N4" };
    expect(CreateLessonRequest.parse(r)).toEqual(r);
  });
  it("rejects a manual request with no grammar points", () => {
    expect(CreateLessonRequest.safeParse({ mode: "manual", grammar_point_ids: [], jlpt_level: "N5" }).success).toBe(false);
  });
  it("rejects a manual request with more than 3 grammar points", () => {
    const ids = Array.from({ length: 4 }, (_, i) => `1111111${i}-1111-1111-1111-111111111111`);
    expect(CreateLessonRequest.safeParse({ mode: "manual", grammar_point_ids: ids, jlpt_level: "N5" }).success).toBe(false);
  });
  it("rejects an invalid jlpt level", () => {
    expect(CreateLessonRequest.safeParse({ mode: "auto", theme: "x", jlpt_level: "N9" }).success).toBe(false);
  });
  it("parses TodayLessonResponse with a null lesson", () => {
    expect(TodayLessonResponse.parse({ lesson: null, generating: true })).toEqual({ lesson: null, generating: true });
  });
  it("parses a LessonDetail with ordered blocks", () => {
    const d = { id: "11111111-1111-1111-1111-111111111111", title: "t", topic: "x", jlpt_level: "N4", mode: "auto", status: "ready", progress: "not_started", current_section: null, blocks: [] };
    expect(LessonDetail.parse(d)).toEqual(d);
  });
});

describe("LessonBlock", () => {
  it("parses a grammar block with a dialogue + explanation", () => {
    const b = LessonBlock.parse({
      type: "grammar",
      point: { id: "11111111-1111-1111-1111-111111111111", title: "〜てもいい", romaji: "te mo ii", meaning: "may; is allowed to" },
      dialog: [{ speaker: "A", jp_ruby: "<ruby>行<rt>い</rt></ruby>ってもいいですか", en: "May I go?" }],
      explanation: "〜てもいい asks or grants permission. Attach it to the て-form...",
    });
    expect(b.type).toBe("grammar");
  });
  it("parses a reading block carrying a single item", () => {
    const item = { id: "22222222-2222-2222-2222-222222222222", skill: "reading", prompt: {}, answer: {}, source: "ai", tags: [], created_at: "2026-07-11T00:00:00.000Z" };
    const b = LessonBlock.parse({ type: "reading", item });
    expect(b.type).toBe("reading");
  });
});

describe("daily review target types", () => {
  const fullBySkill = {
    vocab: { due: 0, new: 0 }, grammar: { due: 0, new: 0 }, reading: { due: 0, new: 0 },
    conjugation: { due: 0, new: 0 }, particle: { due: 0, new: 0 }, explain: { due: 0, new: 0 },
    listening: { due: 0, new: 0 }, kanji: { due: 0, new: 0 },
  };

  it("DashboardResponse requires the budget fields", () => {
    const without = { streak_days: 0, last_practiced_at: null, by_skill: fullBySkill };
    expect(DashboardResponse.safeParse(without).success).toBe(false);

    const with_ = {
      ...without, daily_target: 30, reviewed_today: 4, remaining: 26,
      session_size: 26, another_round_size: 30, drill_available: 0,
      srs_size: 40, srs_due: 30, srs_new: 10,
    };
    expect(DashboardResponse.safeParse(with_).success).toBe(true);
  });

  it("DashboardResponse requires drill_available", () => {
    const full = {
      streak_days: 0, last_practiced_at: null, by_skill: fullBySkill,
      daily_target: 30, reviewed_today: 4, remaining: 26, session_size: 26, another_round_size: 30,
      srs_size: 40, srs_due: 30, srs_new: 10,
    };
    expect(DashboardResponse.safeParse(full).success).toBe(false);
    expect(DashboardResponse.safeParse({ ...full, drill_available: 3 }).success).toBe(true);
  });

  it("DashboardResponse requires the SRS fields", () => {
    const full = {
      streak_days: 0, last_practiced_at: null, by_skill: fullBySkill,
      daily_target: 30, reviewed_today: 4, remaining: 26, session_size: 26, another_round_size: 30,
      drill_available: 0, srs_size: 40, srs_due: 30, srs_new: 10,
    };
    expect(DashboardResponse.safeParse(full).success).toBe(true);
    const { srs_size: _s, ...withoutSize } = full;
    expect(DashboardResponse.safeParse(withoutSize).success).toBe(false);
  });

  it("DashboardResponse requires the session-size fields", () => {
    const base = {
      streak_days: 0, last_practiced_at: null, by_skill: fullBySkill,
      daily_target: 30, reviewed_today: 4, remaining: 26,
    };
    expect(DashboardResponse.safeParse({ ...base, another_round_size: 30 }).success).toBe(false);
    expect(DashboardResponse.safeParse({ ...base, session_size: 26 }).success).toBe(false);
  });

  it("SettingsStatusResponse carries the daily target and level", () => {
    expect(SettingsStatusResponse.safeParse({ ai_key_configured: true }).success).toBe(false);
    expect(SettingsStatusResponse.safeParse({ ai_key_configured: true, daily_review_target: 30 }).success).toBe(false);
    expect(SettingsStatusResponse.safeParse({ ai_key_configured: true, daily_review_target: 30, jlpt_level: "N4" }).success).toBe(true);
  });

  it("UpdateSettingsRequest takes either field alone, or both, but not neither", () => {
    expect(UpdateSettingsRequest.safeParse({ jlpt_level: "N3" }).success).toBe(true);
    expect(UpdateSettingsRequest.safeParse({ daily_review_target: 40, jlpt_level: "N1" }).success).toBe(true);
    expect(UpdateSettingsRequest.safeParse({}).success).toBe(false);
    expect(UpdateSettingsRequest.safeParse({ jlpt_level: "N6" }).success).toBe(false);
    expect(UpdateSettingsRequest.safeParse({ jlpt_level: "n3" }).success).toBe(false);
    expect(UpdateSettingsRequest.safeParse({ jlpt_level: "N3", extra: 1 }).success).toBe(false);
  });

  it("UpdateSettingsRequest accepts multiples of 10 from 10 to 100", () => {
    for (const n of [10, 30, 100]) {
      expect(UpdateSettingsRequest.safeParse({ daily_review_target: n }).success).toBe(true);
    }
  });

  it("UpdateSettingsRequest rejects out-of-range and non-multiples", () => {
    for (const n of [0, 5, 25, 105, 30.5]) {
      expect(UpdateSettingsRequest.safeParse({ daily_review_target: n }).success).toBe(false);
    }
  });
});

describe("live chat types", () => {
  it("every scenario in the list has a valid, unique id, and every id has a scenario", () => {
    const ids = CHAT_SCENARIOS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(ChatScenarioId.safeParse(id).success).toBe(true);
    expect([...ids].sort()).toEqual([...ChatScenarioId.options].sort());
  });

  it("StartChatRequest takes a known scenario only", () => {
    expect(StartChatRequest.safeParse({ scenario: "cafe" }).success).toBe(true);
    expect(StartChatRequest.safeParse({ scenario: "moon" }).success).toBe(false);
    expect(StartChatRequest.safeParse({}).success).toBe(false);
  });

  it("SendChatMessageRequest trims, and rejects empty or over-long text", () => {
    expect(SendChatMessageRequest.parse({ text: "  こんにちは  ", client_id: "00000000-0000-4000-8000-000000000001" }).text).toBe("こんにちは");
    expect(SendChatMessageRequest.safeParse({ text: "   ", client_id: "00000000-0000-4000-8000-000000000001" }).success).toBe(false);
    const max = "あ".repeat(CHAT_LIMITS.max_message_chars);
    expect(SendChatMessageRequest.safeParse({ text: max, client_id: "00000000-0000-4000-8000-000000000001" }).success).toBe(true);
    expect(SendChatMessageRequest.safeParse({ text: max + "あ", client_id: "00000000-0000-4000-8000-000000000001" }).success).toBe(false);
  });

  it("the streak threshold sits inside the message cap", () => {
    expect(CHAT_LIMITS.min_learner_messages_for_streak).toBe(3);
    expect(CHAT_LIMITS.min_learner_messages_for_streak).toBeLessThanOrEqual(CHAT_LIMITS.max_learner_messages);
  });

  it("ChatSummary requires a level from N5 to N1", () => {
    const base = {
      id: "00000000-0000-4000-8000-000000000001", scenario: "cafe", status: "active",
      learner_message_count: 0, started_at: "2026-12-24T00:00:00Z", ended_at: null,
    };
    expect(ChatSummary.safeParse({ ...base, jlpt_level: "N2" }).success).toBe(true);
    expect(ChatSummary.safeParse({ ...base, jlpt_level: "N0" }).success).toBe(false);
  });
});

describe("live chat 2 schemas", () => {
  it("SendChatMessageRequest requires a uuid client_id", () => {
    expect(SendChatMessageRequest.safeParse({ text: "はい", client_id: "00000000-0000-4000-8000-000000000001" }).success).toBe(true);
    expect(SendChatMessageRequest.safeParse({ text: "はい", client_id: "x" }).success).toBe(false);
    expect(SendChatMessageRequest.safeParse({ text: "はい" }).success).toBe(false);
  });

  it("target limits match the ticket", () => {
    expect(CHAT_LIMITS.max_learner_messages).toBe(40);
    expect(CHAT_LIMITS.max_vocab_targets).toBe(8);
    expect(CHAT_LIMITS.due_vocab_targets).toBe(5);
    expect(CHAT_LIMITS.max_grammar_targets).toBe(2);
    expect(CHAT_LIMITS.max_mistake_targets).toBe(2);
  });

  it("model outputs: a non-empty reply, exactly two hints, known ratings", () => {
    expect(ChatPartnerOutput.safeParse({ reply: " " }).success).toBe(false);
    expect(ChatHintOutput.safeParse({ suggestions: [{ jp: "a", en: "a" }] }).success).toBe(false);
    const judge = { summary: "ok", corrections: [], verdicts: [], areas: [{ area: "particles", rating: "okay", note: "" }], missing_words: [] };
    expect(ChatJudgeOutput.safeParse(judge).success).toBe(true);
    expect(ChatJudgeOutput.safeParse({ ...judge, areas: [{ area: "x", rating: "bad", note: "" }] }).success).toBe(false);
  });
});
