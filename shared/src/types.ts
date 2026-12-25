import { z } from "zod";

export { sanitizeRuby } from "./sanitize.js";

export const AuthCheckRequest = z.object({}).strict();
export type AuthCheckRequest = z.infer<typeof AuthCheckRequest>;

export const AuthCheckResponse = z.object({ ok: z.literal(true) });
export type AuthCheckResponse = z.infer<typeof AuthCheckResponse>;

// ----- Vocab item -----

export const VocabPrompt = z.object({
  sentence_ruby: z.string(),
  target: z.string(),
  sentence_english: z.string(),
});
export type VocabPrompt = z.infer<typeof VocabPrompt>;

export const VocabAnswer = z.object({
  meaning: z.string(),
  reading: z.string(),
  notes: z.string().optional(),
});
export type VocabAnswer = z.infer<typeof VocabAnswer>;

export const Skill = z.enum(["vocab", "grammar", "reading", "conjugation", "particle", "explain", "listening", "kanji"]);
export type Skill = z.infer<typeof Skill>;

export const Source = z.enum(["seed", "ai", "user"]);
export type Source = z.infer<typeof Source>;

export const ItemRecord = z.object({
  id: z.string().uuid(),
  skill: Skill,
  prompt: z.unknown(),
  answer: z.unknown(),
  source: Source,
  external_id: z.string().nullable().optional(),
  tags: z.array(z.string()),
  created_at: z.string(),        // ISO
});
export type ItemRecord = z.infer<typeof ItemRecord>;

// ----- API: queue -----

export const QueueResponse = z.object({
  due: z.array(ItemRecord),
  new: z.array(ItemRecord),
});
export type QueueResponse = z.infer<typeof QueueResponse>;

// ----- Focus -----
// Optional narrowing of a review session: at most one skill and one tag.
export const Focus = z.object({
  skill: Skill.optional(),
  tag: z.string().uuid().optional(),
});
export type Focus = z.infer<typeof Focus>;

// Drill ("drill all anyway"): every card in a focus, schedule ignored.
export const DrillQueueResponse = z.object({ items: z.array(ItemRecord) });
export type DrillQueueResponse = z.infer<typeof DrillQueueResponse>;

// ----- API: sessions -----

export const StartSessionRequest = z.object({
  skill_filter: Skill.optional(),
  tag_filter: z.string().uuid().optional(),
});
export type StartSessionRequest = z.infer<typeof StartSessionRequest>;

export const StartSessionResponse = z.object({ id: z.string().uuid() });
export type StartSessionResponse = z.infer<typeof StartSessionResponse>;

export const EndSessionRequest = z.object({
  ended_at: z.string().datetime(),  // ISO
});
export type EndSessionRequest = z.infer<typeof EndSessionRequest>;

// ----- API: reviews -----

export const ReviewResult = z.enum(["got_it", "missed"]);
export type ReviewResult = z.infer<typeof ReviewResult>;

// `scheduled` grades through the Leitner schedule. `drill` is practice chosen
// outside the schedule (drill-all-anyway on a focus): it is logged as history
// and kept out of the daily target, but never moves a card's box or due date.
export const ReviewMode = z.enum(["scheduled", "drill"]);
export type ReviewMode = z.infer<typeof ReviewMode>;

export const SubmitReviewRequest = z.object({
  item_id: z.string().uuid(),
  result: ReviewResult,
  reviewed_at: z.string().datetime(),       // ISO, client-supplied
  session_id: z.string().uuid().optional(),
  answer_given: z.string().max(200).optional(),
  mode: ReviewMode.optional(),              // absent = scheduled
});
export type SubmitReviewRequest = z.infer<typeof SubmitReviewRequest>;

export const ReviewStateResponse = z.object({
  box: z.number().int().min(1).max(5),
  next_review_at: z.string().datetime(),    // ISO
  total_reviews: z.number().int().nonnegative(),
  total_missed: z.number().int().nonnegative(),
});
export type ReviewStateResponse = z.infer<typeof ReviewStateResponse>;

// A drill reports the card's unchanged box (0 = never studied).
export const DrillReviewResponse = z.object({
  mode: z.literal("drill"),
  box: z.number().int().min(0).max(5),
});
export type DrillReviewResponse = z.infer<typeof DrillReviewResponse>;

// ----- API: eva feed (GET /api/eva/changes, Bearer NIHONGO_EVA_API_KEY) -----
// hermes polls this every 15 min. `seq` is one cursor space across both kinds;
// `next` equals `after` when nothing is new; `more: true` = call again now.

export const EvaChangesQuery = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(200).default(200),
});
export type EvaChangesQuery = z.infer<typeof EvaChangesQuery>;

export const EvaReviewLoggedData = z.object({
  item_id: z.string().uuid(),
  skill: z.string(),
  result: ReviewResult,
  reviewed_at: z.string(),
  box_before: z.number().int(),
  box_after: z.number().int(),
  total_reviews: z.number().int().nullable(),
  total_missed: z.number().int().nullable(),
  suspended: z.boolean().nullable(),
  session_id: z.string().uuid().nullable(),
  front: z.string(),
  meaning: z.string(),
});
export type EvaReviewLoggedData = z.infer<typeof EvaReviewLoggedData>;

export const EvaMilestoneData = z.object({
  milestone_type: z.literal("streak"),
  streak_days: z.number().int(),
  session_date: z.string(),   // YYYY-MM-DD in the learner's zone
  item_id: z.string().uuid(),
});
export type EvaMilestoneData = z.infer<typeof EvaMilestoneData>;

export const EvaChange = z.discriminatedUnion("kind", [
  z.object({ seq: z.number().int(), kind: z.literal("review_logged"), occurred_at: z.string(), data: EvaReviewLoggedData }),
  z.object({ seq: z.number().int(), kind: z.literal("milestone"), occurred_at: z.string(), data: EvaMilestoneData }),
]);
export type EvaChange = z.infer<typeof EvaChange>;

export const EvaChangesResponse = z.object({
  items: z.array(EvaChange),
  next: z.number().int().nonnegative(),
  more: z.boolean(),
});
export type EvaChangesResponse = z.infer<typeof EvaChangesResponse>;

// ----- API: stats/streak -----

export const StreakResponse = z.object({
  days: z.number().int().nonnegative(),
});
export type StreakResponse = z.infer<typeof StreakResponse>;

// ----- API: generate -----

export const GenerateRequest = z.object({
  skill: Skill,                                       // any Skill enum value
  count: z.number().int().min(1).max(50),
  weakness_hint: z.string().max(200).optional(),
});
export type GenerateRequest = z.infer<typeof GenerateRequest>;

export const GenerateSuccess = z.object({
  generation_id: z.string().uuid(),
  status: z.enum(["success", "partial"]),
  items_created: z.number().int().nonnegative(),
  cost_usd: z.number().nonnegative(),
  items: z.array(ItemRecord),
});
export type GenerateSuccess = z.infer<typeof GenerateSuccess>;

export const GenerateFailure = z.object({
  generation_id: z.string().uuid(),
  status: z.literal("failed"),
  items_created: z.literal(0),
  cost_usd: z.number().nonnegative(),
  error: z.string(),
});
export type GenerateFailure = z.infer<typeof GenerateFailure>;

// ----- API: generations list -----

