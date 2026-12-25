import type { ChatAreaRating, ChatMistakeKind } from "@nihongo/shared";

// Labels shared by the chat analysis and Stats → From your chats.
export const RATING_LABEL: Record<ChatAreaRating, string> = { strong: "Strong", okay: "Okay", needs_work: "Needs work" };
export const MISTAKE_KIND_LABEL: Record<ChatMistakeKind, string> = {
  grammar: "Grammar", particle: "Particles", conjugation: "Conjugation", vocab: "Word choice", politeness: "Politeness", other: "Other",
};