export const GenerationSummary = z.object({
  id: z.string().uuid(),
  requested_at: z.string(),       // ISO
  skill: z.string(),
  count_requested: z.number().int().nonnegative(),
  count_inserted: z.number().int().nonnegative(),
  weakness_hint: z.string().nullable(),
  cost_usd: z.number().nonnegative(),
  status: z.enum(["success", "partial", "failed"]),
  error: z.string().nullable(),
});
export type GenerationSummary = z.infer<typeof GenerationSummary>;

export const GenerationsResponse = z.object({
  generations: z.array(GenerationSummary),
});
export type GenerationsResponse = z.infer<typeof GenerationsResponse>;

// ----- API: settings status -----

export const JlptLevel = z.enum(["N5", "N4", "N3", "N2", "N1"]);
export type JlptLevel = z.infer<typeof JlptLevel>;

export const SettingsStatusResponse = z.object({
  ai_key_configured: z.boolean(),
  daily_review_target: z.number().int(),
  jlpt_level: JlptLevel,                  // "My level": caps a live chat's language
});
export type SettingsStatusResponse = z.infer<typeof SettingsStatusResponse>;

// Each field is saved on its own: a PATCH carries one or both, and a field it
// leaves out is untouched (saving the level never resets the daily target).
// The daily review goal is multiples of 10 only — the Settings stepper moves in
// tens, and allowing arbitrary values would let a hand-crafted request produce
// a number the UI can never step back to.
export const UpdateSettingsRequest = z
  .object({
    daily_review_target: z.number().int().min(10).max(100).multipleOf(10).optional(),
    jlpt_level: JlptLevel.optional(),
  })
  .strict()
  .refine((b) => b.daily_review_target !== undefined || b.jlpt_level !== undefined, {
    message: "nothing to update",
  });
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequest>;

export const UpdateSettingsResponse = z.object({
  daily_review_target: z.number().int(),
  jlpt_level: JlptLevel,
});
export type UpdateSettingsResponse = z.infer<typeof UpdateSettingsResponse>;

// ----- Per-skill prompt/answer shapes (parent spec) -----

export const GrammarPrompt = z.object({
  sentence_ruby: z.string(),
  pattern: z.string(),
  sentence_english: z.string(),
});
export type GrammarPrompt = z.infer<typeof GrammarPrompt>;

export const GrammarAnswer = z.object({
  explanation: z.string(),
  another_example_ruby: z.string().optional(),
});
export type GrammarAnswer = z.infer<typeof GrammarAnswer>;

// particle — pick the right particle (multiple choice)

export const ParticlePrompt = z.object({
  sentence_ruby_blanked: z.string(),
  options: z.array(z.string()).length(4),
  answer_index: z.number().int().min(0).max(3),
});
export type ParticlePrompt = z.infer<typeof ParticlePrompt>;

export const ParticleAnswer = z.object({
  explanation: z.string(),
});
export type ParticleAnswer = z.infer<typeof ParticleAnswer>;

// conjugation — produce a specific conjugated form

export const ConjugationPrompt = z.object({
  base: z.string(),
  base_ruby: z.string(),
  tense: z.string(),
});
export type ConjugationPrompt = z.infer<typeof ConjugationPrompt>;

export const ConjugationAnswer = z.object({
  expected: z.string(),
  expected_ruby: z.string(),
  alternates: z.array(z.string()).optional(),
});
export type ConjugationAnswer = z.infer<typeof ConjugationAnswer>;

// reading — comprehend a short passage

export const ReadingPrompt = z.object({
  passage_ruby: z.string(),
  question_english: z.string(),
});
export type ReadingPrompt = z.infer<typeof ReadingPrompt>;

export const ReadingAnswer = z.object({
  answer_english: z.string(),
  answer_japanese_ruby: z.string().optional(),
});
export type ReadingAnswer = z.infer<typeof ReadingAnswer>;

// explain — free-text productive explanation, LLM-graded on a rubric

export const ExplainPrompt = z.object({
  task_english: z.string(),
  task_japanese_ruby: z.string().optional(),
  required_connectives: z.array(z.string()),   // e.g. ["つまり","その結果","一方で"]
  register: z.enum(["casual", "polite", "formal"]),
});
export type ExplainPrompt = z.infer<typeof ExplainPrompt>;

export const ExplainAnswer = z.object({
  model_explanation_ruby: z.string(),          // reference answer, furigana HTML
  rubric_notes: z.string(),                    // what a strong answer should contain
});
export type ExplainAnswer = z.infer<typeof ExplainAnswer>;

export const ExplainGrade = z.object({
  connective_use: z.number().min(0).max(1),
  structure: z.number().min(0).max(1),
  register: z.number().min(0).max(1),
  grammar: z.number().min(0).max(1),
  overall: z.number().min(0).max(1),
  corrected_ruby: z.string(),                  // furigana HTML
  feedback: z.string(),                        // 1–2 sentences
});
export type ExplainGrade = z.infer<typeof ExplainGrade>;

// POST /api/explain/grade — pure scoring, no DB write. Client records the
// review afterward via POST /api/reviews (idempotency model untouched).
export const ExplainGradeRequest = z.object({
  item_id: z.string().uuid(),
  answer_given: z.string().min(1).max(2000),
});
export type ExplainGradeRequest = z.infer<typeof ExplainGradeRequest>;

export const ExplainGradeResponse = z.object({
  grade: ExplainGrade,
  result: ReviewResult,                        // overall >= 0.6 → got_it
  cost_usd: z.number().nonnegative(),
});
export type ExplainGradeResponse = z.infer<typeof ExplainGradeResponse>;

// ----- Kanji item -----
//
// Kanji cards are seeded from KanjiVG (ordered stroke paths) + KANJIDIC2
// (meanings/readings). The item carries only the light display fields; the
// heavy stroke-path data lives in the `kanji` reference table and is fetched
// on demand (KanjiDetail) by the drawing card.

export const KanjiPrompt = z.object({
  character: z.string(),
});
export type KanjiPrompt = z.infer<typeof KanjiPrompt>;

export const KanjiAnswer = z.object({
  meanings: z.array(z.string()),
  on: z.array(z.string()),        // on'yomi readings
  kun: z.array(z.string()),       // kun'yomi readings
  stroke_count: z.number().int().nonnegative(),
});
export type KanjiAnswer = z.infer<typeof KanjiAnswer>;

// GET /api/kanji — browse/search row (no stroke paths)
export const KanjiBrowseItem = z.object({
  character: z.string(),
  meanings: z.array(z.string()),
  stroke_count: z.number().int().nonnegative(),
  jlpt: z.string().nullable(),
});
export type KanjiBrowseItem = z.infer<typeof KanjiBrowseItem>;

export const KanjiBrowseResponse = z.object({ kanji: z.array(KanjiBrowseItem) });
export type KanjiBrowseResponse = z.infer<typeof KanjiBrowseResponse>;

// GET /api/kanji/:character — full detail including ordered stroke paths, used
// by the drawing card for the stroke-order animation.
export const KanjiDetail = z.object({
  character: z.string(),
  strokes: z.array(z.string()),   // ordered SVG path 'd' strings, KanjiVG order
  stroke_count: z.number().int().nonnegative(),
  radical: z.string().nullable(),
  meanings: z.array(z.string()),
  on: z.array(z.string()),
  kun: z.array(z.string()),
  jlpt: z.string().nullable(),
});
export type KanjiDetail = z.infer<typeof KanjiDetail>;

// ----- Kanji mnemonics -----
//
// A WaniKani-flavoured memory aid per kanji, generated on demand and cached in
// `kanji_mnemonics`. The meaning gets one absurd scene; each important reading
// gets an English sound hook (セイ → SAY), a mini-story tying that sound to the
// meaning, and a real example sentence that uses the kanji with that reading.

export const KanjiMnemonicSentence = z.object({
  jp: z.string(),
  jp_ruby: z.string(),   // furigana HTML, produced server-side by toRubyHtml
  en: z.string(),
});
export type KanjiMnemonicSentence = z.infer<typeof KanjiMnemonicSentence>;

export const KanjiMnemonicReading = z.object({
  type: z.enum(["on", "kun"]),
  reading: z.string(),         // セイ / ととのえる
  sound_hook: z.string(),      // SAY / TOTAL NO
  scene: z.string(),           // the mini-story tying the hook to the meaning
  sentence: KanjiMnemonicSentence,
  // Only when a kanji has several related kunyomi worth telling apart, e.g.
  // "整える = you arrange something / 整う = something becomes arranged".
  note: z.string().optional(),
});
export type KanjiMnemonicReading = z.infer<typeof KanjiMnemonicReading>;

export const KanjiMnemonic = z.object({
  character: z.string(),
  meaning: z.object({
    gloss: z.string(),   // "organize / arrange"
    scene: z.string(),   // the visual breakdown scene
    hook: z.string(),    // "messy bundle → make it correct → ORGANIZE"
  }),
  readings: z.array(KanjiMnemonicReading).min(1).max(4),
  recap: z.array(z.string()).max(5),   // "セイ → SAY it looks good"
});
export type KanjiMnemonic = z.infer<typeof KanjiMnemonic>;

// A cached-only lookup: `null` means nothing has been written for this kanji
// yet, which the card view uses to offer generation instead of spending on it.
export const KanjiMnemonicLookupResponse = z.object({
  mnemonic: KanjiMnemonic.nullable(),
});
export type KanjiMnemonicLookupResponse = z.infer<typeof KanjiMnemonicLookupResponse>;

// ----- Listening item -----

export const ListeningQuestion = z.object({
  question_english: z.string(),
  options: z.array(z.string()).length(4),
  answer_index: z.number().int().min(0).max(3),
});
export type ListeningQuestion = z.infer<typeof ListeningQuestion>;

export const ListeningPrompt = z.object({
  audio_url: z.string(),                       // e.g. "/audio/<uuid>.mp3"
  audio_kind: z.enum(["monologue", "dialogue"]),
  topic: z.string(),
  jlpt_level: z.string(),                       // "N5".."N1"
  questions: z.array(ListeningQuestion).min(1).max(4),
});
export type ListeningPrompt = z.infer<typeof ListeningPrompt>;

export const ListeningAnswer = z.object({
  transcript_ruby: z.string(),                  // furigana HTML, revealed after answering
  translation_english: z.string(),
  question_explanations: z.array(z.string()).optional(),
});
export type ListeningAnswer = z.infer<typeof ListeningAnswer>;

// ----- API: dashboard -----

export const SkillCounts = z.object({
  due: z.number().int().nonnegative(),
  new: z.number().int().nonnegative(),
});
export type SkillCounts = z.infer<typeof SkillCounts>;

export const DashboardResponse = z.object({
  streak_days: z.number().int().nonnegative(),
  last_practiced_at: z.string().nullable(),
  // Daily budget. `daily_target` and `reviewed_today` drive the congratulation
  // copy; `remaining` is how much allowance is left, which is not the same as
  // how much practice is available.
  daily_target: z.number().int().positive(),
  reviewed_today: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  // Exactly how many cards the next mixed-practice session will deal — the
  // budget and the new-card share and the real pools, all resolved server-side.
  // This is the hero's number; the client must render it, not re-derive one.
  session_size: z.number().int().nonnegative(),
  // What that session would deal after unlocking one more round. 0 means
  // offering another round would be a dead end, so the button stays hidden.
  another_round_size: z.number().int().nonnegative(),
  // How many cards "Drill all anyway" would deal for the requested focus
  // (capped like the drill queue). Always 0 without a focus.
  drill_available: z.number().int().nonnegative(),
  // The SRS tab: the whole deck on the Leitner schedule, focus and daily target
  // ignored. `srs_size` is exactly what "Start SRS review" will deal (every due
  // card plus what is left of today's new-card share, capped per session);
  // `srs_due` and `srs_new` are its parts, for the hero's sub-copy.
  srs_size: z.number().int().nonnegative(),
  srs_due: z.number().int().nonnegative(),
  srs_new: z.number().int().nonnegative(),
  by_skill: z.object({
    vocab: SkillCounts,
    grammar: SkillCounts,
    reading: SkillCounts,
    conjugation: SkillCounts,
    particle: SkillCounts,
    explain: SkillCounts,
    listening: SkillCounts,
    kanji: SkillCounts,
  }),
});
export type DashboardResponse = z.infer<typeof DashboardResponse>;

// ----- API: stats/by-skill -----

export const SkillStats = z.object({
  box_counts: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative(), z.number().int().nonnegative(), z.number().int().nonnegative(), z.number().int().nonnegative()]),
  accuracy_30d: z.number().min(0).max(1).nullable(),  // null if no reviews
});
export type SkillStats = z.infer<typeof SkillStats>;

export const StatsBySkillResponse = z.object({
  by_skill: z.object({
    vocab: SkillStats,
    grammar: SkillStats,
    reading: SkillStats,
    conjugation: SkillStats,
    particle: SkillStats,
    explain: SkillStats,
    listening: SkillStats,
    kanji: SkillStats,
  }),
});
export type StatsBySkillResponse = z.infer<typeof StatsBySkillResponse>;

// ----- API: library (Browse) -----

// A learner-facing tag on a card. Distinct from ItemRecord.tags (string[]),
// which holds internal labels such as `lesson:<uuid>` and is never shown.
export const TagRef = z.object({ id: z.string().uuid(), name: z.string() });
export type TagRef = z.infer<typeof TagRef>;

// A single browsable card, with display fields derived server-side from the
// skill-specific prompt/answer JSON, plus a Leitner-box-derived mastery (0..1).
export const LibraryItem = z.object({
  id: z.string().uuid(),
  skill: Skill,
  front: z.string(),
  reading: z.string().nullable(),
  meaning: z.string(),
  mastery: z.number().min(0).max(1),
  user_tags: z.array(TagRef),
});
export type LibraryItem = z.infer<typeof LibraryItem>;

// One page of the Library, filtered by an optional search, skill and tag.
// Newest first (most recently tagged first when filtering by tag).
export const LibraryResponse = z.object({
  items: z.array(LibraryItem),
  total: z.number().int().nonnegative(),
  next_offset: z.number().int().nonnegative().nullable(),
});
export type LibraryResponse = z.infer<typeof LibraryResponse>;

// ----- API: items/:id (card detail) -----
//
// One card, opened from a list row. Carries the raw prompt/answer JSON so the
// client can render the whole card per skill (example sentence, options,
// passage…), the same derived display fields Browse uses, and the card's
// spaced-repetition state so the learner can see how well it has stuck.

export const ItemDetailResponse = z.object({
  id: z.string().uuid(),
  skill: Skill,
  prompt: z.unknown(),
  answer: z.unknown(),
  source: Source,
  tags: z.array(z.string()),
  created_at: z.string(),                        // ISO
  // Display fields — identical derivation to LibraryItem.
  front: z.string(),
  reading: z.string().nullable(),
  meaning: z.string(),
  mastery: z.number().min(0).max(1),
  // Review state. Null/zero for a card that has never been studied.
  box: z.number().int().min(1).max(5).nullable(),
  next_review_at: z.string().nullable(),         // ISO
  last_reviewed_at: z.string().nullable(),       // ISO
  total_reviews: z.number().int().nonnegative(),
  total_missed: z.number().int().nonnegative(),
  user_tags: z.array(TagRef),   // learner-facing tags; `tags` (string[]) stays internal
});
export type ItemDetailResponse = z.infer<typeof ItemDetailResponse>;

// ----- API: items/manual (user-added vocab) -----
//
// Two-step flow:
//   POST /api/items/manual/translate  → preview only (no DB write)
//   POST /api/items/manual            → commits the (possibly edited) preview
// Lets the learner sanity-check the AI's output before it joins their queue.

export const ManualVocabPreviewRequest = z.object({
  input: z.string().min(1).max(120),
});
export type ManualVocabPreviewRequest = z.infer<typeof ManualVocabPreviewRequest>;

export const ManualVocabFields = z.object({
  japanese: z.string().min(1).max(120),
  english: z.string().min(1).max(120),
  sentence_japanese: z.string().min(1).max(200),
  sentence_english: z.string().min(1).max(200),
});
export type ManualVocabFields = z.infer<typeof ManualVocabFields>;

export const ManualVocabPreviewResponse = ManualVocabFields.extend({
  cost_usd: z.number().nonnegative(),
});
export type ManualVocabPreviewResponse = z.infer<typeof ManualVocabPreviewResponse>;

export const ManualVocabSaveRequest = ManualVocabFields;
export type ManualVocabSaveRequest = z.infer<typeof ManualVocabSaveRequest>;

export const ManualVocabSaveResponse = z.object({
  item: ItemRecord,
});
export type ManualVocabSaveResponse = z.infer<typeof ManualVocabSaveResponse>;

// ----- API: stats/overview -----

export const HardestCard = z.object({
  id: z.string().uuid(),
  skill: Skill,
  front: z.string(),
  meaning: z.string(),
  accuracy: z.number().min(0).max(1),
});
export type HardestCard = z.infer<typeof HardestCard>;

export const StatsOverviewResponse = z.object({
  streak_days: z.number().int().nonnegative(),
  longest_streak: z.number().int().nonnegative(),
  total_reviewed: z.number().int().nonnegative(),
  overall_accuracy: z.number().min(0).max(1).nullable(),  // null if no reviews
  daily_reviews: z.array(z.number().int().nonnegative()).length(30),  // oldest → today
  hardest_cards: z.array(HardestCard),                    // up to 5, lowest accuracy
});
export type StatsOverviewResponse = z.infer<typeof StatsOverviewResponse>;

// ----- Lessons (Phase 2) -----

export const LessonStatus = z.enum(["generating", "ready", "failed"]);
export type LessonStatus = z.infer<typeof LessonStatus>;

export const LessonProgress = z.enum(["not_started", "in_progress", "completed"]);
export type LessonProgress = z.infer<typeof LessonProgress>;

export const LessonKind = z.enum(["lesson", "assessment"]);
export type LessonKind = z.infer<typeof LessonKind>;

// A grammar point from the JLPT catalog. Lessons are built around 1–3 of these.
export const GrammarPoint = z.object({
  id: z.string().uuid(),
  jlpt_level: JlptLevel,
  sort_order: z.number().int(),
  title: z.string(),          // the grammar point in Japanese
  romaji: z.string().nullable(),
  meaning: z.string(),        // short English gloss
  slug: z.string(),
});
export type GrammarPoint = z.infer<typeof GrammarPoint>;

export const GrammarPointsResponse = z.object({ grammar_points: z.array(GrammarPoint) });
export type GrammarPointsResponse = z.infer<typeof GrammarPointsResponse>;

// Two ways to create a lesson. Auto: give a theme + level, the AI picks 1–3
// related grammar points from the catalog. Manual: pick the grammar points
// yourself. Both build a lesson around 1–3 grammar points.
export const CreateLessonRequestAuto = z.object({
  mode: z.literal("auto"),
  theme: z.string().min(1).max(120),
  jlpt_level: JlptLevel,
});
export const CreateLessonRequestManual = z.object({
  mode: z.literal("manual"),
  grammar_point_ids: z.array(z.string().uuid()).min(1).max(3),
  jlpt_level: JlptLevel,
});
export const CreateLessonRequest = z.discriminatedUnion("mode", [
  CreateLessonRequestAuto,
  CreateLessonRequestManual,
]);
export type CreateLessonRequest = z.infer<typeof CreateLessonRequest>;

export const CreateLessonResponse = z.object({
  id: z.string().uuid(),
  status: LessonStatus,
});
export type CreateLessonResponse = z.infer<typeof CreateLessonResponse>;

export const LessonSummary = z.object({
  id: z.string().uuid(),
  title: z.string(),
  topic: z.string(),
  jlpt_level: z.string(),
  kind: LessonKind,
  status: LessonStatus,
  progress: LessonProgress,
  item_count: z.number().int().nonnegative(),
  created_at: z.string(),
});
export type LessonSummary = z.infer<typeof LessonSummary>;

export const LessonsListResponse = z.object({ lessons: z.array(LessonSummary) });
export type LessonsListResponse = z.infer<typeof LessonsListResponse>;

// A line of the example dialogue shown in grammar teaching.
export const DialogLine = z.object({
  speaker: z.string(),
  jp_ruby: z.string(),
  en: z.string(),
});
export type DialogLine = z.infer<typeof DialogLine>;

// A lesson is an ordered list of blocks, walked top to bottom:
//   grammar (teach) → vocab (teach + review) → reading / listening (lesson-only)
//   → quiz / cloze (review). Grammar/vocab/quiz/cloze feed the SRS via real
//   `items`; reading/listening are lesson-only synthetic records.
export const GrammarBlock = z.object({
  type: z.literal("grammar"),
  point: z.object({
    id: z.string().uuid(),
    title: z.string(),
    romaji: z.string().nullable(),
    meaning: z.string(),
  }),
  dialog: z.array(DialogLine),           // short example dialogue in context
  explanation: z.string(),               // English explanation of the point + nuances
});
export const VocabBlock = z.object({ type: z.literal("vocab"), items: z.array(ItemRecord) });
export const ReadingBlock = z.object({ type: z.literal("reading"), item: ItemRecord });
export const ListeningBlock = z.object({ type: z.literal("listening"), item: ItemRecord });

// The final quiz — a mix of question formats testing the lesson's grammar +
// vocab. Lesson-only (scored once, not added to the SRS review queue). Each
// question has a stem plus an optional Japanese sentence/context.
export const QuizQuestion = z.object({
  question: z.string(),                   // the question stem, in English
  sentence_ruby: z.string().optional(),   // optional JP context/sentence (furigana HTML), may contain ___
  options: z.array(z.string()),
  answer_index: z.number().int(),
  explanation: z.string(),
});
export type QuizQuestion = z.infer<typeof QuizQuestion>;

export const QuizBlock = z.object({ type: z.literal("quiz"), questions: z.array(QuizQuestion) });

export const LessonBlock = z.discriminatedUnion("type", [
  GrammarBlock, VocabBlock, ReadingBlock, ListeningBlock, QuizBlock,
]);
export type LessonBlock = z.infer<typeof LessonBlock>;
export type LessonBlockType = LessonBlock["type"];

export const LessonDetail = z.object({
  id: z.string().uuid(),
  title: z.string(),
  topic: z.string(),                        // the theme (auto) or synthesized title (manual)
  jlpt_level: z.string(),
  mode: z.enum(["auto", "manual"]),
  status: LessonStatus,
  progress: LessonProgress,
  current_section: z.string().nullable(),   // resume point: id of the in-progress block
  blocks: z.array(LessonBlock),
});
export type LessonDetail = z.infer<typeof LessonDetail>;

export const LessonStatusResponse = z.object({
  status: LessonStatus,
  error: z.string().nullable(),
});
export type LessonStatusResponse = z.infer<typeof LessonStatusResponse>;

export const TodayLessonResponse = z.object({
  lesson: LessonSummary.nullable(),
  generating: z.boolean(),
});
export type TodayLessonResponse = z.infer<typeof TodayLessonResponse>;

export const LessonStateUpdate = z.object({
  progress: LessonProgress,
  current_section: z.string().nullable(),
  current_index: z.number().int().nonnegative(),
});
export type LessonStateUpdate = z.infer<typeof LessonStateUpdate>;

// ----- Tags -----
//
// A tag labels ordinary `items` (e.g. "Coto Academy"). Tagged items flow
// through the normal SRS, are introduced before untagged ones, and can be the
// focus of a review session. Was "study lists" until 2026-11.

export const TagSummary = z.object({
  id: z.string().uuid(),
  name: z.string(),
  description: z.string(),
  item_count: z.number().int().nonnegative(),
  avg_mastery: z.number().min(0).max(1),
  created_at: z.string(),
});
export type TagSummary = z.infer<typeof TagSummary>;

export const TagsResponse = z.object({ tags: z.array(TagSummary) });
export type TagsResponse = z.infer<typeof TagsResponse>;

const TagName = z.string().trim().min(1).max(60);

export const CreateTagRequest = z.object({
  name: TagName,
  description: z.string().max(400).optional(),
});
export type CreateTagRequest = z.infer<typeof CreateTagRequest>;

export const UpdateTagRequest = z.object({
  name: TagName.optional(),
  description: z.string().max(400).optional(),
}).refine((b) => b.name !== undefined || b.description !== undefined, "nothing to update");
export type UpdateTagRequest = z.infer<typeof UpdateTagRequest>;

export const CreateTagResponse = z.object({ id: z.string().uuid() });
export type CreateTagResponse = z.infer<typeof CreateTagResponse>;

// Quick-add is a two-step flow: the learner types a word / kanji / grammar
// pattern, the server drafts editable fields, the learner tweaks, then saves.
// Vocab & grammar use the AI; kanji fills from the seeded reference table.

export const QuickAddVocabFields = z.object({
  japanese: z.string().min(1).max(120),
  english: z.string().min(1).max(120),
  sentence_japanese: z.string().min(1).max(200),
  sentence_english: z.string().min(1).max(200),
});
export type QuickAddVocabFields = z.infer<typeof QuickAddVocabFields>;

export const QuickAddGrammarFields = z.object({
  pattern: z.string().min(1).max(120),
  explanation: z.string().min(1).max(400),
  sentence_japanese: z.string().max(200),
  sentence_english: z.string().max(200),
});
export type QuickAddGrammarFields = z.infer<typeof QuickAddGrammarFields>;

// Preview only (no DB write): draft editable fields from a raw input.
export const QuickAddPreviewRequest = z.object({
  kind: z.enum(["vocab", "kanji", "grammar"]),
  input: z.string().min(1).max(200),
});
export type QuickAddPreviewRequest = z.infer<typeof QuickAddPreviewRequest>;

export const QuickAddPreviewResponse = z.discriminatedUnion("kind", [
  QuickAddVocabFields.extend({ kind: z.literal("vocab"), cost_usd: z.number().nonnegative() }),
  QuickAddGrammarFields.extend({ kind: z.literal("grammar"), cost_usd: z.number().nonnegative() }),
  z.object({
    kind: z.literal("kanji"),
    character: z.string(),
    meaning: z.string(),        // editable, comma-joined meanings
    readings: z.string(),       // display-only, on/kun joined
    cost_usd: z.number().nonnegative(),
  }),
]);
export type QuickAddPreviewResponse = z.infer<typeof QuickAddPreviewResponse>;

// Save the (edited) preview as a new item carrying the tag.
export const QuickAddItemRequest = z.discriminatedUnion("kind", [
  QuickAddVocabFields.extend({ kind: z.literal("vocab") }),
  QuickAddGrammarFields.extend({ kind: z.literal("grammar") }),
  z.object({
    kind: z.literal("kanji"),
    character: z.string().min(1).max(4),
    meaning: z.string().max(200),
  }),
]);
export type QuickAddItemRequest = z.infer<typeof QuickAddItemRequest>;

// Today's add hero: the same card, with the tag optional (POST /api/items/quick-add).
export const AddItemRequest = z.object({ tag_id: z.string().uuid().optional() }).and(QuickAddItemRequest);
export type AddItemRequest = z.infer<typeof AddItemRequest>;

export const QuickAddItemResponse = z.object({ item_id: z.string().uuid() });
export type QuickAddItemResponse = z.infer<typeof QuickAddItemResponse>;

export const TagCandidatesResponse = z.object({ items: z.array(LibraryItem) });
export type TagCandidatesResponse = z.infer<typeof TagCandidatesResponse>;

// ----- Daily Scene (ASC-172) -----
// Once a day Claude writes a short real-life scene around 4–6 vocab words the
// learner has already drilled (SRS box 3+). Step 1 reads it, step 2 fills in
// blanks. A scene never changes review_state; it only logs what happened.

// What the model must return. Parsed and validated in gen/ (parseSceneOutput)
// before anything is stored; a response that fails is retried once.
export const SceneGenLine = z.object({
  speaker: z.string().min(1).max(40),      // a role or name, in Japanese (店員, 田中さん)
  jp: z.string().min(1).max(200),
  en: z.string().min(1).max(300),
});
export type SceneGenLine = z.infer<typeof SceneGenLine>;

export const SceneGenOutput = z.object({
  title: z.string().min(1).max(80),        // short English title
  setting: z.string().min(1).max(160),     // one English sentence: where, who, what
  lines: z.array(SceneGenLine).min(6).max(10),
  // The target words as they appear in the text.
  targets: z.array(z.object({
    word: z.string().min(1),               // dictionary form, exactly as given in the prompt
    surface: z.string().min(1),            // the form used in the text (食べました → 食べ… is fine)
    reading: z.string(),
    meaning: z.string(),
  })).min(1).max(8),
  // Glosses for non-target words a learner at this level might not know.
  glosses: z.array(z.object({
    surface: z.string().min(1),
    reading: z.string(),
    meaning: z.string(),
  })).max(12).default([]),
  questions: z.array(z.object({
    question: z.string().min(1),           // English
    options: z.array(z.string().min(1)).length(3),
    answer_index: z.number().int().min(0).max(2),
  })).length(2),
  blanks: z.array(z.object({
    word: z.string().min(1),               // which target word (dictionary form)
    line_index: z.number().int().min(0),
    answer: z.string().min(1),             // exact substring of that line
    distractors: z.array(z.string().min(1)).length(2),
    alternates: z.array(z.string()).default([]),
  })).min(3).max(6),
  // Phase 2 (own-words step) — generated now so it needs no regeneration.
  open_prompt: z.object({
    prompt_en: z.string().min(1),
    model_answer_jp: z.string().min(1),
    model_answer_en: z.string().min(1),
  }),
});
export type SceneGenOutput = z.infer<typeof SceneGenOutput>;

// Render-ready scene, stored in scenes.content. Japanese is pre-split into
// segments so the client never tokenizes: each segment carries ruby HTML, and
// a segment with `gloss` is tappable for its meaning.
export const SceneSegment = z.object({
  ruby: z.string(),
  gloss: z.number().int().min(0).optional(),   // index into `glosses`
});
export type SceneSegment = z.infer<typeof SceneSegment>;

export const SceneFillSegment = z.union([
  z.object({ ruby: z.string() }),
  z.object({ blank: z.number().int().min(0) }), // index into `blanks`
]);
export type SceneFillSegment = z.infer<typeof SceneFillSegment>;

export const SceneGloss = z.object({
  surface: z.string(),
  reading: z.string(),
  meaning: z.string(),
  item_id: z.string().uuid().nullable(),   // set for target words
});
export type SceneGloss = z.infer<typeof SceneGloss>;

export const SceneTarget = z.object({
  item_id: z.string().uuid(),
  word: z.string(),
  surface: z.string(),
  reading: z.string(),
  meaning: z.string(),
});
export type SceneTarget = z.infer<typeof SceneTarget>;

export const SceneBlank = z.object({
  item_id: z.string().uuid(),
  word: z.string(),
  answer: z.string(),
  options: z.array(z.string()).length(3),  // answer + 2 distractors, shuffled
  answer_index: z.number().int().min(0).max(2),
  alternates: z.array(z.string()),
});
export type SceneBlank = z.infer<typeof SceneBlank>;

export const SceneContent = z.object({
  title: z.string(),
  setting: z.string(),
  lines: z.array(z.object({
    speaker: z.string(),
    en: z.string(),
    segments: z.array(SceneSegment),
    fill: z.array(SceneFillSegment),       // the same line with its blanks cut out
  })),
  glosses: z.array(SceneGloss),
  targets: z.array(SceneTarget),
  questions: z.array(z.object({
    question: z.string(),
    options: z.array(z.string()),
    answer_index: z.number().int().min(0),
  })),
  blanks: z.array(SceneBlank),
  open_prompt: z.object({
    prompt_en: z.string(),
    model_answer_ruby: z.string(),
    model_answer_en: z.string(),
  }),
});
export type SceneContent = z.infer<typeof SceneContent>;

export const SceneWordResult = z.object({
  item_id: z.string().uuid(),
  word: z.string(),
  step: z.enum(["read", "fill"]),          // furthest step the word was tested in
  correct: z.boolean().nullable(),         // null: read, not blanked
  looked_up: z.boolean(),                  // tapped for its gloss
});
export type SceneWordResult = z.infer<typeof SceneWordResult>;

export const SceneProgress = z.object({
  step: z.enum(["not_started", "read", "done"]),
  comprehension: z.array(z.object({
    question_index: z.number().int().min(0),
    chosen_index: z.number().int().min(0),
    correct: z.boolean(),
  })),
  word_results: z.array(SceneWordResult),
  score: z.object({ correct: z.number().int(), total: z.number().int() }).nullable(),
  completed_at: z.string().nullable(),
});
export type SceneProgress = z.infer<typeof SceneProgress>;

export const SceneView = z.object({
  id: z.string().uuid(),
  local_date: z.string(),                  // YYYY-MM-DD
  content: SceneContent,
  progress: SceneProgress,
});
export type SceneView = z.infer<typeof SceneView>;

// GET /api/scene/today?tz=… — generates on the first request of the day.
export const SCENE_MIN_WORDS = 4;
export const SceneTodayResponse = z.discriminatedUnion("state", [
  z.object({ state: z.literal("not_enough"), eligible_count: z.number().int(), needed: z.number().int() }),
  z.object({ state: z.literal("preparing"), scene_id: z.string().uuid() }),
  z.object({ state: z.literal("error"), scene_id: z.string().uuid(), error: z.string() }),
  z.object({ state: z.literal("ready"), scene: SceneView }),
]);
export type SceneTodayResponse = z.infer<typeof SceneTodayResponse>;

// POST /api/scene/:id/attempt — finish a step. The server grades the blanks
// itself from the stored scene; `looked_up` lists target item ids tapped for
// their gloss so far.
export const SceneAttemptRequest = z.discriminatedUnion("step", [
  z.object({
    step: z.literal("read"),
    comprehension: z.array(z.object({
      question_index: z.number().int().min(0),
      chosen_index: z.number().int().min(0),
    })).max(10),
    looked_up: z.array(z.string().uuid()).max(20).default([]),
  }),
  z.object({
    step: z.literal("fill"),
    answers: z.array(z.object({
      blank_index: z.number().int().min(0),
      chosen_index: z.number().int().min(0),
    })).max(10),
    looked_up: z.array(z.string().uuid()).max(20).default([]),
  }),
]);
export type SceneAttemptRequest = z.infer<typeof SceneAttemptRequest>;

export const SceneAttemptResponse = z.object({ progress: SceneProgress });
export type SceneAttemptResponse = z.infer<typeof SceneAttemptResponse>;

// ----- Live chat (ASC-223) -----
//
// A short role-play conversation with Claude in one of a fixed list of
// scenarios. The partner's Japanese is capped at the learner's saved level
// (Settings → My level), copied onto the chat when it starts. When it ends,
// the judge's verdicts move the chat's cards (ASC-225, server/src/services/
// chat-analysis.ts); the review rows that logs carry `reviews.chat_id` and
// `free_practice`, so they stay out of the streak, milestones, stats, the
// daily target and the Eva feed.

export const CHAT_LIMITS = {
  // Learner turns per chat. The partner wraps up on the last one and further
  // messages are refused (409 CHAT_LIMIT); End then closes the chat.
  max_learner_messages: 40,
  // Characters in one learner message (after trimming).
  max_message_chars: 200,
  // A finished chat counts toward the streak only with at least this many
  // learner messages — opening a chat and tapping End isn't practice.
  min_learner_messages_for_streak: 3,
  // What a chat is built around (ASC-224, server/src/services/chat-targets.ts):
  // up to 8 vocab cards (about 5 of them due), up to 2 grammar cards and up
  // to 2 recurring mistakes from recent chats.
  max_vocab_targets: 8,
  due_vocab_targets: 5,
  max_grammar_targets: 2,
  max_mistake_targets: 2,
  max_mistakes_per_message: 3,
  // Grammar points suggested after one chat (ASC-225).
  max_study_areas: 2,
  // A study area needs this many occurrences of its grammar point in chats
  // within study_area_days; a dismissed one returns after this many new ones.
  study_area_min_occurrences: 2,
  study_area_days: 30,
  // An analysis still running after this long counts as failed (retryable).
  analysis_stuck_minutes: 5,
} as const;

// The tag on words and grammar added from a chat. Tagged new cards are
// introduced before the untagged backlog.
export const FROM_CHAT_TAG = "From chat";

export const ChatScenarioId = z.enum([
  "cafe", "konbini", "directions", "restaurant", "classmate", "shopping", "doctor", "hotel", "free",
]);
export type ChatScenarioId = z.infer<typeof ChatScenarioId>;

export type ChatScenario = {
  id: ChatScenarioId;
  title: string;          // shown on the picker
  description: string;    // one line under the title: what the learner is doing
  partner: string;        // who Claude plays (for the prompt)
};

export const CHAT_SCENARIOS: readonly ChatScenario[] = [
  { id: "cafe",       title: "At a café",           description: "Order a drink and something to eat.",          partner: "a barista at a small café" },
  { id: "konbini",    title: "At the konbini",      description: "Buy a few things and answer the clerk.",       partner: "a convenience-store clerk" },
  { id: "directions", title: "Asking directions",   description: "Find your way to the station.",                partner: "a friendly local on the street" },
  { id: "restaurant", title: "At a restaurant",     description: "Get a table, order, and ask for the bill.",    partner: "a server at a family restaurant" },
  { id: "classmate",  title: "Meeting a classmate", description: "Introduce yourself and make small talk.",      partner: "a new classmate at language school" },
  { id: "shopping",   title: "Clothes shopping",    description: "Ask about sizes, colours and prices.",         partner: "a shop assistant in a clothing store" },
  { id: "doctor",     title: "At the clinic",       description: "Explain how you feel and answer questions.",   partner: "a receptionist and doctor at a clinic" },
  { id: "hotel",      title: "Hotel check-in",      description: "Check in and ask about the room.",             partner: "a hotel front-desk clerk" },
  // "Just chat" on the setup screen (ASC-226): no scene, just conversation.
  { id: "free",       title: "Just chat",           description: "Talk about your day, your plans, anything.",   partner: "a friendly Japanese friend having a relaxed chat" },
];

// The scenarios "Surprise me" picks from: every scene except "Just chat".
export const CHAT_SURPRISE_IDS: readonly ChatScenarioId[] = CHAT_SCENARIOS.filter((s) => s.id !== "free").map((s) => s.id);

export const ChatStatus = z.enum(["active", "ended"]);
export type ChatStatus = z.infer<typeof ChatStatus>;

export const ChatRole = z.enum(["learner", "partner"]);
export type ChatRole = z.infer<typeof ChatRole>;

export const ChatMessage = z.object({
  id: z.number().int(),
  position: z.number().int().min(0),
  role: ChatRole,
  text: z.string(),
  text_ruby: z.string().nullable(),       // partner replies: sanitized <ruby> markup
  english: z.string().nullable(),         // partner replies: English gloss
  // Learner messages: the client_id it was sent with, so a message whose
  // reply failed can be resent (after a reload too) without storing it twice.
  client_id: z.string().nullable(),
  created_at: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const ChatMistakeKind = z.enum(["grammar", "particle", "conjugation", "vocab", "politeness", "other"]);
export type ChatMistakeKind = z.infer<typeof ChatMistakeKind>;

export const ChatMistake = z.object({
  id: z.number().int(),
  message_id: z.number().int(),
  kind: ChatMistakeKind,
  original: z.string(),
  correction: z.string(),
  explanation: z.string(),
});
export type ChatMistake = z.infer<typeof ChatMistake>;

// unused: never tried. copied: the learner's line came from a hint. unclear:
// the judge couldn't tell. Only used and misused move a card.
export const ChatCardOutcome = z.enum(["unused", "used", "misused", "copied", "unclear"]);
export type ChatCardOutcome = z.infer<typeof ChatCardOutcome>;

export const ChatCardResult = z.object({
  item_id: z.string().uuid(),
  skill: z.enum(["vocab", "grammar"]),
  word: z.string(),                       // vocab: the word; grammar: the pattern
  outcome: ChatCardOutcome,
  // What the analysis did to the card's schedule; null until it has run.
  //   promoted  used while due: up one box, normal next interval
  //   made_due  misused while not due: due now, same box
  //   kept_due  misused while due: stays due, same box
  //   none      nothing to do (not tried, copied, unclear, used early)
  //   skipped   the card was deleted, suspended or never drilled, or another
  //             card with the same word moved instead
  effect: z.enum(["promoted", "made_due", "kept_due", "none", "skipped"]).nullable(),
});
export type ChatCardResult = z.infer<typeof ChatCardResult>;

// A grammar point to study next: it came up in mistakes at least twice in
// 30 days, is at or below the chat's level and has no grammar card yet.
export const ChatStudyAreaStatus = z.enum(["open", "creating", "card", "lesson", "dismissed"]);
export type ChatStudyAreaStatus = z.infer<typeof ChatStudyAreaStatus>;

export const ChatStudyArea = z.object({
  position: z.number().int().min(0),
  grammar_point_id: z.string().uuid().nullable(),
  skill: Skill.nullable(),
  title: z.string(),
  detail: z.string(),
  occurrences: z.number().int().min(0),
  status: ChatStudyAreaStatus,
  item_id: z.string().uuid().nullable(),     // the grammar card made from it
  lesson_id: z.string().uuid().nullable(),   // the lesson made from it
});
export type ChatStudyArea = z.infer<typeof ChatStudyArea>;

export const ChatAreaRating = z.enum(["strong", "okay", "needs_work"]);
export type ChatAreaRating = z.infer<typeof ChatAreaRating>;

export const ChatAnalysisStatus = z.enum(["running", "done", "failed"]);
export type ChatAnalysisStatus = z.infer<typeof ChatAnalysisStatus>;

export const ChatMissingWord = z.object({
  english: z.string(),
  japanese: z.string(),
  reading: z.string(),
  item_id: z.string().uuid().nullable(),     // set once added as a card
});
export type ChatMissingWord = z.infer<typeof ChatMissingWord>;

// The judge's read of a finished chat. `status` is 'failed' for a run that
// failed or has been stuck for analysis_stuck_minutes; POST /:id/analyze
// retries it.
export const ChatAnalysis = z.object({
  status: ChatAnalysisStatus,
  summary: z.string().nullable(),
  areas: z.array(z.object({ area: z.string(), rating: ChatAreaRating, note: z.string() })),
  missing_words: z.array(ChatMissingWord),
});
export type ChatAnalysis = z.infer<typeof ChatAnalysis>;

export const ChatSummary = z.object({
  id: z.string().uuid(),
  scenario: ChatScenarioId,
  jlpt_level: JlptLevel,
  status: ChatStatus,
  learner_message_count: z.number().int().min(0),
  started_at: z.string(),
  ended_at: z.string().nullable(),
});
export type ChatSummary = z.infer<typeof ChatSummary>;

export const ChatView = z.object({
  chat: ChatSummary,
  messages: z.array(ChatMessage),
  cards: z.array(ChatCardResult),
  mistakes: z.array(ChatMistake),
  // Null while the chat is active.
  analysis: ChatAnalysis.nullable(),
  study_areas: z.array(ChatStudyArea),
  // The last message is the learner's and has no reply yet (the reply failed):
  // the client offers to resend it, which never stores it twice.
  awaiting_reply: z.boolean(),
  // Learner messages the chat still allows.
  learner_messages_left: z.number().int().min(0),
});
export type ChatView = z.infer<typeof ChatView>;

// GET /api/chat/home — what the setup screen needs.
export const ChatScenarioOption = z.object({
  id: ChatScenarioId,
  title: z.string(),
  description: z.string(),
});
export type ChatScenarioOption = z.infer<typeof ChatScenarioOption>;

export const ChatHomeResponse = z.object({
  jlpt_level: JlptLevel,                  // what a new chat would be capped at
  scenarios: z.array(ChatScenarioOption),
  active: ChatSummary.nullable(),         // resume this instead of starting
  recent: z.array(ChatSummary),           // newest ended chats first
});
export type ChatHomeResponse = z.infer<typeof ChatHomeResponse>;

// GET /api/chat/active — the one active chat, if any.
export const ActiveChatResponse = z.object({ chat: ChatView.nullable() });
export type ActiveChatResponse = z.infer<typeof ActiveChatResponse>;

// POST /api/chat — start a chat. 409 CHAT_ACTIVE (with `chat_id`) when one is
// already active; two starts at once leave one chat. The partner opens with a
// line when it can; if that call fails the chat starts empty and the learner
// speaks first.
export const StartChatRequest = z.object({ scenario: ChatScenarioId }).strict();
export type StartChatRequest = z.infer<typeof StartChatRequest>;

export const StartChatResponse = z.object({ chat: ChatView });
export type StartChatResponse = z.infer<typeof StartChatResponse>;

// GET /api/chat/:id
export const ChatViewResponse = z.object({ chat: ChatView });
export type ChatViewResponse = z.infer<typeof ChatViewResponse>;

// POST /api/chat/:id/messages — send one learner message, get the reply.
// The learner message is stored before the partner is asked, so a failed reply
// (502 REPLY_FAILED) keeps it. `client_id` is the client's stable id for the
// message: resending it reuses the stored message, and returns the stored
// reply if one already arrived. A reply that arrives after the chat ended is
// dropped (409 CHAT_ENDED).
export const SendChatMessageRequest = z.object({
  text: z.string().trim().min(1).max(CHAT_LIMITS.max_message_chars),
  client_id: z.string().uuid(),
}).strict();
export type SendChatMessageRequest = z.infer<typeof SendChatMessageRequest>;

export const SendChatMessageResponse = z.object({
  learner: ChatMessage,
  reply: ChatMessage,
  chat: ChatSummary,
  // True when that was the last learner turn the chat allows.
  at_limit: z.boolean(),
});
export type SendChatMessageResponse = z.infer<typeof SendChatMessageResponse>;

// POST /api/chat/:id/hint — two replies the learner could send next. One hint
// per point in the conversation: asking again before anything new is said
// returns the same suggestions without another model call.
export const ChatHintSuggestion = z.object({
  text: z.string(),
  text_ruby: z.string(),
  english: z.string(),
});
export type ChatHintSuggestion = z.infer<typeof ChatHintSuggestion>;

export const ChatHintResponse = z.object({ suggestions: z.array(ChatHintSuggestion).length(2) });
export type ChatHintResponse = z.infer<typeof ChatHintResponse>;

// POST /api/chat/:id/messages/:messageId/translate — English for one line,
// generated on first request and kept on the message.
export const ChatTranslateResponse = z.object({
  message_id: z.number().int(),
  english: z.string(),
});
export type ChatTranslateResponse = z.infer<typeof ChatTranslateResponse>;

// ----- Live chat: model output shapes (gen/src/chat.ts, chat-judge.ts) -----

export const ChatPartnerOutput = z.object({ reply: z.string().trim().min(1).max(300) });
export type ChatPartnerOutput = z.infer<typeof ChatPartnerOutput>;

export const ChatHintOutput = z.object({
  suggestions: z.array(z.object({
    jp: z.string().trim().min(1).max(CHAT_LIMITS.max_message_chars),
    en: z.string().trim().min(1).max(300),
  })).length(2),
});
export type ChatHintOutput = z.infer<typeof ChatHintOutput>;

export const ChatTranslateOutput = z.object({ english: z.string().trim().min(1).max(600) });
export type ChatTranslateOutput = z.infer<typeof ChatTranslateOutput>;


// The judge reads the whole transcript once. Every verdict and correction
// quotes the learner's own words; quotes that aren't in a learner message are
// dropped before anything is used (validateJudgeOutput).
export const ChatJudgeOutput = z.object({
  summary: z.string().trim().min(1).max(600),
  corrections: z.array(z.object({
    quote: z.string(),                  // exact learner wording
    kind: ChatMistakeKind,
    correction: z.string().min(1),
    explanation: z.string().min(1),
    grammar_point: z.string().optional(),   // a catalog slug, e.g. 'n5-3'
  })).max(30),
  verdicts: z.array(z.object({
    item_id: z.string(),
    outcome: z.enum(["used", "misused", "unclear"]),
    quote: z.string(),                  // where the learner used it
    note: z.string().optional(),
  })).max(20),
  areas: z.array(z.object({
    area: z.string().trim().min(1).max(60),
    rating: ChatAreaRating,
    note: z.string().max(300),
  })).max(8),
  missing_words: z.array(z.object({
    english: z.string().min(1),
    japanese: z.string().min(1),
    reading: z.string(),
  })).max(10),
});
export type ChatJudgeOutput = z.infer<typeof ChatJudgeOutput>;

// POST /api/chat/:id/end — End tapped. Idempotent: ending an ended chat
// returns its current state and never starts a second analysis. The analysis
// runs in the background (analysis.status 'running'); poll GET /api/chat/:id.
// A chat with no learner messages is discarded instead (`discarded`, nothing
// stored, no model call); ending it again is a 404.
export const EndChatResponse = z.object({
  discarded: z.boolean(),
  chat: ChatSummary,
  cards: z.array(ChatCardResult),
  mistakes: z.array(ChatMistake),
  study_areas: z.array(ChatStudyArea).max(CHAT_LIMITS.max_study_areas),
  analysis: ChatAnalysis.nullable(),
  counts_for_streak: z.boolean(),
});
export type EndChatResponse = z.infer<typeof EndChatResponse>;

// POST /api/chat/:id/analyze — retry a failed (or stuck) analysis. 202 with
// the analysis now running; 409 ANALYSIS_DONE / ANALYSIS_RUNNING / CHAT_ACTIVE.
export const AnalyzeChatResponse = z.object({ analysis: ChatAnalysis });
export type AnalyzeChatResponse = z.infer<typeof AnalyzeChatResponse>;

// POST /api/chat/:id/study-areas/:position/{card,lesson,dismiss} — act on a
// suggestion, once. A card is tagged FROM_CHAT_TAG. A dismissed grammar point
// is suggested again only after study_area_min_occurrences new mistakes.
export const StudyAreaActionResponse = z.object({ study_area: ChatStudyArea });
export type StudyAreaActionResponse = z.infer<typeof StudyAreaActionResponse>;

// POST /api/chat/:id/words/:index — add a missing word as a vocab card,
// tagged FROM_CHAT_TAG. Adding it again returns the same card.
export const AddChatWordResponse = z.object({ item_id: z.string().uuid() });
export type AddChatWordResponse = z.infer<typeof AddChatWordResponse>;

// GET /api/stats/chat — the Live chat card on the Stats screen.
export const ChatStatsResponse = z.object({
  chats_30d: z.number().int().min(0),           // finished chats, last 30 days
  recurring_mistakes: z.array(z.object({        // kinds seen 2+ times in 30 days
    kind: ChatMistakeKind,
    count: z.number().int().min(0),
    original: z.string(),
    correction: z.string(),
  })),
  grammar_ratings: z.array(z.object({           // latest rating per area, newest first
    area: z.string(),
    rating: ChatAreaRating,
    note: z.string(),
    rated_at: z.string(),
  })),
});
export type ChatStatsResponse = z.infer<typeof ChatStatsResponse>;
